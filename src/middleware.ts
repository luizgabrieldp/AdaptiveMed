import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';

const SUPABASE_FETCH_TIMEOUT_MS = 5500;
const GATE_CACHE_COOKIE = 'adaptivemed_gate_ok';
const GATE_CACHE_TTL_MS = 180_000; // 3 minutos

function redirectWithCookies(url: URL, baseResponse: NextResponse): NextResponse {
  const redirectRes = NextResponse.redirect(url);
  baseResponse.cookies.getAll().forEach(cookie => {
    redirectRes.cookies.set(cookie);
  });
  return redirectRes;
}

function matchesRoutePrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function hasSupabaseSessionCookie(request: NextRequest): boolean {
  return request.cookies
    .getAll()
    .some(cookie => cookie.name.startsWith('sb-') && cookie.value.length > 0);
}

function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(SUPABASE_FETCH_TIMEOUT_MS);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;
  return fetch(input, { ...init, signal });
}

function getGateSecret(): string | null {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.STRIPE_SECRET_KEY || null;
}

async function signGateToken(userId: string, expiresAt: number, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const payload = `${userId}.${expiresAt}`;
  const signatureBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  const signatureHex = Array.from(new Uint8Array(signatureBuffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
  return `${payload}.${signatureHex}`;
}

async function verifyGateToken(token: string | undefined, userId: string): Promise<boolean> {
  if (!token) return false;
  const secret = getGateSecret();
  if (!secret) return false;

  const parts = token.split('.');
  if (parts.length !== 3) return false;

  const [tokenUserId, expiresAtStr, signature] = parts;
  if (tokenUserId !== userId) return false;

  const expiresAt = Number(expiresAtStr);
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) return false;

  const expected = await signGateToken(tokenUserId, expiresAt, secret);
  return token === expected;
}

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const isAuthPage = path === '/login' || path === '/signup';
  const isPaymentPage = matchesRoutePrefix(path, '/pagamento');
  const isPaymentSuccessPage = matchesRoutePrefix(path, '/pagamento/sucesso');

  // Rotas restritas que exigem assinatura paga ativa
  const isRestrictedAppPage =
    matchesRoutePrefix(path, '/dashboard') ||
    matchesRoutePrefix(path, '/diario') ||
    matchesRoutePrefix(path, '/revisoes') ||
    matchesRoutePrefix(path, '/erros') ||
    matchesRoutePrefix(path, '/foco') ||
    matchesRoutePrefix(path, '/radar') ||
    matchesRoutePrefix(path, '/evolucao') ||
    matchesRoutePrefix(path, '/simulados') ||
    matchesRoutePrefix(path, '/prevalencia') ||
    matchesRoutePrefix(path, '/onboarding') ||
    matchesRoutePrefix(path, '/conta');

  // Rotas públicas/SEO (/, /bancas/*, /guias/*, /metodologia, /privacidade, /termos, etc.)
  // retornam imediatamente sem instanciar cliente Supabase nem fazer chamadas de rede.
  if (!isRestrictedAppPage && !isPaymentPage && !isAuthPage) {
    return NextResponse.next();
  }

  // Sem cookie de sessão do Supabase, evita ida desnecessária ao Auth/DB
  if (!hasSupabaseSessionCookie(request)) {
    if (isRestrictedAppPage) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = '/login';
      loginUrl.searchParams.set('redirectedFrom', path);
      return NextResponse.redirect(loginUrl);
    }
    if (isPaymentPage && !isPaymentSuccessPage) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = '/login';
      loginUrl.searchParams.set('redirectedFrom', '/pagamento');
      return NextResponse.redirect(loginUrl);
    }
    return NextResponse.next();
  }

  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (
    !supabaseUrl ||
    !supabaseKey ||
    supabaseUrl.includes('placeholder') ||
    supabaseKey.includes('placeholder')
  ) {
    if (isRestrictedAppPage) {
      return redirectWithCookies(new URL('/login', request.url), response);
    }
    return response;
  }

  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    global: {
      fetch: fetchWithTimeout,
    },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
      },
    },
  });

  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();

    // 1. Se tentar acessar páginas do app sem estar autenticado
    if (isRestrictedAppPage && !user) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = '/login';
      loginUrl.searchParams.set('redirectedFrom', path);
      return redirectWithCookies(loginUrl, response);
    }

    // 2. Se tentar acessar a tela de pagamento sem estar autenticado
    if (isPaymentPage && !isPaymentSuccessPage && !user) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = '/login';
      loginUrl.searchParams.set('redirectedFrom', '/pagamento');
      return redirectWithCookies(loginUrl, response);
    }

    // 3. Se usuário autenticado tentar acessar páginas do app ou de pagamento
    if (user) {
      const cachedGateValid = await verifyGateToken(
        request.cookies.get(GATE_CACHE_COOKIE)?.value,
        user.id
      );

      let profile: {
        is_subscribed: boolean | null;
        subscription_status: string | null;
        onboarding_completed: boolean | null;
      } | null = null;

      if (cachedGateValid) {
        profile = {
          is_subscribed: true,
          subscription_status: 'active',
          onboarding_completed: true,
        };
      } else {
        const { data } = await supabase
          .from('profiles')
          .select('is_subscribed, subscription_status, onboarding_completed')
          .eq('id', user.id)
          .single();
        profile = data;
      }

      const hasActiveSubscription = Boolean(
        profile?.is_subscribed ||
          profile?.subscription_status === 'active' ||
          profile?.subscription_status === 'trial' ||
          profile?.subscription_status === 'trialing'
      );

      // Grava cache curto (3 min) somente quando assinatura + onboarding estão completos
      if (!cachedGateValid && hasActiveSubscription && profile?.onboarding_completed) {
        const secret = getGateSecret();
        if (secret) {
          const token = await signGateToken(user.id, Date.now() + GATE_CACHE_TTL_MS, secret);
          response.cookies.set(GATE_CACHE_COOKIE, token, {
            httpOnly: true,
            sameSite: 'lax',
            secure: process.env.NODE_ENV === 'production',
            path: '/',
            maxAge: Math.floor(GATE_CACHE_TTL_MS / 1000),
          });
        }
      }

      const isContaResetAccess =
        matchesRoutePrefix(path, '/conta') &&
        request.nextUrl.searchParams.get('reset') === 'true';

      // Se NÃO pagou e está tentando entrar no app (exceto /conta?reset=true)
      if (isRestrictedAppPage && !hasActiveSubscription && !isContaResetAccess) {
        const paymentUrl = request.nextUrl.clone();
        paymentUrl.pathname = '/pagamento';
        paymentUrl.search = '';
        return redirectWithCookies(paymentUrl, response);
      }

      // Se possui assinatura ativa mas não concluiu o onboarding obrigatório
      if (
        hasActiveSubscription &&
        profile &&
        !profile.onboarding_completed &&
        isRestrictedAppPage &&
        !matchesRoutePrefix(path, '/onboarding') &&
        !matchesRoutePrefix(path, '/conta')
      ) {
        const onboardingUrl = request.nextUrl.clone();
        onboardingUrl.pathname = '/onboarding';
        onboardingUrl.search = '';
        return redirectWithCookies(onboardingUrl, response);
      }

      // Se JÁ pagou e está tentando acessar /pagamento
      if (isPaymentPage && !isPaymentSuccessPage && hasActiveSubscription) {
        const redirectUrl = request.nextUrl.clone();
        redirectUrl.search = '';
        if (profile?.onboarding_completed) {
          redirectUrl.pathname = '/dashboard';
        } else {
          redirectUrl.pathname = '/onboarding';
        }
        return redirectWithCookies(redirectUrl, response);
      }

      // Se está em /login ou /signup já autenticado
      if (isAuthPage) {
        const redirectUrl = request.nextUrl.clone();
        redirectUrl.search = '';
        if (hasActiveSubscription) {
          redirectUrl.pathname = profile?.onboarding_completed ? '/dashboard' : '/onboarding';
        } else {
          redirectUrl.pathname = '/pagamento';
        }
        return redirectWithCookies(redirectUrl, response);
      }
    }
  } catch (error) {
    console.warn('Erro ao validar sessão no middleware:', error);
    // Fail-closed para rotas restritas e de pagamento em caso de falha de sessão
    if (isRestrictedAppPage || (isPaymentPage && !isPaymentSuccessPage)) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = '/login';
      loginUrl.searchParams.set('redirectedFrom', path);
      return redirectWithCookies(loginUrl, response);
    }
    return response;
  }

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|api/|auth/|favicon.ico|manifest.webmanifest|sitemap.xml|robots.txt|icons/.*|.*opengraph-image.*|.*twitter-image.*|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|html|xml|txt)$).*)',
  ],
};
