import {
  ErrorLogCause,
  FocusMode,
  FocusSessionStatus,
  ForestBoostType,
  ForestGardenState,
  MaturedGardenTree,
  NurserySlotState,
  StudySession,
  StudyTopic,
  TopicReview,
} from '@/types/database';
import { getTodayDateString } from './spaced-repetition';

export const STOPWATCH_CHIME_OPTIONS = [0, 15, 20, 25, 30] as const;
export const STOPWATCH_MAX_CONTINUOUS_OPTIONS = [0, 120, 180, 240] as const;
export const DEFAULT_MAX_CONTINUOUS_MINUTES = 180;
export const DEFAULT_SAME_TAB_RELOAD_WINDOW_MS = 8_000;
export const DEFAULT_STALE_HEARTBEAT_THRESHOLD_MS = 120_000;

export type FocusSoundPreset = 'bell' | 'crystal' | 'digital';
export type FocusSoundEvent = 'focus_end' | 'break_end' | 'periodic' | 'test';

export const FOCUS_SOUND_PRESETS: ReadonlyArray<{
  id: FocusSoundPreset;
  label: string;
  shortLabel: string;
}> = [
  { id: 'bell', label: 'Sino Harmônico', shortLabel: 'Sino' },
  { id: 'crystal', label: 'Cristal Suave', shortLabel: 'Cristal' },
  { id: 'digital', label: 'Alarme Clássico', shortLabel: 'Alarme' },
];

export const FOCUS_SOUND_VOLUME_OPTIONS = [0.4, 0.75, 1.0] as const;
export const DEFAULT_SOUND_VOLUME = 0.85;
export const DEFAULT_DAILY_CYCLE_GOAL = 4;
export const DEFAULT_LONG_BREAK_MINUTES = 15;
export const DEFAULT_LONG_BREAK_INTERVAL = 4;

export interface PersistedTimerRecoveryParams {
  status: 'idle' | 'running' | 'paused';
  mode: FocusMode;
  startedAtMs: number | null;
  accumulatedSeconds: number;
  lastActiveAtMs: number | null;
  ownerTabId?: string | null;
  currentTabId: string;
  nowMs: number;
  pauseOnClose: boolean;
  unloadedAtMs?: number | null;
  sameTabReloadWindowMs?: number;
  staleHeartbeatThresholdMs?: number;
}

export interface PersistedTimerRecoveryResult {
  shouldAutoPause: boolean;
  recoveredAccumulatedSeconds: number;
  pausedAtMs: number | null;
  reason: 'none' | 'page_closed' | 'stale_heartbeat';
}

/**
 * Avalia deterministicamente, ao hidratar uma sessão persistida no localStorage,
 * se um timer salvo como `running` deve continuar rodando (ex: F5 rápido na mesma aba
 * ou outra aba ainda ativa enviando heartbeat recente) ou se deve ser congelado
 * no último momento ativo (`unloadedAtMs` / `lastActiveAtMs` / `startedAtMs`),
 * evitando computar horas com a página fechada ou o computador hibernado.
 */
export function evaluatePersistedTimerRecovery(
  params: PersistedTimerRecoveryParams
): PersistedTimerRecoveryResult {
  const safeAccumulated = Math.max(0, Math.floor(Number(params.accumulatedSeconds) || 0));
  const rawSameTabWindow = params.sameTabReloadWindowMs;
  const sameTabWindow =
    typeof rawSameTabWindow === 'number' && Number.isFinite(rawSameTabWindow)
      ? Math.max(0, rawSameTabWindow)
      : DEFAULT_SAME_TAB_RELOAD_WINDOW_MS;
  const rawStaleThreshold = params.staleHeartbeatThresholdMs;
  const staleThreshold =
    typeof rawStaleThreshold === 'number' && Number.isFinite(rawStaleThreshold)
      ? Math.max(0, rawStaleThreshold)
      : DEFAULT_STALE_HEARTBEAT_THRESHOLD_MS;

  if (params.status !== 'running' || !params.pauseOnClose) {
    return {
      shouldAutoPause: false,
      recoveredAccumulatedSeconds: safeAccumulated,
      pausedAtMs: null,
      reason: 'none',
    };
  }

  const startedAtMs =
    typeof params.startedAtMs === 'number' && Number.isFinite(params.startedAtMs)
      ? params.startedAtMs
      : null;
  const lastActiveAtMs =
    typeof params.lastActiveAtMs === 'number' && Number.isFinite(params.lastActiveAtMs)
      ? params.lastActiveAtMs
      : null;
  const unloadedAtMs =
    typeof params.unloadedAtMs === 'number' && Number.isFinite(params.unloadedAtMs)
      ? params.unloadedAtMs
      : null;
  const nowMs = Number.isFinite(params.nowMs) ? params.nowMs : Date.now();

  const freezeAtTimestamp = (
    targetMs: number,
    reason: 'page_closed' | 'stale_heartbeat'
  ): PersistedTimerRecoveryResult => {
    const clampedPauseMs = Math.min(nowMs, targetMs);
    const deltaSec =
      startedAtMs !== null
        ? Math.max(0, Math.floor((clampedPauseMs - startedAtMs) / 1000))
        : 0;
    return {
      shouldAutoPause: true,
      recoveredAccumulatedSeconds: safeAccumulated + deltaSec,
      pausedAtMs: clampedPauseMs,
      reason,
    };
  };

  // Caso 1: a aba registrou descarregamento explícito (pagehide / beforeunload / freeze)
  if (unloadedAtMs !== null) {
    const isSameTab = Boolean(params.ownerTabId && params.ownerTabId === params.currentTabId);
    const unloadGapMs = nowMs - unloadedAtMs;
    if (isSameTab && unloadGapMs >= 0 && unloadGapMs <= sameTabWindow) {
      return {
        shouldAutoPause: false,
        recoveredAccumulatedSeconds: safeAccumulated,
        pausedAtMs: null,
        reason: 'none',
      };
    }
    return freezeAtTimestamp(unloadedAtMs, 'page_closed');
  }

  // Caso 2: sem unload explícito (crash, kill do navegador, hibernação ou outra aba ainda aberta)
  const referenceActiveMs = lastActiveAtMs ?? startedAtMs;
  if (referenceActiveMs === null) {
    return {
      shouldAutoPause: true,
      recoveredAccumulatedSeconds: safeAccumulated,
      pausedAtMs: nowMs,
      reason: 'stale_heartbeat',
    };
  }

  const heartbeatAgeMs = nowMs - referenceActiveMs;
  if (heartbeatAgeMs <= staleThreshold) {
    return {
      shouldAutoPause: false,
      recoveredAccumulatedSeconds: safeAccumulated,
      pausedAtMs: null,
      reason: 'none',
    };
  }

  return freezeAtTimestamp(referenceActiveMs, 'stale_heartbeat');
}

