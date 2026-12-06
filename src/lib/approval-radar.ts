import { createEmptyCard, fsrs, type Card } from 'ts-fsrs';
import { BANCAS_SEO, type BancaSeoEntry, type GrandeAreaMedica, getBancaBySlug } from './seo/bancas';
import { addDaysToDate, diffInDays, getTodayDateString, mapAccuracyToFsrsRating, normalizePercentage } from './spaced-repetition';
import type {
  ErrorLog,
  InstitutionExam,
  MockExam,
  PrevalentTopic,
  StudyArea,
  StudyTopic,
  TopicReview,
} from '@/types/database';

export const RADAR_CONFIG_STORAGE_KEY = 'adaptivemed_radar_config_v1';
export const RADAR_CONFIG_EVENT = 'adaptivemed:radar-config-changed';

export interface RadarConfig {
  selectedBancaSlug: string;
  comparedBancaSlugs: string[];
  specialtyOverride: string | null;
  examDateOverride: string | null;
  customCutoffs: Record<string, number>;
  triageModeEnabled: boolean;
}

export const RADAR_SPECIALTIES: readonly string[] = [
  'Clínica Médica',
  'Cirurgia Geral',
  'Pediatria',
  'Ginecologia e Obstetrícia',
  'Anestesiologia',
  'Dermatologia',
  'Oftalmologia',
  'Ortopedia e Traumatologia',
  'Otorrinolaringologia',
  'Psiquiatria',
  'Radiologia e Diagnóstico por Imagem',
  'Neurologia',
  'Neurocirurgia',
  'Medicina de Família e Comunidade',
] as const;

const BANCA_BASE_COMPETITIVENESS: Record<string, { base: number; rangeLabel: string }> = {
  'usp-sp': { base: 81, rangeLabel: '76% a 88%' },
  unifesp: { base: 80, rangeLabel: '75% a 87%' },
  unicamp: { base: 80, rangeLabel: '75% a 87%' },
  'sus-sp': { base: 78, rangeLabel: '73% a 85%' },
  'psu-mg': { base: 78, rangeLabel: '73% a 85%' },
  enare: { base: 77, rangeLabel: '72% a 86%' },
  amrigs: { base: 76, rangeLabel: '71% a 84%' },
  'ses-pe': { base: 76, rangeLabel: '70% a 83%' },
  'psu-ba': { base: 75, rangeLabel: '70% a 83%' },
  revalida: { base: 70, rangeLabel: '65% a 74% (aprovação direta)' },
};

const SPECIALTY_CUTOFF_DELTA: Record<string, number> = {
  dermatologia: 5.5,
  oftalmologia: 5.0,
  otorrinolaringologia: 4.5,
  neurocirurgia: 4.5,
  anestesiologia: 2.5,
  radiologia: 2.5,
  neurologia: 2.0,
  psiquiatria: 2.0,
  'cirurgia geral': 1.5,
  ortopedia: 1.0,
  'clinica medica': 0.5,
  'ginecologia e obstetricia': 0.0,
  pediatria: -1.5,
  'medicina de familia': -5.0,
};

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function parseDateUTC(dateStr: string): Date {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1, 12, 0, 0));
}

export function normalizeText(str: string): string {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCanonicalArea(areaName: string): GrandeAreaMedica | null {
  const n = normalizeText(areaName);
  if (!n) return null;
  if (n.includes('clinica') || n === 'cm') return 'Clínica Médica';
  if (n.includes('cirurgia') || n === 'cg') return 'Cirurgia Geral';
  if (n.includes('pediatria') || n === 'ped') return 'Pediatria';
  if (
    n.includes('ginecologia') ||
    n.includes('obstetricia') ||
    n === 'go' ||
    n.startsWith('go ')
  ) {
    return 'Ginecologia e Obstetrícia';
  }
  if (
    n.includes('preventiva') ||
    n.includes('coletiva') ||
    n.includes('epidemiologia') ||
    n.includes('familia') ||
    n.includes('sus')
  ) {
    return 'Medicina Preventiva';
  }
  return null;
}

/**
 * Resolve o nome exato da Grande Área configurada na conta do usuário
 * correspondente à área canônica da banca.
 */
export function resolveUserAreaName(
  canonicalArea: GrandeAreaMedica,
  userAreas: StudyArea[]
): string {
  const exact = userAreas.find(a => a.name === canonicalArea);
  if (exact) return exact.name;
  const matched = userAreas.find(a => normalizeCanonicalArea(a.name) === canonicalArea);
  if (matched) return matched.name;
  return canonicalArea;
}

const STOPWORDS = new Set([
  'para',
  'como',
  'com',
  'sem',
  'sobre',
  'mais',
  'anos',
  'agua',
  'tipo',
  'aguda',
  'agudo',
  'cronica',
  'cronico',
  'sindrome',
  'doenca',
  'doencas',
  'geral',
]);

function significantTokens(str: string): string[] {
  return normalizeText(str)
    .split(' ')
    .filter(tok => tok.length >= 4 && !STOPWORDS.has(tok));
}

export function matchTopicByName(subjectA: string, subjectB: string): boolean {
  const na = normalizeText(subjectA);
  const nb = normalizeText(subjectB);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if ((na.length >= 5 && nb.includes(na)) || (nb.length >= 5 && na.includes(nb))) {
    return true;
  }
  const ta = significantTokens(subjectA);
  const tb = significantTokens(subjectB);
  if (ta.length === 0 || tb.length === 0) return false;
  const setB = new Set(tb);
  let overlap = 0;
  for (const tok of ta) {
    if (setB.has(tok)) overlap++;
  }
  const minRequired = Math.min(ta.length, tb.length) === 1 ? 1 : 2;
  return overlap >= minRequired;
}

export function detectBancaSlugFromName(rawName: string): string | null {
  const n = normalizeText(rawName);
  if (!n) return null;
  if (n.includes('enare') || n.includes('ebserh')) return 'enare';
  if (n.includes('usp sp') || n.includes('fmusp') || n === 'usp') return 'usp-sp';
  if (n.includes('sus sp') || n.includes('quadrix')) return 'sus-sp';
  if (n.includes('unicamp')) return 'unicamp';
  if (n.includes('unifesp') || n.includes('epm')) return 'unifesp';
  if (n.includes('ses pe') || n.includes('pernambuco')) return 'ses-pe';
  if (n.includes('psu ba') || n.includes('sus ba') || n.includes('strix')) return 'psu-ba';
  if (n.includes('psu mg') || n.includes('aremg')) return 'psu-mg';
  if (n.includes('amrigs')) return 'amrigs';
  if (n.includes('revalida') || n.includes('inep')) return 'revalida';
  return null;
}

export function detectDefaultBancaSlug(targetExams?: string[]): string {
  if (Array.isArray(targetExams)) {
    for (const exam of targetExams) {
      const slug = detectBancaSlugFromName(exam);
      if (slug) return slug;
    }
  }
  return 'enare';
}

export function detectDefaultComparedSlugs(
  targetExams?: string[],
  primarySlug?: string
): string[] {
  const slugs: string[] = [];
  if (primarySlug && getBancaBySlug(primarySlug)) {
    slugs.push(primarySlug);
  }
  if (Array.isArray(targetExams)) {
    for (const exam of targetExams) {
      const found = detectBancaSlugFromName(exam);
      if (found && !slugs.includes(found)) {
        slugs.push(found);
      }
    }
  }
  for (const fallback of ['enare', 'usp-sp', 'sus-sp']) {
    if (slugs.length >= 3) break;
    if (!slugs.includes(fallback)) slugs.push(fallback);
  }
  return slugs.slice(0, 4);
}

export function getReferenceCutoff(
  bancaSlug: string,
  specialty?: string | null,
  profileFallbackCutoff?: number | null
): { cutoff: number; isReference: boolean; rangeLabel: string } {
  const meta = BANCA_BASE_COMPETITIVENESS[bancaSlug];
  if (!meta) {
    const fb = clamp(Number(profileFallbackCutoff) || 78, 55, 95);
    return { cutoff: fb, isReference: false, rangeLabel: `${fb}% (definido no perfil)` };
  }

  if (bancaSlug === 'revalida') {
    return { cutoff: 68, isReference: true, rangeLabel: meta.rangeLabel };
  }

  const normSpec = normalizeText(specialty || '');
  let delta = 0;
  let matchedSpecialty = false;

  if (normSpec) {
    for (const [key, val] of Object.entries(SPECIALTY_CUTOFF_DELTA)) {
      if (normSpec.includes(key) || key.includes(normSpec)) {
        delta = val;
        matchedSpecialty = true;
        break;
      }
    }
  }

  if (!matchedSpecialty && profileFallbackCutoff && Number.isFinite(profileFallbackCutoff)) {
    return {
      cutoff: clamp(Math.round(profileFallbackCutoff * 10) / 10, 60, 94),
      isReference: false,
      rangeLabel: meta.rangeLabel,
    };
  }

  return {
    cutoff: clamp(Math.round((meta.base + delta) * 10) / 10, 65, 92),
    isReference: true,
    rangeLabel: meta.rangeLabel,
  };
}

export function getDefaultExamDate(targetYear?: number | null, todayDate?: string): string {
  const today = todayDate || getTodayDateString();
  const todayYear = Number(today.slice(0, 4)) || 2026;
  const year =
    targetYear && Number.isFinite(targetYear) && targetYear >= todayYear
      ? Math.round(targetYear)
      : todayYear;
  const candidate = `${year}-11-15`;
  if (candidate < today) {
    return `${todayYear + 1}-11-15`;
  }
  return candidate;
}

/**
 * Curva oficial de decaimento de recuperabilidade (retrievability) do FSRS.
 */
export function retrievabilityAtDate(stabilityDays: number, elapsedDays: number): number {
  if (elapsedDays <= 0) return 1;
  const safeStability = Math.max(0.5, stabilityDays);
  const ratio = elapsedDays / safeStability;
  return clamp(Math.pow(1 + (19 / 81) * ratio, -0.5), 0.12, 1);
}

export interface TopicMemoryState {
  topicId: string;
  subjectName: string;
  area: string;
  canonicalArea: GrandeAreaMedica | null;
  stabilityDays: number;
  lastReviewDate: string;
  latestAccuracy: number;
  pendingErrors: number;
  completedReviewsCount: number;
  retrievabilityToday: number;
  retrievabilityAtExam: number;
  effectiveScoreToday: number;
  effectiveScoreAtExamNoReview: number;
  effectiveScoreAtExamWithFsrs: number;
}

/**
 * Reconstrói o estado FSRS-6 determinístico de cada assunto estudado e estima
 * sua retenção efetiva hoje e na data da prova.
 */
export function estimateTopicMemoryStates(params: {
  topics: StudyTopic[];
  reviews: TopicReview[];
  errorLogs: ErrorLog[];
  examDate: string;
  todayDate?: string;
}): TopicMemoryState[] {
  const today = params.todayDate || getTodayDateString();
  const safeExamDate = params.examDate >= today ? params.examDate : today;

  const reviewsByTopic = new Map<string, TopicReview[]>();
  for (const r of params.reviews) {
    if (!r.completed_date) continue;
    const arr = reviewsByTopic.get(r.topic_id) || [];
    arr.push(r);
    reviewsByTopic.set(r.topic_id, arr);
  }

  const pendingErrorsByTopic = new Map<string, number>();
  for (const e of params.errorLogs) {
    if (!e.is_reviewed) {
      pendingErrorsByTopic.set(e.topic_id, (pendingErrorsByTopic.get(e.topic_id) || 0) + 1);
    }
  }

  const scheduler = fsrs({
    enable_short_term: false,
    request_retention: 0.9,
    enable_fuzz: false,
  });

  const results: TopicMemoryState[] = [];

  for (const topic of params.topics) {
    if (topic.is_planned) continue;

    const topicCompleted = (reviewsByTopic.get(topic.id) || [])
      .slice()
      .sort((a, b) =>
        (a.completed_date || a.scheduled_date).localeCompare(b.completed_date || b.scheduled_date)
      );

    const initDateStr = (topic.initial_date || today).slice(0, 10);
    const initAcc = normalizePercentage(topic.initial_percentage ?? 70);

    let card: Card = createEmptyCard(parseDateUTC(initDateStr));
    card = scheduler.next(card, parseDateUTC(initDateStr), mapAccuracyToFsrsRating(initAcc)).card;

    let lastDateStr = initDateStr;
    let latestAcc = initAcc;

    for (const rev of topicCompleted) {
      const revDateStr = (rev.completed_date || rev.scheduled_date || lastDateStr).slice(0, 10);
      const revAcc =
        rev.percentage !== null && rev.percentage !== undefined
          ? normalizePercentage(rev.percentage)
          : latestAcc;
      card = scheduler.next(card, parseDateUTC(revDateStr), mapAccuracyToFsrsRating(revAcc)).card;
      lastDateStr = revDateStr;
      latestAcc = revAcc;
    }

    const stabilityDays = Math.max(1, card.stability || 3);
    const elapsedToToday = Math.max(0, diffInDays(today, lastDateStr));
    const elapsedToExam = Math.max(0, diffInDays(safeExamDate, lastDateStr));
    const pendingErrors = pendingErrorsByTopic.get(topic.id) || 0;

    const rToday = retrievabilityAtDate(stabilityDays, elapsedToToday);
    const rExam = retrievabilityAtDate(stabilityDays, elapsedToExam);
    const errPenalty = Math.min(12, pendingErrors * 2.5);

    const effectiveScoreToday = round1(
      clamp(latestAcc * (0.45 + 0.55 * rToday) - errPenalty, 15, 98)
    );
    const effectiveScoreAtExamNoReview = round1(
      clamp(latestAcc * (0.45 + 0.55 * rExam) - errPenalty, 15, 98)
    );
    const projectedAccuracyWithFsrs = Math.min(
      95,
      latestAcc + Math.min(8, Math.max(0, 92 - latestAcc) * 0.28)
    );
    const effectiveScoreAtExamWithFsrs = round1(
      clamp(
        projectedAccuracyWithFsrs * (0.45 + 0.55 * 0.9) - Math.min(4, pendingErrors * 0.8),
        20,
        96
      )
    );

    results.push({
      topicId: topic.id,
      subjectName: topic.subject_name,
      area: topic.area,
      canonicalArea: normalizeCanonicalArea(topic.area),
      stabilityDays: round1(stabilityDays),
      lastReviewDate: lastDateStr,
      latestAccuracy: round1(latestAcc),
      pendingErrors,
      completedReviewsCount: topicCompleted.length,
      retrievabilityToday: round1(rToday),
      retrievabilityAtExam: round1(rExam),
      effectiveScoreToday,
      effectiveScoreAtExamNoReview,
      effectiveScoreAtExamWithFsrs,
    });
  }

  return results;
}

export interface AreaApprovalProjection {
  area: GrandeAreaMedica;
  bancaWeightPct: number;
  studiedTopicsCount: number;
  studiedHighYieldCount: number;
  totalHighYieldCount: number;
  coverageRatio: number;
  rawMemoryScoreToday: number;
  scoreToday: number;
  scoreAtExamNoReview: number;
  scoreAtExamWithFsrs: number;
  pointsToday: number;
  potentialPointsWithFsrs: number;
  pendingErrorsCount: number;
}

export interface TrajectoryPoint {
  label: string;
  date: string;
  semRevisao: number;
  comFsrs: number;
  notaDeCorte: number;
}

export interface TopTopicCoverageStatus {
  topic: string;
  area: GrandeAreaMedica;
  incidence: 'Muito Alta' | 'Alta';
  rationale: string;
  status: 'dominado' | 'em_risco' | 'na_prevalencia' | 'nao_estudado';
  matchedTopicId?: string;
  memoryScore?: number;
}

export interface BancaApprovalProjection {
  banca: BancaSeoEntry;
  specialty: string;
  cutoff: number;
  isCustomCutoff: boolean;
  cutoffSourceLabel: string;
  examDate: string;
  daysToExam: number;
  projectedToday: number;
  projectedAtExamNoReview: number;
  projectedAtExamWithFsrs: number;
  gapToCutoff: number;
  statusZone: 'aprovacao' | 'zona_corte' | 'atencao' | 'critico';
  confidenceMargin: number;
  confidenceLevel: 'alta' | 'media' | 'baixa';
  mockAverage: number | null;
  mockCount: number;
  studiedTopicsCount: number;
  highYieldCoveragePct: number;
  studiedHighYieldCount: number;
  totalHighYieldCount: number;
  areaProjections: AreaApprovalProjection[];
  trajectoryPoints: TrajectoryPoint[];
  topTopicStatuses: TopTopicCoverageStatus[];
}

function computeMockSignal(params: {
  banca: BancaSeoEntry;
  mockExams: MockExam[];
  institutionExams: InstitutionExam[];
  todayDate: string;
}): { average: number | null; count: number; totalWeight: number } {
  let weightedSum = 0;
  let totalWeight = 0;
  let count = 0;

  for (const m of params.mockExams) {
    const score = normalizePercentage(m.score_percentage);
    const daysAgo = Math.max(0, diffInDays(params.todayDate, (m.exam_date || params.todayDate).slice(0, 10)));
    const recencyWeight = Math.exp(-daysAgo / 45);
    const matchBonus = detectBancaSlugFromName(m.exam_name) === params.banca.slug ? 1.5 : 1.0;
    const w = Math.max(0.25, recencyWeight * matchBonus);
    weightedSum += score * w;
    totalWeight += w;
    count++;
  }

  for (const inst of params.institutionExams) {
    const score = normalizePercentage(inst.score_percentage);
    const isTargetBanca = detectBancaSlugFromName(inst.institution_name) === params.banca.slug;
    const w = isTargetBanca ? 1.5 : 0.7;
    weightedSum += score * w;
    totalWeight += w;
    count++;
  }

  if (count === 0 || totalWeight <= 0) {
    return { average: null, count: 0, totalWeight: 0 };
  }
  return {
    average: round1(weightedSum / totalWeight),
    count,
    totalWeight,
  };
}

/**
 * Calcula a projeção completa de nota para uma banca específica usando
 * FSRS-6 na data da prova + Simulados + Cobertura de Alta Prevalência.
 */
export function computeBancaApprovalProjection(params: {
  bancaSlug: string;
  specialty?: string | null;
  examDate?: string | null;
  customCutoff?: number | null;
  profileFallbackCutoff?: number | null;
  topics: StudyTopic[];
  reviews: TopicReview[];
  mockExams: MockExam[];
  institutionExams: InstitutionExam[];
  prevalentTopics: PrevalentTopic[];
  errorLogs: ErrorLog[];
  memoryStates?: TopicMemoryState[];
  todayDate?: string;
}): BancaApprovalProjection {
  const today = params.todayDate || getTodayDateString();
  const banca = getBancaBySlug(params.bancaSlug) || BANCAS_SEO[0];
  const examDate =
    params.examDate && params.examDate >= today ? params.examDate : getDefaultExamDate(undefined, today);
  const daysToExam = Math.max(0, diffInDays(examDate, today));
  const specialty = (params.specialty || '').trim() || 'Residência Médica';

  const hasCustomCutoff =
    typeof params.customCutoff === 'number' &&
    Number.isFinite(params.customCutoff) &&
    params.customCutoff > 0;

  const refCutoff = getReferenceCutoff(banca.slug, specialty, params.profileFallbackCutoff);
  const cutoff = hasCustomCutoff
    ? clamp(round1(params.customCutoff!), 50, 98)
    : refCutoff.cutoff;

  const cutoffSourceLabel = hasCustomCutoff
    ? 'Corte editado manualmente'
    : refCutoff.isReference
    ? `Referência histórica ${banca.shortName} (${refCutoff.rangeLabel})`
    : `Meta do seu perfil (${refCutoff.rangeLabel})`;

  const memoryStates =
    params.memoryStates ||
    estimateTopicMemoryStates({
      topics: params.topics,
      reviews: params.reviews,
      errorLogs: params.errorLogs,
      examDate,
      todayDate: today,
    });

  const topTopicStatuses: TopTopicCoverageStatus[] = banca.topTopics.map(top => {
    const normRationale = normalizeText(top.rationale);
    const matchedMem = memoryStates.find(m => {
      if (m.canonicalArea && m.canonicalArea !== top.area) return false;
      if (matchTopicByName(m.subjectName, top.topic)) return true;
      const normSubject = normalizeText(m.subjectName);
      return normSubject.length >= 7 && normRationale.includes(normSubject);
    });
    if (matchedMem) {
      return {
        topic: top.topic,
        area: top.area,
        incidence: top.incidence,
        rationale: top.rationale,
        status:
          matchedMem.effectiveScoreToday >= 75 && matchedMem.pendingErrors === 0
            ? 'dominado'
            : 'em_risco',
        matchedTopicId: matchedMem.topicId,
        memoryScore: matchedMem.effectiveScoreToday,
      };
    }

    const inPrevalence = params.prevalentTopics.some(p =>
      matchTopicByName(p.subject_name, top.topic)
    );
    return {
      topic: top.topic,
      area: top.area,
      incidence: top.incidence,
      rationale: top.rationale,
      status: inPrevalence ? 'na_prevalencia' : 'nao_estudado',
    };
  });

  const totalHighYieldCount = topTopicStatuses.length;
  const studiedHighYieldCount = topTopicStatuses.filter(
    t => t.status === 'dominado' || t.status === 'em_risco'
  ).length;
  const highYieldCoveragePct =
    totalHighYieldCount > 0 ? Math.round((studiedHighYieldCount / totalHighYieldCount) * 100) : 0;

  const areaProjections: AreaApprovalProjection[] = [];
  let fsrsWeightedToday = 0;
  let fsrsWeightedNoReview = 0;
  let fsrsWeightedWithFsrs = 0;
  let totalPctSum = 0;

  for (const dist of banca.areaDistribution) {
    totalPctSum += dist.percentage;
    const areaMemories = memoryStates.filter(m => m.canonicalArea === dist.area);
    const areaTops = topTopicStatuses.filter(t => t.area === dist.area);
    const studiedAreaTops = areaTops.filter(
      t => t.status === 'dominado' || t.status === 'em_risco'
    ).length;

    const coverageByTops = areaTops.length > 0 ? studiedAreaTops / areaTops.length : 0;
    const coverageByCount = Math.min(1, areaMemories.length / 4);
    const coverageRatio = clamp(Math.max(coverageByTops, coverageByCount * 0.8), 0, 1);

    const rawToday =
      areaMemories.length > 0
        ? areaMemories.reduce((acc, m) => acc + m.effectiveScoreToday, 0) / areaMemories.length
        : 52;
    const rawNoRev =
      areaMemories.length > 0
        ? areaMemories.reduce((acc, m) => acc + m.effectiveScoreAtExamNoReview, 0) /
          areaMemories.length
        : 48;
    const rawWithFsrs =
      areaMemories.length > 0
        ? areaMemories.reduce((acc, m) => acc + m.effectiveScoreAtExamWithFsrs, 0) /
          areaMemories.length
        : 58;

    // Shrinkage em direção a 55% quando há poucos temas estudados na área (evita superestimar com 1 tema de 100%)
    const evidenceTrust =
      areaMemories.length === 0 ? 0.1 : clamp(0.38 + 0.62 * coverageRatio, 0.38, 1);
    const baselineUnstudied = 55;

    const scoreToday = round1(baselineUnstudied * (1 - evidenceTrust) + rawToday * evidenceTrust);
    const scoreAtExamNoReview = round1(
      baselineUnstudied * (1 - evidenceTrust) + rawNoRev * evidenceTrust
    );
    const scoreAtExamWithFsrs = round1(
      Math.max(scoreToday, baselineUnstudied * (1 - evidenceTrust) + rawWithFsrs * evidenceTrust)
    );

    const weight = dist.percentage / 100;
    fsrsWeightedToday += scoreToday * weight;
    fsrsWeightedNoReview += scoreAtExamNoReview * weight;
    fsrsWeightedWithFsrs += scoreAtExamWithFsrs * weight;

    areaProjections.push({
      area: dist.area,
      bancaWeightPct: dist.percentage,
      studiedTopicsCount: areaMemories.length,
      studiedHighYieldCount: studiedAreaTops,
      totalHighYieldCount: areaTops.length,
      coverageRatio: round1(coverageRatio),
      rawMemoryScoreToday: round1(rawToday),
      scoreToday,
      scoreAtExamNoReview,
      scoreAtExamWithFsrs,
      pointsToday: round1(scoreToday * weight),
      potentialPointsWithFsrs: round1(scoreAtExamWithFsrs * weight),
      pendingErrorsCount: areaMemories.reduce((acc, m) => acc + m.pendingErrors, 0),
    });
  }

  const normFactor = totalPctSum > 0 ? 100 / totalPctSum : 1;
  fsrsWeightedToday *= normFactor;
  fsrsWeightedNoReview *= normFactor;
  fsrsWeightedWithFsrs *= normFactor;

  const mockSig = computeMockSignal({
    banca,
    mockExams: params.mockExams,
    institutionExams: params.institutionExams,
    todayDate: today,
  });

  const mockWeight = mockSig.average !== null ? Math.min(0.45, mockSig.count * 0.12) : 0;
  const mockBaseline = mockSig.average ?? fsrsWeightedToday;

  const projectedToday = round1(
    clamp(fsrsWeightedToday * (1 - mockWeight) + mockBaseline * mockWeight, 20, 96)
  );

  // Delta relativo da memória até o Dia D aplicado sobre a base calibrada com simulados
  const memoryDecayDelta = Math.min(0, fsrsWeightedNoReview - fsrsWeightedToday);
  const memoryGainDelta = Math.max(0, fsrsWeightedWithFsrs - fsrsWeightedToday);
  const coverageBonusWithFsrs =
    totalHighYieldCount > 0 ? ((totalHighYieldCount - studiedHighYieldCount) / totalHighYieldCount) * 4.5 : 0;

  const projectedAtExamNoReview = round1(clamp(projectedToday + memoryDecayDelta, 20, 96));
  const projectedAtExamWithFsrs = round1(
    clamp(projectedToday + memoryGainDelta + Math.min(4.5, coverageBonusWithFsrs * 0.6), projectedToday, 96)
  );

  // Margem de confiança estatística (diminui conforme mais temas e simulados são coletados)
  const dataPoints = memoryStates.length + mockSig.count * 2.5;
  const confidenceMargin = round1(clamp(6.4 - Math.min(4.4, dataPoints * 0.14), 2.0, 6.4));
  const confidenceLevel: 'alta' | 'media' | 'baixa' =
    dataPoints >= 20 && mockSig.count >= 2
      ? 'alta'
      : dataPoints >= 8 || mockSig.count >= 1
      ? 'media'
      : 'baixa';

  const gapToCutoff = round1(projectedToday - cutoff);
  const statusZone: BancaApprovalProjection['statusZone'] =
    gapToCutoff >= 1.5
      ? 'aprovacao'
      : gapToCutoff >= -2.5
      ? 'zona_corte'
      : gapToCutoff >= -8
      ? 'atencao'
      : 'critico';

  // Trajetória de 7 pontos cronológicos (Hoje -> Dia D)
  const trajectoryPoints: TrajectoryPoint[] = [];
  const totalSpanDays = Math.max(7, daysToExam);
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const dayOffset = Math.round(totalSpanDays * t);
    const pointDate = addDaysToDate(today, dayOffset);
    const label =
      i === 0
        ? 'Hoje'
        : i === 6
        ? daysToExam === 0
          ? 'Prova'
          : `Dia D (${dayOffset}d)`
        : `+${dayOffset}d`;

    // Decaimento sem revisão acelera no início e estabiliza em platô; ganho FSRS cresce logaritmicamente
    const decayProgress = Math.pow(t, 0.78);
    const fsrsProgress = Math.pow(t, 0.7);
    const semRevisao = round1(
      clamp(projectedToday + (projectedAtExamNoReview - projectedToday) * decayProgress, 20, 96)
    );
    const comFsrs = round1(
      clamp(projectedToday + (projectedAtExamWithFsrs - projectedToday) * fsrsProgress, 20, 96)
    );

    trajectoryPoints.push({
      label,
      date: pointDate,
      semRevisao,
      comFsrs,
      notaDeCorte: cutoff,
    });
  }

  return {
    banca,
    specialty,
    cutoff,
    isCustomCutoff: hasCustomCutoff,
    cutoffSourceLabel,
    examDate,
    daysToExam,
    projectedToday,
    projectedAtExamNoReview,
    projectedAtExamWithFsrs,
    gapToCutoff,
    statusZone,
    confidenceMargin,
    confidenceLevel,
    mockAverage: mockSig.average,
    mockCount: mockSig.count,
    studiedTopicsCount: memoryStates.length,
    highYieldCoveragePct,
    studiedHighYieldCount,
    totalHighYieldCount,
    areaProjections,
    trajectoryPoints,
    topTopicStatuses,
  };
}