export type TreeGrowthStage = 'seed' | 'sprout' | 'sapling' | 'mature';

export const TREE_BLOCK_SECONDS = 25 * 60; // 25 minutos por estágio de crescimento
export const STAGE_BLOCK_SECONDS = TREE_BLOCK_SECONDS;
export const STAGES_PER_TREE = 4;
export const FULL_TREE_SECONDS = STAGE_BLOCK_SECONDS * STAGES_PER_TREE; // 100 min (4 estágios de 25 min)

export const BOOST_CONFIG: Record<
  ForestBoostType,
  {
    questionsRequired: number;
    bonusSeconds: number;
    label: string;
    shortLabel: string;
    effectDesc: string;
    appliesToAllSlots?: boolean;
  }
> = {
  water: {
    questionsRequired: 10,
    bonusSeconds: 10 * 60,
    label: 'Água Cristalina',
    shortLabel: 'Água',
    effectDesc: '+10 min no canteiro selecionado',
  },
  fertilizer: {
    questionsRequired: 25,
    bonusSeconds: 25 * 60,
    label: 'Adubo Orgânico',
    shortLabel: 'Adubo',
    effectDesc: '+25 min (+1 estágio) no canteiro',
  },
  bees: {
    questionsRequired: 50,
    bonusSeconds: 25 * 60,
    label: 'Enxame de Abelhas',
    shortLabel: 'Abelhas',
    effectDesc: '+1 estágio nos 3 canteiros ao mesmo tempo',
    appliesToAllSlots: true,
  },
};

/**
 * Calcula quantas árvores foram cultivadas em uma sessão ao vivo e seu status final.
 * - Pomodoro: ganha >= 1 árvore somente se atingir o tempo planejado (mínimo 60s se custom).
 *   Se interrompido antes do término com >= 60s, registra galho seco ('withered', 0 árvores).
 * - Cronômetro Livre: ganha 1 árvore a cada 25 minutos completos (1500s) sem penalidade.
 */
export function calculateFocusOutcome(
  mode: FocusMode,
  durationSeconds: number,
  plannedSeconds?: number | null
): { status: FocusSessionStatus; treesEarned: number; shouldRecord: boolean } {
  const safeDuration = Math.max(0, Math.floor(durationSeconds));

  if (safeDuration < 60) {
    return { status: 'withered', treesEarned: 0, shouldRecord: false };
  }

  if (mode === 'pomodoro') {
    const target = Math.max(60, Math.floor(plannedSeconds || TREE_BLOCK_SECONDS));
    if (safeDuration >= target) {
      const treesEarned = Math.max(1, Math.floor(safeDuration / TREE_BLOCK_SECONDS));
      return { status: 'completed', treesEarned, shouldRecord: true };
    }
    return { status: 'withered', treesEarned: 0, shouldRecord: true };
  }

  // Modo cronômetro livre: 1 árvore a cada 25 min completos
  const treesEarned = Math.floor(safeDuration / TREE_BLOCK_SECONDS);
  return { status: 'completed', treesEarned, shouldRecord: true };
}

/**
 * Retorna o estágio visual de crescimento da árvore com base na fração de progresso (0..1).
 * 4 estágios (4 × 25 min = 100 min no viveiro paralelo):
 *  - [0.00, 0.25): Estágio 1 — Semente germinando
 *  - [0.25, 0.50): Estágio 2 — Broto folhoso
 *  - [0.50, 0.75): Estágio 3 — Árvore jovem
 *  - [0.75, 1.00]: Estágio 4 — Copa em floração (quase pronta para a floresta)
 */
export function getTreeGrowthStage(progressRatio: number): TreeGrowthStage {
  const p = Math.max(0, Math.min(1, progressRatio));
  if (p < 0.25) return 'seed';
  if (p < 0.5) return 'sprout';
  if (p < 0.75) return 'sapling';
  return 'mature';
}

export function getTreeStageLabel(stage: TreeGrowthStage): string {
  switch (stage) {
    case 'seed':
      return 'Estágio 1/4 • Semente germinando';
    case 'sprout':
      return 'Estágio 2/4 • Broto em crescimento';
    case 'sapling':
      return 'Estágio 3/4 • Árvore jovem';
    case 'mature':
      return 'Estágio 4/4 • Copa em floração';
  }
}

export function createDefaultForestGarden(areaNames: string[]): ForestGardenState {
  const fallback = [
    'Clínica Médica',
    'Cirurgia Geral',
    'Pediatria',
    'Ginecologia e Obstetrícia',
    'Medicina Preventiva',
  ];
  const getArea = (idx: number) => areaNames[idx] || areaNames[0] || fallback[idx] || 'Clínica Médica';

  return {
    activeSlotIndex: 0,
    slots: [
      { slotIndex: 0, area: getArea(0), topicId: null, subjectName: null, accumulatedSeconds: 0, boostedSeconds: 0, plotSeed: 137 },
      { slotIndex: 1, area: getArea(1), topicId: null, subjectName: null, accumulatedSeconds: 0, boostedSeconds: 0, plotSeed: 491 },
      { slotIndex: 2, area: getArea(2), topicId: null, subjectName: null, accumulatedSeconds: 0, boostedSeconds: 0, plotSeed: 829 },
    ],
    boostsSpent: { water: 0, fertilizer: 0, bees: 0 },
    maturedTrees: [],
  };
}

export function normalizeForestGarden(raw: unknown, areaNames: string[]): ForestGardenState {
  const base = createDefaultForestGarden(areaNames);
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<ForestGardenState>;

  const activeIdx = obj.activeSlotIndex === 1 || obj.activeSlotIndex === 2 ? obj.activeSlotIndex : 0;
  const rawSlots = Array.isArray(obj.slots) ? obj.slots : [];

  const normalizedSlots: [NurserySlotState, NurserySlotState, NurserySlotState] = [0, 1, 2].map(idx => {
    const src = rawSlots[idx];
    const def = base.slots[idx];
    if (!src || typeof src !== 'object') return def;
    const validArea =
      typeof src.area === 'string' && (areaNames.length === 0 || areaNames.includes(src.area))
        ? src.area
        : def.area;
    return {
      slotIndex: idx as 0 | 1 | 2,
      area: validArea,
      topicId: typeof src.topicId === 'string' ? src.topicId : null,
      subjectName: typeof src.subjectName === 'string' ? src.subjectName : null,
      accumulatedSeconds: Math.max(0, Math.min(FULL_TREE_SECONDS - 1, Math.floor(Number(src.accumulatedSeconds) || 0))),
      boostedSeconds: Math.max(0, Math.min(FULL_TREE_SECONDS - 1, Math.floor(Number(src.boostedSeconds) || 0))),
      plotSeed: typeof src.plotSeed === 'number' ? src.plotSeed : def.plotSeed,
      beesActiveUntilMs: typeof src.beesActiveUntilMs === 'number' ? src.beesActiveUntilMs : undefined,
      lastBoostAtMs: typeof src.lastBoostAtMs === 'number' ? src.lastBoostAtMs : undefined,
    };
  }) as [NurserySlotState, NurserySlotState, NurserySlotState];

  const spent = obj.boostsSpent || { water: 0, fertilizer: 0, bees: 0 };
  const matured: MaturedGardenTree[] = Array.isArray(obj.maturedTrees)
    ? obj.maturedTrees
        .filter(
          (t): t is MaturedGardenTree =>
            Boolean(t && typeof t === 'object' && typeof t.id === 'string' && typeof t.area === 'string')
        )
        .slice(-120)
    : [];

  return {
    activeSlotIndex: activeIdx,
    slots: normalizedSlots,
    boostsSpent: {
      water: Math.max(0, Math.floor(Number(spent.water) || 0)),
      fertilizer: Math.max(0, Math.floor(Number(spent.fertilizer) || 0)),
      bees: Math.max(0, Math.floor(Number(spent.bees) || 0)),
    },
    maturedTrees: matured,
  };
}

export function getNurserySlotProgress(accumulatedSeconds: number) {
  const clamped = Math.max(0, Math.min(FULL_TREE_SECONDS, accumulatedSeconds));
  const progressRatio = clamped / FULL_TREE_SECONDS;
  const stage = getTreeGrowthStage(progressRatio);
  const stageNumber: 1 | 2 | 3 | 4 =
    clamped < STAGE_BLOCK_SECONDS
      ? 1
      : clamped < STAGE_BLOCK_SECONDS * 2
      ? 2
      : clamped < STAGE_BLOCK_SECONDS * 3
      ? 3
      : 4;
  const currentStageElapsed = clamped % STAGE_BLOCK_SECONDS;
  const stageProgressRatio = clamped >= FULL_TREE_SECONDS ? 1 : currentStageElapsed / STAGE_BLOCK_SECONDS;
  const remainingToNextStageSec =
    clamped >= FULL_TREE_SECONDS ? 0 : STAGE_BLOCK_SECONDS - currentStageElapsed;
  const remainingToMatureSec = Math.max(0, FULL_TREE_SECONDS - clamped);

  return {
    stageNumber,
    stage,
    progressRatio,
    stageProgressRatio,
    remainingToNextStageSec,
    remainingToMatureSec,
  };
}

export function getBoostWallet(
  totalQuestions: number,
  boostsSpent: ForestGardenState['boostsSpent']
) {
  const safeQ = Math.max(0, Math.floor(totalQuestions));
  const earned = {
    water: Math.floor(safeQ / BOOST_CONFIG.water.questionsRequired),
    fertilizer: Math.floor(safeQ / BOOST_CONFIG.fertilizer.questionsRequired),
    bees: Math.floor(safeQ / BOOST_CONFIG.bees.questionsRequired),
  };

  return {
    earned,
    available: {
      water: Math.max(0, earned.water - Math.max(0, boostsSpent.water)),
      fertilizer: Math.max(0, earned.fertilizer - Math.max(0, boostsSpent.fertilizer)),
      bees: Math.max(0, earned.bees - Math.max(0, boostsSpent.bees)),
    },
    nextInQuestions: {
      water:
        BOOST_CONFIG.water.questionsRequired -
        (safeQ % BOOST_CONFIG.water.questionsRequired),
      fertilizer:
        BOOST_CONFIG.fertilizer.questionsRequired -
        (safeQ % BOOST_CONFIG.fertilizer.questionsRequired),
      bees:
        BOOST_CONFIG.bees.questionsRequired -
        (safeQ % BOOST_CONFIG.bees.questionsRequired),
    },
  };
}