export interface RoiLeverItem {
  id: string;
  kind: 'review_weak' | 'unstudied_high_yield';
  topicId: string | null;
  subjectName: string;
  canonicalArea: GrandeAreaMedica;
  areaWeightPct: number;
  incidence: 'Muito Alta' | 'Alta' | 'Média' | 'Geral';
  currentScore: number;
  targetScore: number;
  pendingErrors: number;
  estimatedGainPoints: number;
  estimatedHours: number;
  roiPointsPerHour: number;
  reason: string;
}

/**
 * Ranqueia as Top N alavancas de estudo de maior retorno em pontos na banca-alvo.
 */
export function computeRoiLevers(params: {
  bancaSlug: string;
  memoryStates: TopicMemoryState[];
  prevalentTopics: PrevalentTopic[];
  topTopicStatuses: TopTopicCoverageStatus[];
  limit?: number;
}): RoiLeverItem[] {
  const banca = getBancaBySlug(params.bancaSlug) || BANCAS_SEO[0];
  const limit = Math.max(1, params.limit ?? 8);
  const weightByArea = new Map<GrandeAreaMedica, number>();
  for (const dist of banca.areaDistribution) {
    weightByArea.set(dist.area, dist.percentage);
  }

  const levers: RoiLeverItem[] = [];

  // 1. Temas já estudados com gap, risco de esquecimento ou erros pendentes
  for (const mem of params.memoryStates) {
    const canonArea = mem.canonicalArea || 'Clínica Médica';
    const areaWeightPct = weightByArea.get(canonArea) ?? 20;
    const matchedBancaTop = banca.topTopics.find(t => matchTopicByName(mem.subjectName, t.topic));
    const matchedPrev = params.prevalentTopics.find(p =>
      matchTopicByName(mem.subjectName, p.subject_name)
    );

    const incidenceMultiplier =
      matchedBancaTop?.incidence === 'Muito Alta' || matchedPrev?.prevalence_level === 'ALTA'
        ? 1.55
        : matchedBancaTop?.incidence === 'Alta' || matchedPrev?.prevalence_level === 'MEDIA'
        ? 1.25
        : 0.9;

    const gapToTarget = Math.max(0, 86 - mem.effectiveScoreAtExamNoReview);
    if (gapToTarget < 6 && mem.pendingErrors === 0 && mem.retrievabilityAtExam >= 0.78) {
      continue;
    }

    const rawGain =
      (areaWeightPct / 20) * incidenceMultiplier * (gapToTarget * 0.055 + mem.pendingErrors * 0.32);
    const estimatedGainPoints = round1(clamp(rawGain, 0.3, 3.8));
    const estimatedHours = round1(clamp(0.75 + gapToTarget * 0.025 + mem.pendingErrors * 0.25, 0.75, 2.5));
    const roiPointsPerHour = round1(estimatedGainPoints / estimatedHours);

    const incidence: RoiLeverItem['incidence'] =
      matchedBancaTop?.incidence === 'Muito Alta' || matchedPrev?.prevalence_level === 'ALTA'
        ? 'Muito Alta'
        : matchedBancaTop?.incidence === 'Alta'
        ? 'Alta'
        : matchedPrev?.prevalence_level === 'MEDIA'
        ? 'Média'
        : 'Geral';

    const reasons: string[] = [];
    if (mem.pendingErrors > 0) reasons.push(`${mem.pendingErrors} erro(s) pendente(s)`);
    if (mem.retrievabilityAtExam < 0.75) {
      reasons.push(`retenção cai p/ ${Math.round(mem.retrievabilityAtExam * 100)}% até a prova`);
    } else if (mem.latestAccuracy < 75) {
      reasons.push(`acerto recente de ${Math.round(mem.latestAccuracy)}%`);
    }
    if (matchedBancaTop) {
      reasons.push(`incidência ${matchedBancaTop.incidence.toLowerCase()} na ${banca.shortName}`);
    }

    levers.push({
      id: `rev-${mem.topicId}`,
      kind: 'review_weak',
      topicId: mem.topicId,
      subjectName: mem.subjectName,
      canonicalArea: canonArea,
      areaWeightPct,
      incidence,
      currentScore: mem.effectiveScoreToday,
      targetScore: 86,
      pendingErrors: mem.pendingErrors,
      estimatedGainPoints,
      estimatedHours,
      roiPointsPerHour,
      reason: reasons.join(' • ') || 'Reforço estratégico para manter estabilidade no Dia D',
    });
  }

  // 2. Temas quentes da banca ainda não estudados no Diário
  for (const top of params.topTopicStatuses) {
    if (top.status === 'dominado' || top.status === 'em_risco') continue;
    const areaWeightPct = weightByArea.get(top.area) ?? 20;
    const incMult = top.incidence === 'Muito Alta' ? 1.65 : 1.3;
    const estimatedGainPoints = round1(clamp((areaWeightPct / 20) * incMult * 1.45, 0.8, 3.6));
    const estimatedHours = top.incidence === 'Muito Alta' ? 2.0 : 1.5;
    const roiPointsPerHour = round1(estimatedGainPoints / estimatedHours);

    levers.push({
      id: `new-${top.area}-${normalizeText(top.topic).replace(/\s+/g, '-')}`,
      kind: 'unstudied_high_yield',
      topicId: null,
      subjectName: top.topic,
      canonicalArea: top.area,
      areaWeightPct,
      incidence: top.incidence,
      currentScore: 55,
      targetScore: 85,
      pendingErrors: 0,
      estimatedGainPoints,
      estimatedHours,
      roiPointsPerHour,
      reason: `Ainda não estudado • ${top.incidence} na ${banca.shortName} (${top.rationale})`,
    });
  }

  return levers
    .sort((a, b) => {
      if (b.roiPointsPerHour !== a.roiPointsPerHour) return b.roiPointsPerHour - a.roiPointsPerHour;
      return b.estimatedGainPoints - a.estimatedGainPoints;
    })
    .slice(0, limit);
}