export function advanceNurserySlot(
  slot: NurserySlotState,
  addSeconds: number,
  isBoost: boolean,
  todayDate: string,
  nowMs = Date.now(),
  extraFlags?: {
    activateBees?: boolean;
    source?: 'session' | 'boost';
    durationSeconds?: number;
    areaOverride?: string;
    subjectNameOverride?: string | null;
    sessionId?: string;
  }
): { updatedSlot: NurserySlotState; harvestedTrees: MaturedGardenTree[] } {
  const safeAdd = Math.max(0, Math.floor(addSeconds));
  const rawTotal = Math.max(0, Math.floor(slot.accumulatedSeconds)) + safeAdd;
  const maturedCount = Math.floor(rawTotal / FULL_TREE_SECONDS);
  const remainderSeconds = rawTotal % FULL_TREE_SECONDS;

  const resolvedArea = extraFlags?.areaOverride || slot.area;
  const resolvedSubject =
    extraFlags?.subjectNameOverride !== undefined
      ? extraFlags.subjectNameOverride
      : slot.subjectName || null;
  const resolvedSource = extraFlags?.source || (isBoost ? 'boost' : 'session');

  const harvestedTrees: MaturedGardenTree[] = [];
  for (let i = 0; i < maturedCount; i++) {
    harvestedTrees.push({
      id: `mature-${slot.slotIndex}-${nowMs}-${i}-${Math.random().toString(36).slice(2, 6)}`,
      area: resolvedArea,
      subjectName: resolvedSubject,
      completedAtIso: new Date(nowMs).toISOString(),
      sessionDate: todayDate,
      durationSeconds: extraFlags?.durationSeconds ?? FULL_TREE_SECONDS,
      source: resolvedSource,
      ...(extraFlags?.sessionId ? { sessionId: extraFlags.sessionId } : {}),
    });
  }

  const nextBoosted =
    maturedCount > 0
      ? isBoost
        ? Math.min(remainderSeconds, safeAdd)
        : 0
      : Math.min(remainderSeconds, (slot.boostedSeconds || 0) + (isBoost ? safeAdd : 0));

  const updatedSlot: NurserySlotState = {
    ...slot,
    accumulatedSeconds: remainderSeconds,
    boostedSeconds: nextBoosted,
    plotSeed:
      maturedCount > 0
        ? Math.floor(((nowMs % 99991) + (slot.plotSeed || 1) * 7 + slot.slotIndex * 131 + 17) % 100000)
        : slot.plotSeed,
    lastBoostAtMs: isBoost ? nowMs : slot.lastBoostAtMs,
    beesActiveUntilMs: extraFlags?.activateBees ? nowMs + 6 * 60 * 60 * 1000 : slot.beesActiveUntilMs,
  };

  return { updatedSlot, harvestedTrees };
}

export function applyBoostToGarden(
  garden: ForestGardenState,
  totalQuestions: number,
  boostType: ForestBoostType,
  targetSlotIndex: 0 | 1 | 2,
  todayDate: string,
  nowMs = Date.now()
): { nextGarden: ForestGardenState; harvestedCount: number; applied: boolean } {
  const wallet = getBoostWallet(totalQuestions, garden.boostsSpent);
  if (wallet.available[boostType] <= 0) {
    return { nextGarden: garden, harvestedCount: 0, applied: false };
  }

  const cfg = BOOST_CONFIG[boostType];
  const allHarvested: MaturedGardenTree[] = [];

  const nextSlots = garden.slots.map((slot, idx) => {
    const shouldApply = cfg.appliesToAllSlots || idx === targetSlotIndex;
    if (!shouldApply) return slot;

    const { updatedSlot, harvestedTrees } = advanceNurserySlot(
      slot,
      cfg.bonusSeconds,
      true,
      todayDate,
      nowMs,
      {
        activateBees: boostType === 'bees',
        source: 'boost',
        durationSeconds: FULL_TREE_SECONDS,
      }
    );
    allHarvested.push(...harvestedTrees);
    return updatedSlot;
  }) as [NurserySlotState, NurserySlotState, NurserySlotState];

  const nextGarden: ForestGardenState = {
    ...garden,
    slots: nextSlots,
    boostsSpent: {
      ...garden.boostsSpent,
      [boostType]: (garden.boostsSpent[boostType] || 0) + 1,
    },
    maturedTrees: [...(garden.maturedTrees || []), ...allHarvested].slice(-120),
  };

  return {
    nextGarden,
    harvestedCount: allHarvested.length,
    applied: true,
  };
}

/**
 * Filtra árvores de `forestGarden.maturedTrees` evitando duplicação com árvores já contabilizadas
 * em `study_sessions` (`trees_earned > 0`).
 * - Árvores com `source === 'boost'` (ou legado sem `source`/`sessionId`) são sempre mantidas.
 * - Árvores com `source === 'session'` que já correspondem a uma sessão presente em `sessions`
 *   (por `sessionId`) não são duplicadas na contagem nem na renderização.
 */
export function getExtraMaturedGardenTrees(
  sessions: Array<Pick<StudySession, 'id'>>,
  maturedTrees: MaturedGardenTree[]
): MaturedGardenTree[] {
  if (!maturedTrees || maturedTrees.length === 0) return [];
  const sessionIds = new Set(sessions.map(s => s.id));
  return maturedTrees.filter(tree => {
    if (tree.source === 'session') {
      if (tree.sessionId && sessionIds.has(tree.sessionId)) {
        return false;
      }
      // Se veio de sessão mas o id não está em `sessions` (ex: filtro/histórico antigo sem id), evita duplicar se não houver sessionId
      if (!tree.sessionId) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Formata segundos em MM:SS (ou HH:MM:SS quando >= 1 hora).
 */
export function formatSecondsHMS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(
      seconds
    ).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Formata duração total em texto legível (ex: "2h 15min" ou "45min").
 */
export function formatDurationCompact(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const totalMinutes = Math.floor(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours === 0) {
    return `${totalMinutes}min`;
  }
  if (minutes === 0) {
    return `${hours}h`;
  }
  return `${hours}h ${minutes}min`;
}

interface ToneSegment {
  freq: number;
  startSec: number;
  durationSec: number;
  amp: number;
}

const SAMPLE_RATE = 44100;
const cachedWavUrls = new Map<string, string>();
let silentWavUrl: string | null = null;
let sharedAudioEl: HTMLAudioElement | null = null;
let sharedAudioCtx: AudioContext | null = null;
let isPlayingRealAlert = false;

function getSequenceForSound(preset: FocusSoundPreset, event: FocusSoundEvent): {
  totalSec: number;
  tones: ToneSegment[];
} {
  if (preset === 'digital') {
    if (event === 'focus_end') {
      return {
        totalSec: 2.25,
        tones: [
          { freq: 880, startSec: 0.0, durationSec: 0.16, amp: 0.78 },
          { freq: 1046.5, startSec: 0.2, durationSec: 0.18, amp: 0.84 },
          { freq: 880, startSec: 0.44, durationSec: 0.16, amp: 0.78 },
          { freq: 1046.5, startSec: 0.64, durationSec: 0.22, amp: 0.88 },
          { freq: 880, startSec: 1.15, durationSec: 0.16, amp: 0.78 },
          { freq: 1046.5, startSec: 1.35, durationSec: 0.18, amp: 0.84 },
          { freq: 1174.66, startSec: 1.59, durationSec: 0.34, amp: 0.92 },
        ],
      };
    }
    if (event === 'break_end') {
      return {
        totalSec: 1.65,
        tones: [
          { freq: 783.99, startSec: 0.0, durationSec: 0.16, amp: 0.8 },
          { freq: 1046.5, startSec: 0.2, durationSec: 0.22, amp: 0.86 },
          { freq: 783.99, startSec: 0.78, durationSec: 0.16, amp: 0.8 },
          { freq: 1046.5, startSec: 0.98, durationSec: 0.28, amp: 0.88 },
        ],
      };
    }
    return {
      totalSec: 1.05,
      tones: [
        { freq: 880, startSec: 0.0, durationSec: 0.14, amp: 0.75 },
        { freq: 1046.5, startSec: 0.18, durationSec: 0.14, amp: 0.82 },
        { freq: 1046.5, startSec: 0.38, durationSec: 0.24, amp: 0.86 },
      ],
    };
  }

  // Timbres 'bell' e 'crystal' compartilham melodias musicais claras e audíveis
  if (event === 'focus_end') {
    return {
      totalSec: 2.25,
      tones: [
        { freq: 523.25, startSec: 0.0, durationSec: 0.45, amp: 0.75 },   // Dó5
        { freq: 659.25, startSec: 0.14, durationSec: 0.48, amp: 0.78 },  // Mi5
        { freq: 783.99, startSec: 0.28, durationSec: 0.55, amp: 0.82 },  // Sol5
        { freq: 1046.5, startSec: 0.44, durationSec: 0.7, amp: 0.9 },    // Dó6
        { freq: 659.25, startSec: 1.05, durationSec: 0.45, amp: 0.78 },  // Mi5
        { freq: 783.99, startSec: 1.2, durationSec: 0.52, amp: 0.84 },   // Sol5
        { freq: 1046.5, startSec: 1.36, durationSec: 0.85, amp: 0.95 },  // Dó6
      ],
    };
  }
  if (event === 'break_end') {
    return {
      totalSec: 1.65,
      tones: [
        { freq: 783.99, startSec: 0.0, durationSec: 0.42, amp: 0.82 },   // Sol5
        { freq: 1046.5, startSec: 0.18, durationSec: 0.52, amp: 0.88 },  // Dó6
        { freq: 783.99, startSec: 0.76, durationSec: 0.42, amp: 0.82 },  // Sol5
        { freq: 1046.5, startSec: 0.94, durationSec: 0.65, amp: 0.92 },  // Dó6
      ],
    };
  }
  return {
    totalSec: 1.05,
    tones: [
      { freq: 659.25, startSec: 0.0, durationSec: 0.36, amp: 0.78 },   // Mi5
      { freq: 783.99, startSec: 0.14, durationSec: 0.42, amp: 0.82 },  // Sol5
      { freq: 1046.5, startSec: 0.28, durationSec: 0.68, amp: 0.88 },  // Dó6
    ],
  };
}

function encodePcm16MonoWavBlob(samples: Float32Array, sampleRate: number): string {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

function getOrBuildWavUrl(preset: FocusSoundPreset, event: FocusSoundEvent): string | null {
  if (typeof window === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return null;
  }
  const key = `${preset}:${event}`;
  const existing = cachedWavUrls.get(key);
  if (existing) return existing;

  const { totalSec, tones } = getSequenceForSound(preset, event);
  const totalSamples = Math.max(1, Math.floor(totalSec * SAMPLE_RATE));
  const mix = new Float32Array(totalSamples);

  for (const tone of tones) {
    const startIdx = Math.floor(tone.startSec * SAMPLE_RATE);
    const lenIdx = Math.floor(tone.durationSec * SAMPLE_RATE);
    const endIdx = Math.min(totalSamples, startIdx + lenIdx);
    const attackSamples = Math.max(1, Math.floor(0.008 * SAMPLE_RATE));
    const releaseSamples = Math.max(1, Math.floor(0.012 * SAMPLE_RATE));

    for (let i = startIdx; i < endIdx; i++) {
      const localSample = i - startIdx;
      const t = localSample / SAMPLE_RATE;
      const tau = tone.durationSec > 0 ? localSample / lenIdx : 1;

      let env = 1;
      if (localSample < attackSamples) {
        env = localSample / attackSamples;
      } else if (preset === 'digital') {
        const remain = endIdx - i;
        const releaseEnv = remain < releaseSamples ? remain / releaseSamples : 1;
        env = releaseEnv * Math.exp(-tau * 0.4);
      } else {
        const decayRate = preset === 'crystal' ? 4.2 : 3.2;
        env = Math.exp(-tau * decayRate);
      }

      const twoPi = 2 * Math.PI * t;
      let wave = 0;
      if (preset === 'bell') {
        wave =
          Math.sin(twoPi * tone.freq) * 0.68 +
          Math.sin(twoPi * tone.freq * 2) * 0.22 * Math.exp(-t * 6) +
          Math.sin(twoPi * tone.freq * 3) * 0.1 * Math.exp(-t * 9);
      } else if (preset === 'crystal') {
        wave =
          Math.sin(twoPi * tone.freq) * 0.7 +
          Math.sin(twoPi * tone.freq * 2.756) * 0.2 * Math.exp(-t * 10) +
          Math.sin(twoPi * tone.freq * 5.404) * 0.1 * Math.exp(-t * 14);
      } else {
        // Digital: pulso limpo enriquecido (fundamental + 2º e 3º harmônicos moderados)
        wave =
          Math.sin(twoPi * tone.freq) * 0.72 +
          Math.sin(twoPi * tone.freq * 2) * 0.18 +
          Math.sin(twoPi * tone.freq * 3) * 0.1;
      }

      mix[i] += wave * env * tone.amp * 0.45;
    }
  }

  // Normalização suave anti-clipping
  let peak = 0;
  for (let i = 0; i < totalSamples; i++) {
    const abs = Math.abs(mix[i]);
    if (abs > peak) peak = abs;
  }
  if (peak > 0.85) {
    const norm = 0.85 / peak;
    for (let i = 0; i < totalSamples; i++) {
      mix[i] *= norm;
    }
  }

  const url = encodePcm16MonoWavBlob(mix, SAMPLE_RATE);
  cachedWavUrls.set(key, url);
  return url;
}

function getOrBuildSilentWavUrl(): string | null {
  if (typeof window === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return null;
  }
  if (silentWavUrl) return silentWavUrl;
  const silent = new Float32Array(Math.floor(0.02 * SAMPLE_RATE)); // 20ms silêncio
  silentWavUrl = encodePcm16MonoWavBlob(silent, SAMPLE_RATE);
  return silentWavUrl;
}

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

function getSharedAudioElement(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!sharedAudioEl) {
    sharedAudioEl = new Audio();
    sharedAudioEl.preload = 'auto';
    sharedAudioEl.addEventListener('ended', () => {
      isPlayingRealAlert = false;
    });
    sharedAudioEl.addEventListener('pause', () => {
      isPlayingRealAlert = false;
    });
  }
  return sharedAudioEl;
}

function playFallbackWebAudio(
  preset: FocusSoundPreset,
  event: FocusSoundEvent,
  volume: number
): void {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const { tones } = getSequenceForSound(preset, event);
    const startBase = ctx.currentTime + 0.02;
    const clampedVol = Math.max(0.05, Math.min(1, volume));

    tones.forEach(tone => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = preset === 'digital' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(tone.freq, startBase + tone.startSec);

      const peakGain = Math.min(0.45, 0.42 * clampedVol * tone.amp);
      const t0 = startBase + tone.startSec;
      const tEnd = t0 + tone.durationSec;

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.01, peakGain), t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(tEnd + 0.03);
    });
  } catch {
    // Ignora caso o navegador bloqueie áudio
  }
}

/**
 * Desbloqueia os canais de áudio (AudioContext + HTMLAudioElement) sincronamente
 * dentro de um gesto explícito do usuário (ex: botão Iniciar / Testar Som).
 */
export function unlockFocusAudio(): void {
  if (typeof window === 'undefined') return;
  try {
    const ctx = getSharedAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const buffer = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.start(0);
    }
  } catch {
    // Ignora falha de AudioContext
  }

  try {
    const el = getSharedAudioElement();
    if (el && !isPlayingRealAlert && el.paused) {
      const primeUrl = getOrBuildSilentWavUrl();
      if (primeUrl) {
        el.muted = true;
        el.volume = 0;
        el.src = primeUrl;
        const p = el.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            if (!isPlayingRealAlert) {
              el.pause();
              el.currentTime = 0;
              el.muted = false;
            }
          }).catch(() => {
            el.muted = false;
          });
        }
      }
    }
  } catch {
    // Ignora falha de prime do HTMLAudioElement
  }
}