/**
 * Simula o ganho agregado ao marcar alavancas no Simulador "E se?" com retornos decrescentes suaves.
 */
export function simulateWhatIfScore(
  baseProjectedScore: number,
  cutoff: number,
  selectedLevers: RoiLeverItem[]
): {
  simulatedScore: number;
  totalGainPoints: number;
  totalHours: number;
  newGapToCutoff: number;
  crossesCutoff: boolean;
} {
  if (!selectedLevers || selectedLevers.length === 0) {
    return {
      simulatedScore: round1(baseProjectedScore),
      totalGainPoints: 0,
      totalHours: 0,
      newGapToCutoff: round1(baseProjectedScore - cutoff),
      crossesCutoff: baseProjectedScore >= cutoff,
    };
  }

  const rawGain = selectedLevers.reduce((acc, item) => acc + item.estimatedGainPoints, 0);
  const totalHours = round1(selectedLevers.reduce((acc, item) => acc + item.estimatedHours, 0));
  const headroom = Math.max(0, 96 - baseProjectedScore);
  // Retornos decrescentes suaves quanto mais perto de 96%
  const dampedGain = headroom > 0 ? (rawGain * headroom) / (headroom + rawGain * 0.35) : 0;
  const simulatedScore = round1(clamp(baseProjectedScore + dampedGain, 20, 96));
  const totalGainPoints = round1(simulatedScore - baseProjectedScore);

  return {
    simulatedScore,
    totalGainPoints,
    totalHours,
    newGapToCutoff: round1(simulatedScore - cutoff),
    crossesCutoff: simulatedScore >= cutoff,
  };
}