/**
 * Reproduz alerta sonoro nítido e audível usando WAV sintetizado via HTMLAudioElement
 * (com fallback automático para Web Audio API), resistente a abas em segundo plano.
 */
export function playFocusAlertSound(
  preset: FocusSoundPreset = 'bell',
  event: FocusSoundEvent = 'focus_end',
  volume = DEFAULT_SOUND_VOLUME
): void {
  if (typeof window === 'undefined') return;
  const clampedVol = Math.max(0.05, Math.min(1, Number.isFinite(volume) ? volume : DEFAULT_SOUND_VOLUME));

  try {
    const el = getSharedAudioElement();
    const wavUrl = getOrBuildWavUrl(preset, event);
    if (el && wavUrl) {
      isPlayingRealAlert = true;
      el.pause();
      el.src = wavUrl;
      el.muted = false;
      el.volume = clampedVol;
      el.currentTime = 0;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          isPlayingRealAlert = false;
          playFallbackWebAudio(preset, event, clampedVol);
        });
      }
      return;
    }
  } catch {
    isPlayingRealAlert = false;
  }

  playFallbackWebAudio(preset, event, clampedVol);
}

/**
 * Alias de compatibilidade que aciona o motor híbrido padrão.
 */
export function playGentleChime(): void {
  playFocusAlertSound('bell', 'focus_end', DEFAULT_SOUND_VOLUME);
}

export interface DailyPomodoroCycleSquare {
  cycleNumber: number;
  isBonus: boolean;
  state: 'completed' | 'active' | 'empty';
  area?: string;
  subjectName?: string | null;
  durationSeconds?: number;
  progressRatio?: number;
  sessionId?: string;
}

export interface DailyPomodoroCyclesSummary {
  completedCount: number;
  dailyGoal: number;
  goalReached: boolean;
  currentCycleNumber: number | null;
  squares: DailyPomodoroCycleSquare[];
}

/**
 * Monta a lista de quadradinhos de ciclos Pomodoro do dia com base nas sessões
 * concluídas hoje (`mode === 'pomodoro' && status === 'completed'`) mais o bloco atual ativo.
 */
export function buildDailyPomodoroCyclesSummary(params: {
  sessions: Array<
    Pick<
      StudySession,
      'id' | 'session_date' | 'mode' | 'status' | 'area' | 'subject_name' | 'duration_seconds' | 'started_at' | 'created_at'
    >
  >;
  todayDate: string;
  dailyGoal: number;
  isFocusActive: boolean;
  activeArea: string;
  activeSubjectName?: string | null;
  activeProgressRatio: number;
}): DailyPomodoroCyclesSummary {
  const safeGoal = Math.max(
    1,
    Math.min(12, Math.round(Number(params.dailyGoal) || DEFAULT_DAILY_CYCLE_GOAL))
  );

  const completed = (params.sessions || [])
    .filter(
      s =>
        s.session_date === params.todayDate &&
        s.mode === 'pomodoro' &&
        s.status === 'completed'
    )
    .slice()
    .sort((a, b) => {
      const ta = new Date(a.started_at || a.created_at).getTime();
      const tb = new Date(b.started_at || b.created_at).getTime();
      return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
    });

  const completedCount = completed.length;
  const goalReached = completedCount >= safeGoal;
  const currentCycleNumber = params.isFocusActive ? completedCount + 1 : null;
  const totalSquares = Math.max(
    safeGoal,
    completedCount + (params.isFocusActive ? 1 : 0)
  );
  const clampedActiveRatio = Math.max(
    0,
    Math.min(1, Number.isFinite(params.activeProgressRatio) ? params.activeProgressRatio : 0)
  );

  const squares: DailyPomodoroCycleSquare[] = [];
  for (let i = 0; i < totalSquares; i++) {
    const cycleNumber = i + 1;
    const isBonus = cycleNumber > safeGoal;
    if (i < completedCount) {
      const s = completed[i];
      squares.push({
        cycleNumber,
        isBonus,
        state: 'completed',
        area: s.area,
        subjectName: s.subject_name ?? null,
        durationSeconds: s.duration_seconds,
        sessionId: s.id,
      });
    } else if (params.isFocusActive && i === completedCount) {
      squares.push({
        cycleNumber,
        isBonus,
        state: 'active',
        area: params.activeArea,
        subjectName: params.activeSubjectName ?? null,
        progressRatio: clampedActiveRatio,
      });
    } else {
      squares.push({
        cycleNumber,
        isBonus,
        state: 'empty',
      });
    }
  }

  return {
    completedCount,
    dailyGoal: safeGoal,
    goalReached,
    currentCycleNumber,
    squares,
  };
}

/**
 * Calcula a duração do próximo intervalo ao finalizar um bloco de foco Pomodoro,
 * aplicando a Pausa Longa a cada `longBreakInterval` ciclos concluídos no dia.
 */
export function computeNextBreakDurationMinutes(params: {
  completedFocusCountBeforeThis: number;
  shortBreakMinutes: number;
  longBreakEnabled: boolean;
  longBreakMinutes: number;
  longBreakInterval?: number;
}): { breakMinutes: number; isLongBreak: boolean; nextCompletedCount: number } {
  const safeBefore = Math.max(0, Math.floor(Number(params.completedFocusCountBeforeThis) || 0));
  const nextCompletedCount = safeBefore + 1;
  const interval = Math.max(
    2,
    Math.floor(Number(params.longBreakInterval) || DEFAULT_LONG_BREAK_INTERVAL)
  );
  const safeShort = Math.max(1, Math.min(60, Math.round(Number(params.shortBreakMinutes) || 5)));
  const safeLong = Math.max(
    5,
    Math.min(60, Math.round(Number(params.longBreakMinutes) || DEFAULT_LONG_BREAK_MINUTES))
  );

  if (params.longBreakEnabled && nextCompletedCount % interval === 0) {
    return {
      breakMinutes: safeLong,
      isLongBreak: true,
      nextCompletedCount,
    };
  }

  return {
    breakMinutes: safeShort,
    isLongBreak: false,
    nextCompletedCount,
  };
}