export interface TriageReviewScore {
  priorityScore: number;
  tier: 'critico' | 'alto' | 'moderado';
  estimatedImpactPts: number;
  reason: string;
}

/**
 * Pontua revisões do Diário no Modo Reta Final (Triage) cruzando
 * Alta Prevalência da Banca × Urgência FSRS-6 × Erros Pendentes.
 */
export function scoreReviewForTriageMode(params: {
  topic?: StudyTopic;
  review: TopicReview;
  bancaSlug: string;
  prevalentTopics: PrevalentTopic[];
  errorLogs: ErrorLog[];
  memoryState?: TopicMemoryState;
  todayDate?: string;
}): TriageReviewScore {
  const today = params.todayDate || getTodayDateString();
  const banca = getBancaBySlug(params.bancaSlug) || BANCAS_SEO[0];
  const subjectName = params.topic?.subject_name || '';
  const canonArea = params.topic ? normalizeCanonicalArea(params.topic.area) : null;
  const areaDist = canonArea
    ? banca.areaDistribution.find(d => d.area === canonArea)
    : undefined;
  const areaWeightPct = areaDist?.percentage ?? 20;

  const bancaTop = subjectName
    ? banca.topTopics.find(t => matchTopicByName(subjectName, t.topic))
    : undefined;
  const prevTop = subjectName
    ? params.prevalentTopics.find(p => matchTopicByName(subjectName, p.subject_name))
    : undefined;

  let prevalencePts = 5;
  if (bancaTop?.incidence === 'Muito Alta' || prevTop?.prevalence_level === 'ALTA') {
    prevalencePts = 40;
  } else if (bancaTop?.incidence === 'Alta' || prevTop?.prevalence_level === 'MEDIA') {
    prevalencePts = 22;
  }

  const overdueDays = Math.max(0, diffInDays(today, params.review.scheduled_date));
  const lowAccuracy = params.memoryState ? Math.max(0, 88 - params.memoryState.effectiveScoreToday) : 18;
  const urgencyPts = clamp(overdueDays * 2.5 + lowAccuracy * 0.6, 0, 35);

  const pendingErrors = params.topic
    ? params.errorLogs.filter(e => e.topic_id === params.topic!.id && !e.is_reviewed).length
    : 0;
  const errorPts = clamp(pendingErrors * 5, 0, 15);
  const areaPts = clamp((areaWeightPct / 30) * 10, 0, 10);

  const priorityScore = Math.round(clamp(prevalencePts + urgencyPts + errorPts + areaPts, 0, 100));
  const tier: TriageReviewScore['tier'] =
    priorityScore >= 65 ? 'critico' : priorityScore >= 40 ? 'alto' : 'moderado';
  const estimatedImpactPts = round1(clamp((priorityScore / 100) * 2.4, 0.3, 2.4));

  const reasonParts: string[] = [];
  if (bancaTop) reasonParts.push(`${bancaTop.incidence} na ${banca.shortName}`);
  else if (prevTop) reasonParts.push(`Prevalência ${prevTop.prevalence_level}`);
  if (overdueDays > 0) reasonParts.push(`${overdueDays}d atrasado`);
  if (pendingErrors > 0) reasonParts.push(`${pendingErrors} erro(s)`);

  return {
    priorityScore,
    tier,
    estimatedImpactPts,
    reason: reasonParts.join(' • ') || `Peso ${areaWeightPct}% na ${banca.shortName}`,
  };
}