/**
 * Avalia a transição automática entre Foco -> Pausa e Pausa -> Próximo Foco,
 * aplicando trava anti-esquecimento quando ambos os auto-inícios estão ligados
 * e uma bateria de `max(2, dailyCycleGoal)` ciclos fechou sem interação humana.
 */
export function evaluatePomodoroAutoTransition(params: {
  finishedPhase: 'focus' | 'break';
  autoStartBreak: boolean;
  autoStartFocus: boolean;
  autoFocusCyclesSinceInteraction: number;
  dailyCycleGoal: number;
}): {
  nextPhase: 'focus' | 'break';
  nextStatus: 'idle' | 'running';
  nextAutoFocusCycles: number;
  hitSafetyCap: boolean;
} {
  const cap = Math.max(
    2,
    Math.min(12, Math.round(Number(params.dailyCycleGoal) || DEFAULT_DAILY_CYCLE_GOAL))
  );
  const currCycles = Math.max(
    0,
    Math.floor(Number(params.autoFocusCyclesSinceInteraction) || 0)
  );

  if (params.finishedPhase === 'focus') {
    const nextCycles = currCycles + 1;
    if (params.autoStartBreak && params.autoStartFocus && nextCycles >= cap) {
      return {
        nextPhase: 'break',
        nextStatus: 'idle',
        nextAutoFocusCycles: 0,
        hitSafetyCap: true,
      };
    }
    if (params.autoStartBreak) {
      return {
        nextPhase: 'break',
        nextStatus: 'running',
        nextAutoFocusCycles: nextCycles,
        hitSafetyCap: false,
      };
    }
    return {
      nextPhase: 'break',
      nextStatus: 'idle',
      nextAutoFocusCycles: 0,
      hitSafetyCap: false,
    };
  }

  // finishedPhase === 'break'
  if (params.autoStartFocus) {
    return {
      nextPhase: 'focus',
      nextStatus: 'running',
      nextAutoFocusCycles: currCycles,
      hitSafetyCap: false,
    };
  }

  return {
    nextPhase: 'focus',
    nextStatus: 'idle',
    nextAutoFocusCycles: 0,
    hitSafetyCap: false,
  };
}

/**
 * Identifica o momento atual de estudo de um assunto (R0, R1, R2... ou Concluído).
 */
export function getTopicCurrentMomentLabel(
  topic: Pick<StudyTopic, 'id' | 'is_planned'>,
  reviews: Array<Pick<TopicReview, 'topic_id' | 'review_number' | 'completed_date'>>
): string {
  if (topic.is_planned) {
    return 'R0';
  }
  const topicRevs = reviews.filter(r => r.topic_id === topic.id);
  const pending = topicRevs
    .filter(r => !r.completed_date)
    .sort((a, b) => a.review_number - b.review_number);

  if (pending.length > 0) {
    return `R${pending[0].review_number}`;
  }
  if (topicRevs.some(r => Boolean(r.completed_date))) {
    return 'Concluído (R8)';
  }
  return 'R1';
}

/**
 * Busca a última sessão cronometrada (>= 60s) de hoje para pré-preencher o campo
 * de tempo de estudo ao validar R0 ou R1..R8 (mantendo editável pelo aluno).
 * Prioriza match exato por topic_id; se não houver, faz fallback para sessão geral da mesma área hoje.
 */
export function getLastStudiedMinutesForTopic(
  studySessions: StudySession[],
  topicId?: string | null,
  area?: string | null,
  referenceDateStr?: string
): { minutes: number; session: StudySession } | null {
  if (!studySessions || studySessions.length === 0) return null;
  const today = referenceDateStr || getTodayDateString();

  const todayValid = studySessions
    .filter(s => s.session_date === today && s.duration_seconds >= 60)
    .sort((a, b) => {
      const ta = new Date(a.ended_at || a.created_at).getTime();
      const tb = new Date(b.ended_at || b.created_at).getTime();
      return tb - ta;
    });

  if (todayValid.length === 0) return null;

  let matched: StudySession | undefined;
  if (topicId) {
    matched = todayValid.find(s => s.topic_id === topicId);
  }
  if (!matched && area) {
    matched = todayValid.find(s => !s.topic_id && s.area === area);
  }
  if (!matched) return null;

  return {
    minutes: Math.max(1, Math.round(matched.duration_seconds / 60)),
    session: matched,
  };
}

export interface DraftErrorLogItem {
  localId: string;
  cause: ErrorLogCause;
  concept_summary: string;
  question_ref: string;
}

export interface QuickErrorLogState {
  drafts: DraftErrorLogItem[];
  pendingCause: ErrorLogCause;
  pendingSummary: string;
  pendingRef: string;
}

/**
 * Cria o estado inicial do bloco de pré-preenchimento do Caderno de Erros nos modais.
 */
export function createInitialQuickErrorState(): QuickErrorLogState {
  return {
    drafts: [],
    pendingCause: 'Lacuna teórica',
    pendingSummary: '',
    pendingRef: '',
  };
}

/**
 * Consolida os rascunhos adicionados e qualquer linha em digitação para salvar em error_logs.
 */
export function collectFinalErrorDrafts(
  state: QuickErrorLogState
): Array<Omit<DraftErrorLogItem, 'localId'>> {
  const result = state.drafts.map(({ cause, concept_summary, question_ref }) => ({
    cause,
    concept_summary: concept_summary.trim(),
    question_ref: question_ref.trim(),
  }));

  const pendingTrimmed = state.pendingSummary.trim();
  if (pendingTrimmed) {
    result.push({
      cause: state.pendingCause,
      concept_summary: pendingTrimmed,
      question_ref: state.pendingRef.trim(),
    });
  }

  return result.filter(item => item.concept_summary.length > 0);
}