export function getDefaultRadarConfig(profile?: {
  target_exams?: string[];
} | null): RadarConfig {
  const primary = detectDefaultBancaSlug(profile?.target_exams);
  return {
    selectedBancaSlug: primary,
    comparedBancaSlugs: detectDefaultComparedSlugs(profile?.target_exams, primary),
    specialtyOverride: null,
    examDateOverride: null,
    customCutoffs: {},
    triageModeEnabled: false,
  };
}

export function readRadarConfig(profile?: { target_exams?: string[] } | null): RadarConfig {
  const fallback = getDefaultRadarConfig(profile);
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(RADAR_CONFIG_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<RadarConfig>;
    const selectedBancaSlug =
      typeof parsed.selectedBancaSlug === 'string' && getBancaBySlug(parsed.selectedBancaSlug)
        ? parsed.selectedBancaSlug
        : fallback.selectedBancaSlug;
    const comparedBancaSlugs = Array.isArray(parsed.comparedBancaSlugs)
      ? parsed.comparedBancaSlugs
          .filter((s): s is string => typeof s === 'string' && Boolean(getBancaBySlug(s)))
          .slice(0, 4)
      : fallback.comparedBancaSlugs;
    const customCutoffs: Record<string, number> = {};
    if (parsed.customCutoffs && typeof parsed.customCutoffs === 'object') {
      for (const [k, v] of Object.entries(parsed.customCutoffs)) {
        const num = Number(v);
        if (Number.isFinite(num) && num >= 50 && num <= 98) {
          customCutoffs[k] = round1(num);
        }
      }
    }
    return {
      selectedBancaSlug,
      comparedBancaSlugs:
        comparedBancaSlugs.length > 0 ? comparedBancaSlugs : fallback.comparedBancaSlugs,
      specialtyOverride:
        typeof parsed.specialtyOverride === 'string' && parsed.specialtyOverride.trim()
          ? parsed.specialtyOverride
          : null,
      examDateOverride:
        typeof parsed.examDateOverride === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.examDateOverride)
          ? parsed.examDateOverride
          : null,
      customCutoffs,
      triageModeEnabled: Boolean(parsed.triageModeEnabled),
    };
  } catch {
    return fallback;
  }
}

export function saveRadarConfig(nextConfig: RadarConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RADAR_CONFIG_STORAGE_KEY, JSON.stringify(nextConfig));
    window.dispatchEvent(new Event(RADAR_CONFIG_EVENT));
  } catch {
    // Ignora erro de quota/privacidade
  }
}
