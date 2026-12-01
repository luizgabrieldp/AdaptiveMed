'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useData } from '@/lib/store/data-context';
import {
  FocusMode,
  ForestBoostType,
  ForestGardenState,
  MaturedGardenTree,
  NurserySlotState,
} from '@/types/database';
import { getTodayDateString } from '@/lib/spaced-repetition';
import {
  BOOST_CONFIG,
  DailyPomodoroCyclesSummary,
  DEFAULT_DAILY_CYCLE_GOAL,
  DEFAULT_LONG_BREAK_MINUTES,
  DEFAULT_MAX_CONTINUOUS_MINUTES,
  DEFAULT_SOUND_VOLUME,
  FocusSoundEvent,
  FocusSoundPreset,
  FOCUS_SOUND_PRESETS,
  FULL_TREE_SECONDS,
  STAGE_BLOCK_SECONDS,
  STOPWATCH_CHIME_OPTIONS,
  STOPWATCH_MAX_CONTINUOUS_OPTIONS,
  TreeGrowthStage,
  advanceNurserySlot,
  applyBoostToGarden,
  buildDailyPomodoroCyclesSummary,
  calculateFocusOutcome,
  computeNextBreakDurationMinutes,
  evaluatePersistedTimerRecovery,
  evaluatePomodoroAutoTransition,
  formatDurationCompact,
  formatSecondsHMS,
  getBoostWallet,
  getNurserySlotProgress,
  playFocusAlertSound,
  unlockFocusAudio,
} from '@/lib/focus-timer';

export type TimerPhase = 'focus' | 'break';
export type TimerRunStatus = 'idle' | 'running' | 'paused';

interface PersistedTimerState {
  mode: FocusMode;
  phase: TimerPhase;
  status: TimerRunStatus;
  focusMinutes: number;
  breakMinutes: number;
  startedAtMs: number | null;
  accumulatedSeconds: number;
  sessionStartIso: string | null;
  selectedArea: string;
  selectedTopicId: string | null;
  stopwatchChimeMinutes: number;
  soundEnabled: boolean;
  soundPreset: FocusSoundPreset;
  soundVolume: number;
  dailyCycleGoal: number;
  longBreakEnabled: boolean;
  longBreakMinutes: number;
  activeBreakMinutes: number | null;
  isLongBreakActive: boolean;
  autoStartBreak: boolean;
  autoStartFocus: boolean;
  autoFocusCyclesSinceInteraction: number;
  currentPhaseBonusSeconds: number;
  isFloatingExpanded: boolean;
  pauseOnClose: boolean;
  pauseOnTabSwitch: boolean;
  showTimerInTabTitle: boolean;
  maxContinuousMinutes: number;
  lastActiveAtMs: number | null;
  ownerTabId: string | null;
  unloadedAtMs: number | null;
}

interface TabReloadMarker {
  tabId: string;
  unloadedAtMs: number;
  wasRunning: boolean;
}

interface BroadcastSyncMessage {
  type: 'STATE_SYNC';
  senderTabId: string;
  state: PersistedTimerState;
}

const STORAGE_KEY = 'adaptivemed_focus_timer_state_v1';
const TAB_ID_SESSION_KEY = 'adaptivemed_focus_tab_id_v1';
const RELOAD_MARKER_SESSION_KEY = 'adaptivemed_focus_tab_reload_v1';
const BROADCAST_CHANNEL_NAME = 'adaptivemed_focus_timer_sync';

const HEARTBEAT_INTERVAL_MS = 5_000;
const OS_SUSPEND_THRESHOLD_MS = 180_000; // 3 min (preciso com Web Worker em background)
const FALLBACK_SUSPEND_THRESHOLD_MS = 30 * 60 * 1000; // 30 min caso Web Worker não esteja disponível
const OWNER_TAKEOVER_STALE_MS = 75_000;

function formatTimeHHMM(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function getOrCreateTabId(): string {
  const fallback = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  if (typeof window === 'undefined') return fallback;
  try {
    const existing = window.sessionStorage.getItem(TAB_ID_SESSION_KEY);
    if (existing) return existing;
    window.sessionStorage.setItem(TAB_ID_SESSION_KEY, fallback);
    return fallback;
  } catch {
    return fallback;
  }
}

function sanitizeChimeMinutes(raw: unknown): number {
  const parsed = Number(raw);
  return STOPWATCH_CHIME_OPTIONS.includes(
    parsed as (typeof STOPWATCH_CHIME_OPTIONS)[number]
  )
    ? parsed
    : 25;
}

function sanitizeMaxContinuousMinutes(raw: unknown): number {
  const parsed = Number(raw);
  return STOPWATCH_MAX_CONTINUOUS_OPTIONS.includes(
    parsed as (typeof STOPWATCH_MAX_CONTINUOUS_OPTIONS)[number]
  )
    ? parsed
    : DEFAULT_MAX_CONTINUOUS_MINUTES;
}

function sanitizeSoundPreset(raw: unknown): FocusSoundPreset {
  return FOCUS_SOUND_PRESETS.some(p => p.id === raw)
    ? (raw as FocusSoundPreset)
    : 'bell';
}

function sanitizeSoundVolume(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_SOUND_VOLUME;
  return Math.max(0.1, Math.min(1.0, Math.round(num * 100) / 100));
}

function sanitizeDailyCycleGoal(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_DAILY_CYCLE_GOAL;
  return Math.max(1, Math.min(12, Math.round(num)));
}

function sanitizePersistedState(
  parsed: Partial<PersistedTimerState>,
  fallbackArea: string,
  base: PersistedTimerState
): PersistedTimerState {
  const validMode: FocusMode =
    parsed.mode === 'stopwatch' || parsed.mode === 'pomodoro' ? parsed.mode : base.mode;
  const validPhase: TimerPhase =
    parsed.phase === 'break' || parsed.phase === 'focus' ? parsed.phase : base.phase;
  const validStatus: TimerRunStatus =
    parsed.status === 'running' || parsed.status === 'paused' || parsed.status === 'idle'
      ? parsed.status
      : base.status;

  const startedAtMs =
    typeof parsed.startedAtMs === 'number' && Number.isFinite(parsed.startedAtMs)
      ? parsed.startedAtMs
      : null;
  const accumulatedSeconds = Math.max(0, Math.floor(Number(parsed.accumulatedSeconds) || 0));
  const lastActiveAtMs =
    typeof parsed.lastActiveAtMs === 'number' && Number.isFinite(parsed.lastActiveAtMs)
      ? parsed.lastActiveAtMs
      : null;
  const unloadedAtMs =
    typeof parsed.unloadedAtMs === 'number' && Number.isFinite(parsed.unloadedAtMs)
      ? parsed.unloadedAtMs
      : null;
  const rawActiveBreak = Number(parsed.activeBreakMinutes);
  const activeBreakMinutes =
    validPhase === 'break' &&
    parsed.activeBreakMinutes !== null &&
    Number.isFinite(rawActiveBreak) &&
    rawActiveBreak >= 1
      ? Math.max(1, Math.min(60, Math.round(rawActiveBreak)))
      : null;
  const rawBonusSec = Number(parsed.currentPhaseBonusSeconds);
  const currentPhaseBonusSeconds =
    validStatus !== 'idle' && Number.isFinite(rawBonusSec)
      ? Math.max(0, Math.min(7200, Math.floor(rawBonusSec)))
      : 0;

  return {
    ...base,
    mode: validMode,
    phase: validPhase,
    status: validStatus,
    focusMinutes: Math.max(5, Math.min(180, Math.round(Number(parsed.focusMinutes) || 25))),
    breakMinutes: Math.max(1, Math.min(60, Math.round(Number(parsed.breakMinutes) || 5))),
    startedAtMs: validStatus === 'running' ? startedAtMs : null,
    accumulatedSeconds: validStatus === 'idle' ? 0 : accumulatedSeconds,
    sessionStartIso: typeof parsed.sessionStartIso === 'string' ? parsed.sessionStartIso : null,
    selectedArea: typeof parsed.selectedArea === 'string' && parsed.selectedArea ? parsed.selectedArea : fallbackArea,
    selectedTopicId: typeof parsed.selectedTopicId === 'string' ? parsed.selectedTopicId : null,
    stopwatchChimeMinutes: sanitizeChimeMinutes(parsed.stopwatchChimeMinutes),
    soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : base.soundEnabled,
    soundPreset: sanitizeSoundPreset(parsed.soundPreset),
    soundVolume: sanitizeSoundVolume(parsed.soundVolume),
    dailyCycleGoal: sanitizeDailyCycleGoal(parsed.dailyCycleGoal),
    longBreakEnabled:
      typeof parsed.longBreakEnabled === 'boolean' ? parsed.longBreakEnabled : true,
    longBreakMinutes: Math.max(
      5,
      Math.min(60, Math.round(Number(parsed.longBreakMinutes) || DEFAULT_LONG_BREAK_MINUTES))
    ),
    activeBreakMinutes,
    isLongBreakActive:
      validPhase === 'break' && typeof parsed.isLongBreakActive === 'boolean'
        ? parsed.isLongBreakActive
        : false,
    autoStartBreak:
      typeof parsed.autoStartBreak === 'boolean' ? parsed.autoStartBreak : false,
    autoStartFocus:
      typeof parsed.autoStartFocus === 'boolean' ? parsed.autoStartFocus : false,
    autoFocusCyclesSinceInteraction: Math.max(
      0,
      Math.min(24, Math.floor(Number(parsed.autoFocusCyclesSinceInteraction) || 0))
    ),
    currentPhaseBonusSeconds,
    isFloatingExpanded:
      typeof parsed.isFloatingExpanded === 'boolean'
        ? parsed.isFloatingExpanded
        : base.isFloatingExpanded,
    pauseOnClose:
      typeof parsed.pauseOnClose === 'boolean' ? parsed.pauseOnClose : true,
    pauseOnTabSwitch:
      typeof parsed.pauseOnTabSwitch === 'boolean' ? parsed.pauseOnTabSwitch : false,
    showTimerInTabTitle:
      typeof parsed.showTimerInTabTitle === 'boolean' ? parsed.showTimerInTabTitle : true,
    maxContinuousMinutes: sanitizeMaxContinuousMinutes(parsed.maxContinuousMinutes),
    lastActiveAtMs,
    ownerTabId: typeof parsed.ownerTabId === 'string' ? parsed.ownerTabId : null,
    unloadedAtMs,
  };
}

function isHeartbeatOnlyDiff(a: PersistedTimerState, b: PersistedTimerState): boolean {
  return (
    a.mode === b.mode &&
    a.phase === b.phase &&
    a.status === b.status &&
    a.focusMinutes === b.focusMinutes &&
    a.breakMinutes === b.breakMinutes &&
    a.startedAtMs === b.startedAtMs &&
    a.accumulatedSeconds === b.accumulatedSeconds &&
    a.sessionStartIso === b.sessionStartIso &&
    a.selectedArea === b.selectedArea &&
    a.selectedTopicId === b.selectedTopicId &&
    a.stopwatchChimeMinutes === b.stopwatchChimeMinutes &&
    a.soundEnabled === b.soundEnabled &&
    a.soundPreset === b.soundPreset &&
    a.soundVolume === b.soundVolume &&
    a.dailyCycleGoal === b.dailyCycleGoal &&
    a.longBreakEnabled === b.longBreakEnabled &&
    a.longBreakMinutes === b.longBreakMinutes &&
    a.activeBreakMinutes === b.activeBreakMinutes &&
    a.isLongBreakActive === b.isLongBreakActive &&
    a.autoStartBreak === b.autoStartBreak &&
    a.autoStartFocus === b.autoStartFocus &&
    a.autoFocusCyclesSinceInteraction === b.autoFocusCyclesSinceInteraction &&
    a.currentPhaseBonusSeconds === b.currentPhaseBonusSeconds &&
    a.pauseOnClose === b.pauseOnClose &&
    a.pauseOnTabSwitch === b.pauseOnTabSwitch &&
    a.showTimerInTabTitle === b.showTimerInTabTitle &&
    a.maxContinuousMinutes === b.maxContinuousMinutes &&
    a.ownerTabId === b.ownerTabId &&
    a.unloadedAtMs === b.unloadedAtMs
  );
}

interface FocusTimerContextType {
  mode: FocusMode;
  phase: TimerPhase;
  status: TimerRunStatus;
  focusMinutes: number;
  breakMinutes: number;
  effectiveBreakMinutes: number;
  elapsedSeconds: number;
  remainingSeconds: number;
  displaySeconds: number;
  progressRatio: number;
  treeStage: TreeGrowthStage;
  slotProgressRatio: number;
  slotStageNumber: 1 | 2 | 3 | 4;
  slotLiveSeconds: number;
  pendingTreesPreview: number;
  selectedArea: string;
  selectedTopicId: string | null;
  stopwatchChimeMinutes: number;
  pauseOnClose: boolean;
  pauseOnTabSwitch: boolean;
  showTimerInTabTitle: boolean;
  maxContinuousMinutes: number;
  forestGarden: ForestGardenState;
  activeSlotIndex: 0 | 1 | 2;
  activeSlot: NurserySlotState;
  boostWallet: ReturnType<typeof getBoostWallet>;
  soundEnabled: boolean;
  soundPreset: FocusSoundPreset;
  soundVolume: number;
  dailyCycleGoal: number;
  longBreakEnabled: boolean;
  longBreakMinutes: number;
  isLongBreakActive: boolean;
  autoStartBreak: boolean;
  autoStartFocus: boolean;
  dailyCyclesSummary: DailyPomodoroCyclesSummary;
  notificationPermission: NotificationPermission | 'unsupported';
  isFloatingExpanded: boolean;
  lastNotice: { type: 'success' | 'info' | 'withered'; message: string } | null;
  clearNotice: () => void;
  setMode: (mode: FocusMode) => void;
  setPomodoroDurations: (focusMins: number, breakMins: number) => void;
  setStopwatchChimeMinutes: (minutes: number) => void;
  setPauseOnClose: (enabled: boolean) => void;
  setPauseOnTabSwitch: (enabled: boolean) => void;
  setShowTimerInTabTitle: (enabled: boolean) => void;
  setMaxContinuousMinutes: (minutes: number) => void;
  setSelectedArea: (area: string) => void;
  setSlotArea: (slotIndex: 0 | 1 | 2, area: string) => void;
  setSelectedTopicId: (topicId: string | null) => void;
  selectNurserySlot: (slotIndex: 0 | 1 | 2) => void;
  applyBoost: (boostType: ForestBoostType, targetSlotIndex?: 0 | 1 | 2) => Promise<void>;
  toggleSound: () => void;
  setSoundPreset: (preset: FocusSoundPreset) => void;
  setSoundVolume: (volume: number) => void;
  testSound: () => void;
  setDailyCycleGoal: (goal: number) => void;
  setLongBreakConfig: (enabled: boolean, minutes?: number) => void;
  setAutoStartBreak: (enabled: boolean) => void;
  setAutoStartFocus: (enabled: boolean) => void;
  extendCurrentPhase: (addMinutes?: number) => void;
  completePomodoroEarly: () => Promise<void>;
  requestBrowserNotificationPermission: () => Promise<void>;
  setFloatingExpanded: (expanded: boolean) => void;
  focusOnTopic: (area: string, topicId?: string | null, autoStart?: boolean) => void;
  start: () => void;
  pause: () => void;
  finishAndSave: () => Promise<void>;
  abandonSession: () => Promise<void>;
  skipBreak: () => void;
}

const FocusTimerContext = createContext<FocusTimerContextType | undefined>(undefined);

export const FocusTimerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    areas,
    topics,
    stats,
    studySessions,
    forestGarden,
    updateForestGarden,
    addStudySession,
    isLoading,
  } = useData();
  const defaultArea = areas[0]?.name || 'Clínica Médica';
  const defaultAreaRef = useRef(defaultArea);
  defaultAreaRef.current = defaultArea;

  const forestGardenRef = useRef(forestGarden);
  forestGardenRef.current = forestGarden;
  const topicsRef = useRef(topics);
  topicsRef.current = topics;
  const studySessionsRef = useRef(studySessions);
  studySessionsRef.current = studySessions;

  const activeSlotIndex = forestGarden.activeSlotIndex;
  const activeSlot = forestGarden.slots[activeSlotIndex];

  const [state, setState] = useState<PersistedTimerState>(() => ({
    mode: 'pomodoro',
    phase: 'focus',
    status: 'idle',
    focusMinutes: 25,
    breakMinutes: 5,
    startedAtMs: null,
    accumulatedSeconds: 0,
    sessionStartIso: null,
    selectedArea: defaultArea,
    selectedTopicId: null,
    stopwatchChimeMinutes: 25,
    soundEnabled: true,
    soundPreset: 'bell',
    soundVolume: DEFAULT_SOUND_VOLUME,
    dailyCycleGoal: DEFAULT_DAILY_CYCLE_GOAL,
    longBreakEnabled: true,
    longBreakMinutes: DEFAULT_LONG_BREAK_MINUTES,
    activeBreakMinutes: null,
    isLongBreakActive: false,
    autoStartBreak: false,
    autoStartFocus: false,
    autoFocusCyclesSinceInteraction: 0,
    currentPhaseBonusSeconds: 0,
    isFloatingExpanded: false,
    pauseOnClose: true,
    pauseOnTabSwitch: false,
    showTimerInTabTitle: true,
    maxContinuousMinutes: DEFAULT_MAX_CONTINUOUS_MINUTES,
    lastActiveAtMs: null,
    ownerTabId: null,
    unloadedAtMs: null,
  }));

  const [isHydrated, setIsHydrated] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [todayStr, setTodayStr] = useState<string>(() => getTodayDateString());
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >('default');
  const [tabAlertState, setTabAlertState] = useState<{ label: string; untilMs: number } | null>(
    null
  );
  const [lastNotice, setLastNotice] = useState<{
    type: 'success' | 'info' | 'withered';
    message: string;
  } | null>(null);

  const hasHydratedRef = useRef(false);
  const stateRef = useRef<PersistedTimerState>(state);
  stateRef.current = state;

  const tabIdRef = useRef<string>('');
  const channelRef = useRef<BroadcastChannel | null>(null);
  const isApplyingRemoteSyncRef = useRef(false);
  const didPersistUnloadPauseRef = useRef(false);
  const pendingUnloadPauseStateRef = useRef<PersistedTimerState | null>(null);
  const isMutatingSessionRef = useRef(false);
  const usingWorkerRef = useRef(false);
  const baseTitleRef = useRef<string>('AdaptiveMed | Plataforma Adaptativa de Revisões');
  const lastAppliedTitleRef = useRef<string | null>(null);

  const completionLockRef = useRef(false);
  const lastStopwatchChimeMilestoneRef = useRef(0);
  const lastContinuousLimitMilestoneRef = useRef(0);
  const lastTickMsRef = useRef<number>(Date.now());
  const lastHeartbeatMsRef = useRef<number>(Date.now());

  const triggerAlertAudio = useCallback(
    (event: FocusSoundEvent, force = false) => {
      const curr = stateRef.current;
      if (!force && !curr.soundEnabled) return;
      playFocusAlertSound(curr.soundPreset, event, curr.soundVolume);
    },
    []
  );

  const flashTabTitle = useCallback((label: string) => {
    if (!stateRef.current.showTimerInTabTitle) return;
    setTabAlertState({ label, untilMs: Date.now() + 12_000 });
  }, []);

  const sendBrowserNotification = useCallback((title: string, body: string) => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;
    try {
      new Notification(title, {
        body,
        icon: '/favicon.ico',
        tag: 'adaptivemed-focus-timer',
      });
    } catch {
      // Ignora erro caso o ambiente bloqueie Notification()
    }
  }, []);

  const requestBrowserNotificationPermission = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotificationPermission('unsupported');
      return;
    }
    try {
      const res = await Notification.requestPermission();
      setNotificationPermission(res);
      if (res === 'granted') {
        new Notification('AdaptiveMed: Alertas de Foco Ativados', {
          body: 'Você receberá avisos aqui quando um bloco de Pomodoro ou descanso terminar.',
          icon: '/favicon.ico',
          tag: 'adaptivemed-focus-timer',
        });
      }
    } catch {
      // Ignora erro caso navegador bloqueie requestPermission
    }
  }, []);

  const broadcastState = useCallback((nextState: PersistedTimerState) => {
    try {
      if (channelRef.current && tabIdRef.current) {
        const msg: BroadcastSyncMessage = {
          type: 'STATE_SYNC',
          senderTabId: tabIdRef.current,
          state: nextState,
        };
        channelRef.current.postMessage(msg);
      }
    } catch {
      // Ignora caso o canal tenha sido fechado ou indisponível
    }
  }, []);

  const persistStateNow = useCallback(
    (nextState: PersistedTimerState, shouldBroadcast = true) => {
      if (typeof window === 'undefined') return;
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
      } catch {
        // Ignora erro de quota/privacidade
      }
      if (shouldBroadcast) {
        broadcastState(nextState);
      }
    },
    [broadcastState]
  );

  // Hidratação única do localStorage + detecção de F5 rápido vs fechamento/crash (StrictMode-safe)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (hasHydratedRef.current) {
      setIsHydrated(true);
      return;
    }
    hasHydratedRef.current = true;

    const currentTabId = getOrCreateTabId();
    tabIdRef.current = currentTabId;

    const now = Date.now();
    let reloadMarker: TabReloadMarker | null = null;
    try {
      const rawMarker = window.sessionStorage.getItem(RELOAD_MARKER_SESSION_KEY);
      if (rawMarker) {
        window.sessionStorage.removeItem(RELOAD_MARKER_SESSION_KEY);
        const parsedMarker = JSON.parse(rawMarker) as Partial<TabReloadMarker>;
        if (
          typeof parsedMarker.tabId === 'string' &&
          typeof parsedMarker.unloadedAtMs === 'number' &&
          Number.isFinite(parsedMarker.unloadedAtMs) &&
          typeof parsedMarker.wasRunning === 'boolean'
        ) {
          reloadMarker = {
            tabId: parsedMarker.tabId,
            unloadedAtMs: parsedMarker.unloadedAtMs,
            wasRunning: parsedMarker.wasRunning,
          };
        }
      }
    } catch {
      // Ignora erro ao acessar sessionStorage
    }

    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedTimerState>;
        const base = sanitizePersistedState(parsed, defaultAreaRef.current, stateRef.current);

        let hydrated: PersistedTimerState = base;
        let notice: { type: 'success' | 'info' | 'withered'; message: string } | null = null;

        // Caso A: F5 / reload nesta mesma aba após Camada 1 ter gravado pause em beforeunload/pagehide
        if (
          reloadMarker &&
          reloadMarker.wasRunning &&
          reloadMarker.tabId === currentTabId &&
          base.status === 'paused' &&
          base.unloadedAtMs !== null
        ) {
          const recovery = evaluatePersistedTimerRecovery({
            status: 'running',
            mode: base.mode,
            startedAtMs: null,
            accumulatedSeconds: base.accumulatedSeconds,
            lastActiveAtMs: base.lastActiveAtMs,
            ownerTabId: reloadMarker.tabId,
            currentTabId,
            nowMs: now,
            pauseOnClose: base.pauseOnClose,
            unloadedAtMs: reloadMarker.unloadedAtMs,
          });

          if (!recovery.shouldAutoPause) {
            hydrated = {
              ...base,
              status: 'running',
              startedAtMs: now,
              accumulatedSeconds: base.accumulatedSeconds,
              lastActiveAtMs: now,
              ownerTabId: currentTabId,
              unloadedAtMs: null,
            };
          } else {
            const pauseTs = recovery.pausedAtMs ?? base.unloadedAtMs ?? now;
            hydrated = {
              ...base,
              status: 'paused',
              startedAtMs: null,
              accumulatedSeconds: recovery.recoveredAccumulatedSeconds,
              lastActiveAtMs: pauseTs,
              unloadedAtMs: null,
            };
            notice = {
              type: 'info',
              message: `Sessão pausada automaticamente às ${formatTimeHHMM(
                pauseTs
              )} ao fechar/recarregar a página para não computar horas extras. Clique em Retomar ou Salvar.`,
            };
          }
        } else if (base.status === 'paused' && base.unloadedAtMs !== null) {
          // Caso B: aba foi fechada pela Camada 1 e reaberta em outra aba/momento
          const pauseTs = base.unloadedAtMs;
          hydrated = {
            ...base,
            status: 'paused',
            startedAtMs: null,
            unloadedAtMs: null,
          };
          notice = {
            type: 'info',
            message: `Sessão pausada automaticamente às ${formatTimeHHMM(
              pauseTs
            )} ao fechar a página para não computar horas com o navegador fechado. Clique em Retomar ou Salvar.`,
          };
        } else if (base.status === 'running') {
          // Caso C: estava salvo como running (crash sem pagehide, legado ou outra aba aberta)
          const recovery = evaluatePersistedTimerRecovery({
            status: base.status,
            mode: base.mode,
            startedAtMs: base.startedAtMs,
            accumulatedSeconds: base.accumulatedSeconds,
            lastActiveAtMs: base.lastActiveAtMs,
            ownerTabId: base.ownerTabId,
            currentTabId,
            nowMs: now,
            pauseOnClose: base.pauseOnClose,
            unloadedAtMs: base.unloadedAtMs,
          });

          if (recovery.shouldAutoPause) {
            const pauseTs = recovery.pausedAtMs ?? base.lastActiveAtMs ?? now;
            hydrated = {
              ...base,
              status: 'paused',
              startedAtMs: null,
              accumulatedSeconds: recovery.recoveredAccumulatedSeconds,
              lastActiveAtMs: pauseTs,
              unloadedAtMs: null,
            };
            notice = {
              type: 'info',
              message:
                recovery.reason === 'page_closed'
                  ? `Sessão pausada automaticamente às ${formatTimeHHMM(
                      pauseTs
                    )} ao fechar a página para não computar horas extras. Clique em Retomar ou Salvar.`
                  : `Sessão pausada automaticamente às ${formatTimeHHMM(
                      pauseTs
                    )} (fechamento/hibernação detectada) para não contar horas com a página fechada. Clique em Retomar ou Salvar.`,
            };
          } else {
            hydrated = {
              ...base,
              unloadedAtMs: null,
              ownerTabId: base.ownerTabId || currentTabId,
            };
          }
        }

        const initialElapsed =
          hydrated.status === 'running' && hydrated.startedAtMs
            ? hydrated.accumulatedSeconds +
              Math.max(0, Math.floor((now - hydrated.startedAtMs) / 1000))
            : hydrated.accumulatedSeconds;

        lastStopwatchChimeMilestoneRef.current =
          hydrated.stopwatchChimeMinutes > 0
            ? Math.floor(initialElapsed / (hydrated.stopwatchChimeMinutes * 60))
            : 0;
        lastContinuousLimitMilestoneRef.current =
          hydrated.maxContinuousMinutes > 0
            ? Math.floor(initialElapsed / (hydrated.maxContinuousMinutes * 60))
            : 0;

        lastTickMsRef.current = now;
        lastHeartbeatMsRef.current = hydrated.lastActiveAtMs ?? now;
        stateRef.current = hydrated;
        setNowMs(now);
        setState(hydrated);
        if (notice) {
          setLastNotice(notice);
        }
      }
    } catch {
      // Ignora JSON corrompido no localStorage
    }

    setIsHydrated(true);
  }, []);

  // Persiste no localStorage somente após a hidratação commitar (evita sobrescrever com idle no StrictMode)
  useEffect(() => {
    if (!isHydrated || typeof window === 'undefined') return;

    if (isApplyingRemoteSyncRef.current) {
      isApplyingRemoteSyncRef.current = false;
      return;
    }

    const toPersist: PersistedTimerState =
      state.status === 'running'
        ? {
            ...state,
            lastActiveAtMs:
              Math.max(state.lastActiveAtMs ?? 0, lastHeartbeatMsRef.current) || Date.now(),
          }
        : state;

    stateRef.current = toPersist;
    persistStateNow(toPersist, true);
  }, [state, isHydrated, persistStateNow]);

  // Garante que a área selecionada exista caso o usuário personalize áreas
  useEffect(() => {
    if (areas.length > 0 && !areas.some(a => a.name === state.selectedArea)) {
      setState(prev => ({ ...prev, selectedArea: areas[0].name }));
    }
  }, [areas, state.selectedArea]);

  // Destrava completionLockRef deterministicamente a cada nova fase ou saída de running
  useEffect(() => {
    completionLockRef.current = false;
  }, [state.status, state.phase, state.startedAtMs]);

  // Verifica permissão inicial de notificações + virada de data local à meia-noite
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!('Notification' in window)) {
      setNotificationPermission('unsupported');
    } else {
      setNotificationPermission(Notification.permission);
    }

    const syncDay = () => {
      const currDay = getTodayDateString();
      setTodayStr(prev => (prev === currDay ? prev : currDay));
    };
    syncDay();
    const dayInterval = window.setInterval(syncDay, 30_000);
    document.addEventListener('visibilitychange', syncDay);
    return () => {
      window.clearInterval(dayInterval);
      document.removeEventListener('visibilitychange', syncDay);
    };
  }, []);

  // Desbloqueia canais de áudio no primeiro gesto do usuário se a sessão hidratou rodando
  useEffect(() => {
    if (!isHydrated || state.status !== 'running' || typeof window === 'undefined') return;
    const handleUnlock = () => unlockFocusAudio();
    window.addEventListener('pointerdown', handleUnlock, { once: true, passive: true });
    window.addEventListener('keydown', handleUnlock, { once: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleUnlock);
      window.removeEventListener('keydown', handleUnlock);
    };
  }, [isHydrated, state.status]);

  // Helper de auto-pausa por suspensão/hibernação do SO
  const autoPauseFromSuspension = useCallback(
    (fallbackPauseMs: number, now: number) => {
      const curr = stateRef.current;
      if (curr.status !== 'running' || !curr.pauseOnClose || !curr.startedAtMs) return;

      // Usa o timestamp mais recente de atividade conhecida (nunca perde minutos estudados
      // caso state.lastActiveAtMs não tenha disparado re-render durante os heartbeats de 5s)
      const latestKnownActiveMs = Math.max(
        curr.startedAtMs,
        curr.lastActiveAtMs ?? 0,
        lastHeartbeatMsRef.current,
        fallbackPauseMs
      );
      const freezeAt = Math.min(now, latestKnownActiveMs);
      const deltaSec = Math.max(0, Math.floor((freezeAt - curr.startedAtMs) / 1000));
      const pausedState: PersistedTimerState = {
        ...curr,
        status: 'paused',
        startedAtMs: null,
        accumulatedSeconds: curr.accumulatedSeconds + deltaSec,
        lastActiveAtMs: freezeAt,
        unloadedAtMs: null,
      };

      pendingUnloadPauseStateRef.current = null;
      didPersistUnloadPauseRef.current = false;
      lastTickMsRef.current = now;
      lastHeartbeatMsRef.current = freezeAt;
      stateRef.current = pausedState;
      persistStateNow(pausedState, true);
      setNowMs(now);
      setState(pausedState);
      setLastNotice({
        type: 'info',
        message: `Sessão pausada automaticamente às ${formatTimeHHMM(
          freezeAt
        )} (suspensão/hibernação do computador detectada). Clique em Retomar ou Salvar.`,
      });
    },
    [persistStateNow]
  );

  // Camada 1 (pagehide + beforeunload + freeze) e Camada 3 (visibilitychange)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let cancelBeforeUnloadRestoreTimer: number | null = null;

    const clearBeforeUnloadRestoreTimer = () => {
      if (cancelBeforeUnloadRestoreTimer !== null) {
        window.clearTimeout(cancelBeforeUnloadRestoreTimer);
        cancelBeforeUnloadRestoreTimer = null;
      }
    };

    const handleUnloadOrFreeze = (event: Event) => {
      if (event.type === 'pagehide' || event.type === 'freeze') {
        clearBeforeUnloadRestoreTimer();
      }
      const curr = stateRef.current;
      if (curr.status !== 'running' || !curr.pauseOnClose || !curr.startedAtMs) return;
      if (didPersistUnloadPauseRef.current) {
        // Se beforeunload já persistiu, garante que pagehide/freeze também atualize o estado React
        if ((event.type === 'pagehide' || event.type === 'freeze') && pendingUnloadPauseStateRef.current) {
          setState(pendingUnloadPauseStateRef.current);
        }
        return;
      }
      // Somente a aba dona pausa ao fechar; fechar uma aba secundária mantém o timer da aba principal rodando
      if (curr.ownerTabId && tabIdRef.current && curr.ownerTabId !== tabIdRef.current) {
        return;
      }

      const now = Date.now();
      const deltaSec = Math.max(0, Math.floor((now - curr.startedAtMs) / 1000));
      const pausedState: PersistedTimerState = {
        ...curr,
        status: 'paused',
        startedAtMs: null,
        accumulatedSeconds: curr.accumulatedSeconds + deltaSec,
        lastActiveAtMs: now,
        unloadedAtMs: now,
        ownerTabId: tabIdRef.current || curr.ownerTabId,
      };

      didPersistUnloadPauseRef.current = true;
      pendingUnloadPauseStateRef.current = pausedState;
      lastHeartbeatMsRef.current = now;
      persistStateNow(pausedState, true);

      try {
        const marker: TabReloadMarker = {
          tabId: tabIdRef.current || getOrCreateTabId(),
          unloadedAtMs: now,
          wasRunning: true,
        };
        window.sessionStorage.setItem(RELOAD_MARKER_SESSION_KEY, JSON.stringify(marker));
      } catch {
        // Ignora erro de sessionStorage
      }

      if (event.type === 'freeze' || event.type === 'pagehide') {
        stateRef.current = pausedState;
        setState(pausedState);
      } else if (event.type === 'beforeunload') {
        // Se o beforeunload não resultou em fechamento real (ex: download ou navegação cancelada), restaura
        const previousRunning = curr;
        clearBeforeUnloadRestoreTimer();
        cancelBeforeUnloadRestoreTimer = window.setTimeout(() => {
          cancelBeforeUnloadRestoreTimer = null;
          if (
            didPersistUnloadPauseRef.current &&
            pendingUnloadPauseStateRef.current !== null &&
            document.visibilityState === 'visible' &&
            stateRef.current.status === 'running'
          ) {
            didPersistUnloadPauseRef.current = false;
            pendingUnloadPauseStateRef.current = null;
            try {
              window.sessionStorage.removeItem(RELOAD_MARKER_SESSION_KEY);
            } catch {
              // Ignora
            }
            const restoredNow = Date.now();
            lastHeartbeatMsRef.current = restoredNow;
            const restored: PersistedTimerState = {
              ...previousRunning,
              lastActiveAtMs: restoredNow,
              unloadedAtMs: null,
            };
            persistStateNow(restored, true);
          }
        }, 1500);
      }
    };

    const handlePageShowOrResume = (event: Event) => {
      const wasFrozenOrBfcache =
        event.type === 'resume' ||
        (event instanceof PageTransitionEvent && event.persisted);
      if (!wasFrozenOrBfcache) return;

      const hadPersistedPause = didPersistUnloadPauseRef.current;
      const savedPauseState = pendingUnloadPauseStateRef.current;
      didPersistUnloadPauseRef.current = false;
      pendingUnloadPauseStateRef.current = null;

      if (hadPersistedPause) {
        const basePaused = savedPauseState ?? stateRef.current;
        const pauseTs = basePaused.unloadedAtMs ?? basePaused.lastActiveAtMs ?? Date.now();
        const cleanedState: PersistedTimerState = {
          ...basePaused,
          status: 'paused',
          startedAtMs: null,
          unloadedAtMs: null,
        };
        const now = Date.now();
        lastTickMsRef.current = now;
        lastHeartbeatMsRef.current = pauseTs;
        stateRef.current = cleanedState;
        persistStateNow(cleanedState, true);
        setState(cleanedState);
        setNowMs(now);
        setLastNotice({
          type: 'info',
          message: `Sessão pausada automaticamente às ${formatTimeHHMM(
            pauseTs
          )} ao suspender/sair da página. Clique em Retomar ou Salvar.`,
        });
      }
    };

    const handleVisibilityChange = () => {
      const curr = stateRef.current;
      const now = Date.now();

      if (document.visibilityState === 'hidden') {
        if (curr.status === 'running' && curr.startedAtMs) {
          if (curr.pauseOnTabSwitch) {
            const deltaSec = Math.max(0, Math.floor((now - curr.startedAtMs) / 1000));
            const pausedState: PersistedTimerState = {
              ...curr,
              status: 'paused',
              startedAtMs: null,
              accumulatedSeconds: curr.accumulatedSeconds + deltaSec,
              lastActiveAtMs: now,
              unloadedAtMs: null,
            };
            pendingUnloadPauseStateRef.current = null;
            didPersistUnloadPauseRef.current = false;
            stateRef.current = pausedState;
            lastTickMsRef.current = now;
            lastHeartbeatMsRef.current = now;
            persistStateNow(pausedState, true);
            setState(pausedState);
            setLastNotice({
              type: 'info',
              message: `Sessão pausada automaticamente às ${formatTimeHHMM(
                now
              )} ao sair da aba ("Pausar ao sair da aba" está ativo).`,
            });
          } else if (!curr.ownerTabId || curr.ownerTabId === tabIdRef.current) {
            // Atualiza heartbeat imediatamente antes de ir para segundo plano
            lastHeartbeatMsRef.current = now;
            const heartbeatState: PersistedTimerState = {
              ...curr,
              lastActiveAtMs: now,
              ownerTabId: tabIdRef.current || curr.ownerTabId,
            };
            persistStateNow(heartbeatState, false);
          }
        }
      } else if (document.visibilityState === 'visible') {
        if (curr.status === 'running' && curr.pauseOnClose) {
          const referenceMs = Math.max(
            lastTickMsRef.current,
            curr.lastActiveAtMs ?? 0,
            lastHeartbeatMsRef.current
          );
          const threshold = usingWorkerRef.current
            ? OS_SUSPEND_THRESHOLD_MS
            : FALLBACK_SUSPEND_THRESHOLD_MS;
          if (referenceMs > 0 && now - referenceMs > threshold) {
            autoPauseFromSuspension(referenceMs, now);
            return;
          }
        }
        lastTickMsRef.current = now;
        setNowMs(now);
      }
    };

    window.addEventListener('pagehide', handleUnloadOrFreeze);
    window.addEventListener('beforeunload', handleUnloadOrFreeze);
    document.addEventListener('freeze', handleUnloadOrFreeze);
    window.addEventListener('pageshow', handlePageShowOrResume);
    document.addEventListener('resume', handlePageShowOrResume);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearBeforeUnloadRestoreTimer();
      window.removeEventListener('pagehide', handleUnloadOrFreeze);
      window.removeEventListener('beforeunload', handleUnloadOrFreeze);
      document.removeEventListener('freeze', handleUnloadOrFreeze);
      window.removeEventListener('pageshow', handlePageShowOrResume);
      document.removeEventListener('resume', handlePageShowOrResume);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [autoPauseFromSuspension, persistStateNow]);

  // Camada 4: Sincronização Multi-Aba (BroadcastChannel + window storage event)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const applyRemoteState = (rawState: Partial<PersistedTimerState>) => {
      const prevState = stateRef.current;
      const sanitized = sanitizePersistedState(
        rawState,
        defaultAreaRef.current,
        prevState
      );
      // Preserva o estado expandido/recolhido do flutuante de forma independente por aba
      const merged: PersistedTimerState = {
        ...sanitized,
        isFloatingExpanded: prevState.isFloatingExpanded,
      };

      const now = Date.now();
      if (isHeartbeatOnlyDiff(prevState, merged)) {
        // Apenas atualização de heartbeat: atualiza ref monotônica sem disparar re-render
        if (merged.lastActiveAtMs) {
          lastHeartbeatMsRef.current = Math.max(
            lastHeartbeatMsRef.current,
            merged.lastActiveAtMs
          );
        }
        return;
      }

      const remoteElapsed =
        merged.status === 'running' && merged.startedAtMs
          ? merged.accumulatedSeconds +
            Math.max(0, Math.floor((now - merged.startedAtMs) / 1000))
          : merged.accumulatedSeconds;

      lastStopwatchChimeMilestoneRef.current =
        merged.stopwatchChimeMinutes > 0
          ? Math.floor(remoteElapsed / (merged.stopwatchChimeMinutes * 60))
          : 0;
      lastContinuousLimitMilestoneRef.current =
        merged.maxContinuousMinutes > 0
          ? Math.floor(remoteElapsed / (merged.maxContinuousMinutes * 60))
          : 0;

      if (merged.status !== 'running') {
        completionLockRef.current = false;
      }
      didPersistUnloadPauseRef.current = false;
      pendingUnloadPauseStateRef.current = null;
      lastTickMsRef.current = now;
      lastHeartbeatMsRef.current = merged.lastActiveAtMs ?? now;
      stateRef.current = merged;
      isApplyingRemoteSyncRef.current = true;
      setNowMs(now);
      setState(merged);

      if (
        prevState.status === 'running' &&
        merged.status === 'paused' &&
        merged.unloadedAtMs !== null
      ) {
        setLastNotice({
          type: 'info',
          message: `A aba principal foi fechada às ${formatTimeHHMM(
            merged.unloadedAtMs
          )} e o timer foi pausado automaticamente. Clique em Retomar se quiser continuar nesta aba.`,
        });
      } else if (prevState.status !== 'running' && merged.status === 'running') {
        setLastNotice(null);
      }
    };

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
        channelRef.current = bc;
        bc.onmessage = (event: MessageEvent<BroadcastSyncMessage>) => {
          const data = event.data;
          if (!data || data.type !== 'STATE_SYNC') return;
          if (data.senderTabId === tabIdRef.current) return;
          if (data.state && typeof data.state === 'object') {
            applyRemoteState(data.state);
          }
        };
      }
    } catch {
      bc = null;
      channelRef.current = null;
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue) as Partial<PersistedTimerState>;
        applyRemoteState(parsed);
      } catch {
        // Ignora payload malformado
      }
    };

    window.addEventListener('storage', handleStorage);

    return () => {
      window.removeEventListener('storage', handleStorage);
      if (bc) {
        try {
          bc.close();
        } catch {
          // Ignora
        }
      }
      if (channelRef.current === bc) {
        channelRef.current = null;
      }
    };
  }, []);

  // Camada 2: Ticker via Web Worker inline (sem throttling em background) + Heartbeat (5s) + Detecção de suspensão real do SO
  useEffect(() => {
    if (state.status !== 'running') {
      usingWorkerRef.current = false;
      return;
    }

    const initialNow = Date.now();
    lastTickMsRef.current = initialNow;
    didPersistUnloadPauseRef.current = false;
    setNowMs(initialNow);

    const runTick = () => {
      const now = Date.now();
      const curr = stateRef.current;
      if (curr.status !== 'running') return;

      const prevTick = lastTickMsRef.current;
      const suspendThreshold = usingWorkerRef.current
        ? OS_SUSPEND_THRESHOLD_MS
        : FALLBACK_SUSPEND_THRESHOLD_MS;
      if (curr.pauseOnClose && now - prevTick > suspendThreshold) {
        autoPauseFromSuspension(prevTick, now);
        return;
      }

      lastTickMsRef.current = now;
      setNowMs(now);

      // Heartbeat a cada 5s pela aba dona (ou assumindo liderança se a dona ficou obsoleta)
      const isOwner = !curr.ownerTabId || curr.ownerTabId === tabIdRef.current;
      const latestHeartbeatMs = Math.max(curr.lastActiveAtMs ?? 0, lastHeartbeatMsRef.current);
      const ownerIsStale = Boolean(
        !isOwner &&
          document.visibilityState === 'visible' &&
          latestHeartbeatMs > 0 &&
          now - latestHeartbeatMs > OWNER_TAKEOVER_STALE_MS
      );

      if ((isOwner || ownerIsStale) && now - lastHeartbeatMsRef.current >= HEARTBEAT_INTERVAL_MS) {
        lastHeartbeatMsRef.current = now;
        const nextOwner = tabIdRef.current || curr.ownerTabId;
        const heartbeatState: PersistedTimerState = {
          ...curr,
          lastActiveAtMs: now,
          ownerTabId: nextOwner,
        };
        persistStateNow(heartbeatState, false);
        if (ownerIsStale && nextOwner !== curr.ownerTabId) {
          setState(prev =>
            prev.status === 'running'
              ? { ...prev, ownerTabId: nextOwner, lastActiveAtMs: now }
              : prev
          );
        }
      }
    };

    let worker: Worker | null = null;
    let workerUrl: string | null = null;
    let fallbackIntervalId: number | null = null;

    if (typeof window !== 'undefined' && typeof Worker !== 'undefined' && typeof Blob !== 'undefined') {
      try {
        const workerCode = 'const id = setInterval(() => postMessage(Date.now()), 500);';
        const blob = new Blob([workerCode], { type: 'application/javascript' });
        workerUrl = URL.createObjectURL(blob);
        worker = new Worker(workerUrl);
        usingWorkerRef.current = true;
        worker.onmessage = () => runTick();
        worker.onerror = () => {
          usingWorkerRef.current = false;
          if (worker) {
            worker.terminate();
            worker = null;
          }
          if (fallbackIntervalId === null) {
            fallbackIntervalId = window.setInterval(runTick, 500);
          }
        };
      } catch {
        usingWorkerRef.current = false;
        worker = null;
      }
    }

    if (!worker) {
      usingWorkerRef.current = false;
      fallbackIntervalId = window.setInterval(runTick, 500);
    }

    return () => {
      usingWorkerRef.current = false;
      if (worker) {
        worker.terminate();
        worker = null;
      }
      if (workerUrl) {
        URL.revokeObjectURL(workerUrl);
      }
      if (fallbackIntervalId !== null) {
        window.clearInterval(fallbackIntervalId);
      }
    };
  }, [state.status, autoPauseFromSuspension, persistStateNow]);

  const elapsedSeconds = useMemo(() => {
    if (state.status === 'running' && state.startedAtMs) {
      const delta = Math.max(0, Math.floor((nowMs - state.startedAtMs) / 1000));
      return state.accumulatedSeconds + delta;
    }
    return state.accumulatedSeconds;
  }, [state.status, state.startedAtMs, state.accumulatedSeconds, nowMs]);

  const effectiveBreakMinutes = useMemo(() => {
    if (state.phase === 'break' && state.activeBreakMinutes) {
      return state.activeBreakMinutes;
    }
    return state.breakMinutes;
  }, [state.phase, state.activeBreakMinutes, state.breakMinutes]);

  const targetSeconds = useMemo(() => {
    if (state.mode === 'stopwatch') return STAGE_BLOCK_SECONDS;
    const baseSec = (state.phase === 'focus' ? state.focusMinutes : effectiveBreakMinutes) * 60;
    return baseSec + state.currentPhaseBonusSeconds;
  }, [
    state.mode,
    state.phase,
    state.focusMinutes,
    effectiveBreakMinutes,
    state.currentPhaseBonusSeconds,
  ]);

  const remainingSeconds = useMemo(() => {
    if (state.mode === 'stopwatch') return 0;
    return Math.max(0, targetSeconds - elapsedSeconds);
  }, [state.mode, targetSeconds, elapsedSeconds]);

  const displaySeconds = state.mode === 'pomodoro' ? remainingSeconds : elapsedSeconds;

  const progressRatio = useMemo(() => {
    if (state.mode === 'pomodoro') {
      return targetSeconds > 0 ? Math.min(1, elapsedSeconds / targetSeconds) : 0;
    }
    if (elapsedSeconds === 0) return 0;
    const remainder = elapsedSeconds % STAGE_BLOCK_SECONDS;
    return remainder === 0 ? 1 : remainder / STAGE_BLOCK_SECONDS;
  }, [state.mode, targetSeconds, elapsedSeconds]);

  const isActiveFocus = state.status !== 'idle' && state.phase === 'focus';
  const slotLiveSeconds = activeSlot.accumulatedSeconds + (isActiveFocus ? elapsedSeconds : 0);
  const slotProgress = useMemo(() => getNurserySlotProgress(slotLiveSeconds), [slotLiveSeconds]);

  const treeStage = slotProgress.stage;
  const slotProgressRatio = slotProgress.progressRatio;
  const slotStageNumber = slotProgress.stageNumber;

  const pendingTreesPreview = useMemo(() => {
    const projectedTotal =
      activeSlot.accumulatedSeconds +
      (state.mode === 'stopwatch'
        ? elapsedSeconds
        : state.phase === 'focus'
        ? state.focusMinutes * 60 + state.currentPhaseBonusSeconds
        : 0);
    return Math.floor(projectedTotal / FULL_TREE_SECONDS);
  }, [
    activeSlot.accumulatedSeconds,
    state.mode,
    state.phase,
    state.focusMinutes,
    state.currentPhaseBonusSeconds,
    elapsedSeconds,
  ]);

  const boostWallet = useMemo(
    () => getBoostWallet(stats.totalQuestions, forestGarden.boostsSpent),
    [stats.totalQuestions, forestGarden.boostsSpent]
  );

  const effectiveArea = activeSlot.area || state.selectedArea || defaultArea;
  const effectiveTopicId = activeSlot.topicId ?? state.selectedTopicId ?? null;

  const dailyCyclesSummary = useMemo(
    () =>
      buildDailyPomodoroCyclesSummary({
        sessions: studySessions,
        todayDate: todayStr,
        dailyGoal: state.dailyCycleGoal,
        isFocusActive: state.mode === 'pomodoro' && state.phase === 'focus' && state.status !== 'idle',
        activeArea: effectiveArea,
        activeSubjectName: activeSlot.subjectName ?? null,
        activeProgressRatio: state.mode === 'pomodoro' && state.phase === 'focus' ? progressRatio : 0,
      }),
    [
      studySessions,
      todayStr,
      state.dailyCycleGoal,
      state.mode,
      state.phase,
      state.status,
      effectiveArea,
      activeSlot.subjectName,
      progressRatio,
    ]
  );

  // Atualiza título da aba com contagem regressiva e alerta transitório (quando habilitado)
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (
      lastAppliedTitleRef.current !== null &&
      document.title !== lastAppliedTitleRef.current &&
      document.title
    ) {
      baseTitleRef.current = document.title;
    }

    if (!state.showTimerInTabTitle) {
      if (lastAppliedTitleRef.current !== null) {
        document.title = baseTitleRef.current;
        lastAppliedTitleRef.current = null;
      }
      if (tabAlertState !== null) {
        setTabAlertState(null);
      }
      return;
    }

    const now = Date.now();
    if (tabAlertState && now < tabAlertState.untilMs) {
      const nextTitle = `🔔 ${tabAlertState.label}`;
      lastAppliedTitleRef.current = nextTitle;
      document.title = nextTitle;
      const clearId = window.setTimeout(() => {
        setTabAlertState(null);
      }, Math.max(50, tabAlertState.untilMs - now));
      return () => window.clearTimeout(clearId);
    }

    if (state.status !== 'idle') {
      const timeStr = formatSecondsHMS(displaySeconds);
      const label =
        state.status === 'paused'
          ? `⏸ (${timeStr}) Pausado • AdaptiveMed`
          : state.mode === 'stopwatch'
          ? `(${timeStr}) Cronômetro • AdaptiveMed`
          : state.phase === 'break'
          ? `(${timeStr}) Pausa • AdaptiveMed`
          : `(${timeStr}) Foco • AdaptiveMed`;
      lastAppliedTitleRef.current = label;
      document.title = label;
    } else if (lastAppliedTitleRef.current !== null) {
      document.title = baseTitleRef.current;
      lastAppliedTitleRef.current = null;
    }
  }, [state.showTimerInTabTitle, state.status, state.mode, state.phase, displaySeconds, tabAlertState]);

  const recordSession = useCallback(
    async (mode: FocusMode, durationSec: number, plannedSec?: number | null) => {
      const outcome = calculateFocusOutcome(mode, durationSec, plannedSec);
      if (!outcome.shouldRecord) {
        return { ...outcome, stagesGained: 0, harvestedCount: 0 };
      }

      const currGarden = forestGardenRef.current;
      const currSlotIndex = currGarden.activeSlotIndex;
      const currSlot = currGarden.slots[currSlotIndex];
      const currState = stateRef.current;
      const currTopicId = currSlot.topicId ?? currState.selectedTopicId ?? null;
      const currArea = currSlot.area || currState.selectedArea || defaultAreaRef.current;

      const topic = currTopicId ? topicsRef.current.find(t => t.id === currTopicId) : undefined;
      const nowMsValue = Date.now();
      const nowIso = new Date(nowMsValue).toISOString();
      const startedIso =
        currState.sessionStartIso || new Date(nowMsValue - durationSec * 1000).toISOString();
      const today = getTodayDateString();
      const resolvedArea = topic?.area || currArea || defaultAreaRef.current;
      const resolvedSubject = topic?.subject_name || currSlot.subjectName || null;
      const roundedDuration = Math.round(durationSec);

      let harvestedCount = 0;
      let updatedSlotResult: NurserySlotState | null = null;
      let harvestedTreesResult: MaturedGardenTree[] = [];

      if (outcome.status === 'completed') {
        const { updatedSlot, harvestedTrees } = advanceNurserySlot(
          currSlot,
          roundedDuration,
          false,
          today,
          nowMsValue,
          {
            source: 'session',
            durationSeconds: roundedDuration,
            areaOverride: resolvedArea,
            subjectNameOverride: resolvedSubject,
          }
        );
        harvestedCount = harvestedTrees.length;
        updatedSlotResult = updatedSlot;
        harvestedTreesResult = harvestedTrees;
      }

      const savedSession = await addStudySession({
        topic_id: topic?.id || null,
        area: resolvedArea,
        subject_name: resolvedSubject,
        mode,
        status: outcome.status,
        duration_seconds: roundedDuration,
        planned_seconds: plannedSec ?? null,
        trees_earned: outcome.status === 'completed' ? harvestedCount : 0,
        session_date: today,
        started_at: startedIso,
        ended_at: nowIso,
      });

      if (outcome.status === 'completed' && updatedSlotResult) {
        const enrichedHarvested: MaturedGardenTree[] = harvestedTreesResult.map(tree => ({
          ...tree,
          completedAtIso: nowIso,
          sessionId: savedSession.id,
        }));

        const nextSlots = currGarden.slots.map((s, idx) =>
          idx === currSlotIndex ? updatedSlotResult! : s
        ) as [NurserySlotState, NurserySlotState, NurserySlotState];

        const nextGarden: ForestGardenState = {
          ...currGarden,
          slots: nextSlots,
          maturedTrees: [...(currGarden.maturedTrees || []), ...enrichedHarvested].slice(-120),
        };
        forestGardenRef.current = nextGarden;
        await updateForestGarden(nextGarden);
      }

      return { ...outcome, treesEarned: harvestedCount, harvestedCount };
    },
    [updateForestGarden, addStudySession]
  );

  // Detecta término natural do Pomodoro (foco ou pausa) — suporta auto-início com trava anti-esquecimento
  useEffect(() => {
    if (
      !isHydrated ||
      isLoading ||
      state.mode !== 'pomodoro' ||
      state.status !== 'running' ||
      elapsedSeconds < targetSeconds ||
      completionLockRef.current
    ) {
      return;
    }

    const isOwner = !state.ownerTabId || state.ownerTabId === tabIdRef.current;
    const latestHeartbeatMs = Math.max(state.lastActiveAtMs ?? 0, lastHeartbeatMsRef.current);
    const ownerIsStale = Boolean(
      !isOwner &&
        latestHeartbeatMs > 0 &&
        Date.now() - latestHeartbeatMs > OWNER_TAKEOVER_STALE_MS
    );
    if (!isOwner && !ownerIsStale) {
      return;
    }

    completionLockRef.current = true;
    const now = Date.now();
    const curr = stateRef.current;
    const finishedPhase = curr.phase;
    const finishedTarget = targetSeconds;
    const finishedSlotIndex = activeSlotIndex;
    const finishedArea = effectiveArea;
    const today = getTodayDateString();
    const completedTodayBefore = studySessionsRef.current.filter(
      s => s.session_date === today && s.mode === 'pomodoro' && s.status === 'completed'
    ).length;

    const transition = evaluatePomodoroAutoTransition({
      finishedPhase,
      autoStartBreak: curr.autoStartBreak,
      autoStartFocus: curr.autoStartFocus,
      autoFocusCyclesSinceInteraction: curr.autoFocusCyclesSinceInteraction,
      dailyCycleGoal: curr.dailyCycleGoal,
    });

    if (finishedPhase === 'focus') {
      const nextBreak = computeNextBreakDurationMinutes({
        completedFocusCountBeforeThis: completedTodayBefore,
        shortBreakMinutes: curr.breakMinutes,
        longBreakEnabled: curr.longBreakEnabled,
        longBreakMinutes: curr.longBreakMinutes,
      });

      triggerAlertAudio('focus_end');
      flashTabTitle(
        nextBreak.isLongBreak
          ? `Pausa Longa (${nextBreak.breakMinutes}m) — Ciclo concluído!`
          : 'Ciclo Pomodoro concluído!'
      );
      sendBrowserNotification(
        nextBreak.isLongBreak
          ? `Bateria completa! Pausa Longa de ${nextBreak.breakMinutes} min`
          : 'Ciclo de Foco Concluído!',
        transition.hitSafetyCap
          ? `${formatDurationCompact(finishedTarget)} concluídos. Trava anti-esquecimento pausou a bateria — clique em Iniciar Pausa quando voltar.`
          : transition.nextStatus === 'running'
          ? `${formatDurationCompact(finishedTarget)} em ${finishedArea}. Sua pausa de ${nextBreak.breakMinutes} min já começou!`
          : `${formatDurationCompact(finishedTarget)} em ${finishedArea}. Hora de descansar ${nextBreak.breakMinutes} min!`
      );

      if (transition.nextStatus === 'running') {
        didPersistUnloadPauseRef.current = false;
        pendingUnloadPauseStateRef.current = null;
        lastTickMsRef.current = now;
        lastHeartbeatMsRef.current = now;
        setNowMs(now);
      }

      setState(prev => ({
        ...prev,
        phase: 'break',
        status: transition.nextStatus,
        startedAtMs: transition.nextStatus === 'running' ? now : null,
        accumulatedSeconds: 0,
        sessionStartIso: null,
        activeBreakMinutes: nextBreak.breakMinutes,
        isLongBreakActive: nextBreak.isLongBreak,
        currentPhaseBonusSeconds: 0,
        autoFocusCyclesSinceInteraction: transition.nextAutoFocusCycles,
        lastActiveAtMs: transition.nextStatus === 'running' ? now : null,
        ownerTabId: transition.nextStatus === 'running' ? tabIdRef.current || prev.ownerTabId : null,
        unloadedAtMs: null,
      }));

      void recordSession('pomodoro', finishedTarget, finishedTarget)
        .then(outcome => {
          const capNote = transition.hitSafetyCap
            ? ` Bateria de ${curr.dailyCycleGoal} ciclos automáticos fechada — pausado por segurança.`
            : transition.nextStatus === 'running'
            ? ` Pausa ${nextBreak.isLongBreak ? 'Longa ' : ''}de ${nextBreak.breakMinutes} min iniciada automaticamente!`
            : '';
          if (outcome.harvestedCount > 0) {
            setLastNotice({
              type: 'success',
              message: `Ciclo de ${formatDurationCompact(finishedTarget)} concluído! +${outcome.harvestedCount} ${
                outcome.harvestedCount === 1
                  ? 'árvore frondosa colhida'
                  : 'árvores frondosas colhidas'
              } para sua Floresta!${capNote}`,
            });
          } else {
            setLastNotice({
              type: 'success',
              message: `Ciclo de ${formatDurationCompact(
                finishedTarget
              )} concluído! Canteiro ${finishedSlotIndex + 1} (${finishedArea}) avançou.${capNote}`,
            });
          }
        })
        .catch(() => {
          setLastNotice({
            type: 'info',
            message:
              'Ciclo concluído, mas houve um erro ao sincronizar a sessão. Verifique sua conexão.',
          });
        });
    } else {
      triggerAlertAudio('break_end');
      flashTabTitle(
        transition.nextStatus === 'running'
          ? 'Novo bloco de Foco iniciado!'
          : 'Pausa finalizada! Pronto para focar'
      );
      sendBrowserNotification(
        'Intervalo Finalizado!',
        transition.nextStatus === 'running'
          ? `Novo bloco de ${curr.focusMinutes} min em ${finishedArea} iniciado automaticamente!`
          : `Hora de voltar aos estudos em ${finishedArea}.`
      );

      setLastNotice({
        type: 'info',
        message:
          transition.nextStatus === 'running'
            ? `Pausa finalizada! Novo bloco de ${curr.focusMinutes} min iniciado automaticamente.`
            : 'Pausa finalizada! Pronto para o próximo bloco de foco.',
      });

      if (transition.nextStatus === 'running') {
        didPersistUnloadPauseRef.current = false;
        pendingUnloadPauseStateRef.current = null;
        lastTickMsRef.current = now;
        lastHeartbeatMsRef.current = now;
        setNowMs(now);
      }

      setState(prev => ({
        ...prev,
        phase: 'focus',
        status: transition.nextStatus,
        startedAtMs: transition.nextStatus === 'running' ? now : null,
        accumulatedSeconds: 0,
        sessionStartIso:
          transition.nextStatus === 'running' ? new Date(now).toISOString() : null,
        activeBreakMinutes: null,
        isLongBreakActive: false,
        currentPhaseBonusSeconds: 0,
        autoFocusCyclesSinceInteraction: transition.nextAutoFocusCycles,
        lastActiveAtMs: transition.nextStatus === 'running' ? now : null,
        ownerTabId: transition.nextStatus === 'running' ? tabIdRef.current || prev.ownerTabId : null,
        unloadedAtMs: null,
      }));
    }
  }, [
    isHydrated,
    isLoading,
    state.mode,
    state.status,
    state.phase,
    state.ownerTabId,
    state.lastActiveAtMs,
    elapsedSeconds,
    targetSeconds,
    recordSession,
    activeSlotIndex,
    effectiveArea,
    triggerAlertAudio,
    flashTabTitle,
    sendBrowserNotification,
  ]);

  // Auto-pausa por limite contínuo no Cronômetro Livre (evita horas esquecidas)
  useEffect(() => {
    if (!isHydrated) return;
    if (state.status === 'idle' || elapsedSeconds === 0) {
      lastContinuousLimitMilestoneRef.current = 0;
      return;
    }
    if (
      state.mode !== 'stopwatch' ||
      state.status !== 'running' ||
      state.maxContinuousMinutes <= 0
    ) {
      return;
    }
    const isOwner = !state.ownerTabId || state.ownerTabId === tabIdRef.current;
    const latestHeartbeatMs = Math.max(state.lastActiveAtMs ?? 0, lastHeartbeatMsRef.current);
    const ownerIsStale = Boolean(
      !isOwner &&
        latestHeartbeatMs > 0 &&
        Date.now() - latestHeartbeatMs > OWNER_TAKEOVER_STALE_MS
    );
    if (!isOwner && !ownerIsStale) {
      return;
    }

    const limitSec = state.maxContinuousMinutes * 60;
    const milestone = Math.floor(elapsedSeconds / limitSec);
    if (milestone >= 1 && milestone > lastContinuousLimitMilestoneRef.current) {
      lastContinuousLimitMilestoneRef.current = milestone;
      const now = Date.now();
      const cappedSeconds = Math.min(elapsedSeconds, milestone * limitSec);
      const pausedState: PersistedTimerState = {
        ...stateRef.current,
        status: 'paused',
        startedAtMs: null,
        accumulatedSeconds: cappedSeconds,
        lastActiveAtMs: now,
        unloadedAtMs: null,
      };
      pendingUnloadPauseStateRef.current = null;
      didPersistUnloadPauseRef.current = false;
      lastHeartbeatMsRef.current = now;
      stateRef.current = pausedState;
      setState(pausedState);
      triggerAlertAudio('focus_end');
      const hoursLabel =
        state.maxContinuousMinutes % 60 === 0
          ? `${state.maxContinuousMinutes / 60}h`
          : `${state.maxContinuousMinutes} min`;
      flashTabTitle(`Limite contínuo (${hoursLabel}) atingido`);
      sendBrowserNotification(
        'Cronômetro Pausado Automaticamente',
        `Pausa de segurança após ${hoursLabel} contínuas. Clique em Retomar ou Salvar.`
      );
      setLastNotice({
        type: 'info',
        message: `Cronômetro pausado automaticamente após ${hoursLabel} contínuas para evitar horas esquecidas. Clique em Retomar ou Salvar.`,
      });
    }
  }, [
    isHydrated,
    state.mode,
    state.status,
    state.maxContinuousMinutes,
    state.ownerTabId,
    state.lastActiveAtMs,
    elapsedSeconds,
    triggerAlertAudio,
    flashTabTitle,
    sendBrowserNotification,
  ]);

  const setMode = useCallback((mode: FocusMode) => {
    setState(prev => {
      if (prev.status !== 'idle') return prev;
      return {
        ...prev,
        mode,
        phase: 'focus',
        startedAtMs: null,
        accumulatedSeconds: 0,
        sessionStartIso: null,
        activeBreakMinutes: null,
        isLongBreakActive: false,
        currentPhaseBonusSeconds: 0,
        autoFocusCyclesSinceInteraction: 0,
        lastActiveAtMs: null,
        ownerTabId: null,
        unloadedAtMs: null,
      };
    });
  }, []);

  const setPomodoroDurations = useCallback((focusMins: number, breakMins: number) => {
    const safeFocus = Math.max(5, Math.min(180, Math.round(focusMins)));
    const safeBreak = Math.max(1, Math.min(60, Math.round(breakMins)));
    setState(prev => {
      if (prev.status !== 'idle') return prev;
      return {
        ...prev,
        focusMinutes: safeFocus,
        breakMinutes: safeBreak,
      };
    });
  }, []);

  const setPauseOnClose = useCallback((enabled: boolean) => {
    setState(prev => ({ ...prev, pauseOnClose: Boolean(enabled) }));
  }, []);

  const setPauseOnTabSwitch = useCallback((enabled: boolean) => {
    setState(prev => ({ ...prev, pauseOnTabSwitch: Boolean(enabled) }));
  }, []);

  const setShowTimerInTabTitle = useCallback((enabled: boolean) => {
    const next = Boolean(enabled);
    if (!next) {
      setTabAlertState(null);
    }
    setState(prev => ({ ...prev, showTimerInTabTitle: next }));
  }, []);

  const setMaxContinuousMinutes = useCallback(
    (minutes: number) => {
      const sanitized = sanitizeMaxContinuousMinutes(minutes);
      lastContinuousLimitMilestoneRef.current =
        sanitized > 0 ? Math.floor(elapsedSeconds / (sanitized * 60)) : 0;
      setState(prev => ({ ...prev, maxContinuousMinutes: sanitized }));
    },
    [elapsedSeconds]
  );

  const setSlotArea = useCallback(
    (slotIndex: 0 | 1 | 2, area: string) => {
      if (slotIndex === activeSlotIndex && stateRef.current.status !== 'idle') {
        setLastNotice({
          type: 'info',
          message: 'Finalize/salve ou cancele a sessão ativa antes de alterar a Grande Área.',
        });
        return;
      }
      if (slotIndex === activeSlotIndex) {
        setState(prev => ({
          ...prev,
          selectedArea: area,
          selectedTopicId: null,
        }));
      }
      const nextSlots = forestGarden.slots.map((s, idx) =>
        idx === slotIndex ? { ...s, area, topicId: null, subjectName: null } : s
      ) as [NurserySlotState, NurserySlotState, NurserySlotState];
      void updateForestGarden({
        ...forestGarden,
        slots: nextSlots,
      });
    },
    [forestGarden, activeSlotIndex, updateForestGarden]
  );

  const setSelectedArea = useCallback(
    (area: string) => {
      setSlotArea(activeSlotIndex, area);
    },
    [setSlotArea, activeSlotIndex]
  );

  const setSelectedTopicId = useCallback(
    (topicId: string | null) => {
      const found = topicId ? topics.find(t => t.id === topicId) : undefined;
      if (
        stateRef.current.status !== 'idle' &&
        found?.area &&
        found.area !== activeSlot.area
      ) {
        setLastNotice({
          type: 'info',
          message: 'Finalize/salve ou cancele a sessão ativa antes de trocar para outra Grande Área.',
        });
        return;
      }
      setState(prev => ({
        ...prev,
        selectedTopicId: topicId,
        selectedArea: found?.area || prev.selectedArea,
      }));
      const nextSlots = forestGarden.slots.map((s, idx) =>
        idx === activeSlotIndex
          ? {
              ...s,
              area: found?.area || s.area,
              topicId,
              subjectName: found?.subject_name || null,
            }
          : s
      ) as [NurserySlotState, NurserySlotState, NurserySlotState];
      void updateForestGarden({
        ...forestGarden,
        slots: nextSlots,
      });
    },
    [topics, forestGarden, activeSlotIndex, activeSlot.area, updateForestGarden]
  );

  const selectNurserySlot = useCallback(
    (slotIndex: 0 | 1 | 2) => {
      if (state.status !== 'idle') {
        setLastNotice({
          type: 'info',
          message: 'Finalize/salve ou cancele a sessão ativa antes de trocar para outro canteiro.',
        });
        return;
      }
      const target = forestGarden.slots[slotIndex];
      setState(prev => ({
        ...prev,
        selectedArea: target.area,
        selectedTopicId: target.topicId || null,
      }));
      void updateForestGarden({
        ...forestGarden,
        activeSlotIndex: slotIndex,
      });
    },
    [state.status, forestGarden, updateForestGarden]
  );

  const applyBoost = useCallback(
    async (boostType: ForestBoostType, targetSlotIndex?: 0 | 1 | 2) => {
      const targetIdx = targetSlotIndex ?? activeSlotIndex;
      const result = applyBoostToGarden(
        forestGarden,
        stats.totalQuestions,
        boostType,
        targetIdx,
        getTodayDateString()
      );
      if (!result.applied) {
        setLastNotice({
          type: 'info',
          message: `Você ainda não tem cargas de ${BOOST_CONFIG[boostType].shortLabel} disponíveis. Resolva mais questões nos assuntos, revisões ou simulados!`,
        });
        return;
      }

      await updateForestGarden(result.nextGarden);
      if (result.harvestedCount > 0) {
        triggerAlertAudio('focus_end');
      }

      const cfg = BOOST_CONFIG[boostType];
      if (result.harvestedCount > 0) {
        setLastNotice({
          type: 'success',
          message: `${cfg.label} aplicado! +${result.harvestedCount} ${
            result.harvestedCount === 1
              ? 'árvore completou o ciclo'
              : 'árvores completaram o ciclo'
          } e foi para a Floresta Permanente!`,
        });
      } else {
        setLastNotice({
          type: 'success',
          message: `${cfg.label} aplicado com sucesso (${cfg.effectDesc})!`,
        });
      }
    },
    [activeSlotIndex, forestGarden, stats.totalQuestions, updateForestGarden, state.soundEnabled]
  );

  const setStopwatchChimeMinutes = useCallback(
    (minutes: number) => {
      const sanitized = sanitizeChimeMinutes(minutes);
      lastStopwatchChimeMilestoneRef.current =
        sanitized > 0 ? Math.floor(elapsedSeconds / (sanitized * 60)) : 0;
      setState(prev => ({ ...prev, stopwatchChimeMinutes: sanitized }));
    },
    [elapsedSeconds]
  );

  // Sinal sonoro periódico no Cronômetro Livre sem interromper a contagem
  useEffect(() => {
    if (!isHydrated) return;
    if (state.status === 'idle' || elapsedSeconds === 0) {
      lastStopwatchChimeMilestoneRef.current = 0;
      return;
    }
    if (
      state.mode !== 'stopwatch' ||
      state.status !== 'running' ||
      state.stopwatchChimeMinutes <= 0
    ) {
      return;
    }
    if (state.ownerTabId && state.ownerTabId !== tabIdRef.current) {
      return;
    }
    const intervalSec = state.stopwatchChimeMinutes * 60;
    const milestone = Math.floor(elapsedSeconds / intervalSec);
    if (milestone >= 1 && milestone > lastStopwatchChimeMilestoneRef.current) {
      lastStopwatchChimeMilestoneRef.current = milestone;
      triggerAlertAudio('periodic');
      const hitMinutes = milestone * state.stopwatchChimeMinutes;
      flashTabTitle(`${hitMinutes} min no Cronômetro`);
      sendBrowserNotification(
        `Aviso do Cronômetro: ${hitMinutes} min`,
        'Sua contagem continua rodando normalmente!'
      );
      setLastNotice({
        type: 'info',
        message: `Aviso do Cronômetro: ${hitMinutes} min atingidos — contagem continua!`,
      });
    }
  }, [
    isHydrated,
    state.mode,
    state.status,
    state.stopwatchChimeMinutes,
    state.ownerTabId,
    elapsedSeconds,
    triggerAlertAudio,
    flashTabTitle,
    sendBrowserNotification,
  ]);

  const toggleSound = useCallback(() => {
    unlockFocusAudio();
    setState(prev => ({ ...prev, soundEnabled: !prev.soundEnabled }));
  }, []);

  const setSoundPreset = useCallback((preset: FocusSoundPreset) => {
    unlockFocusAudio();
    const sanitized = sanitizeSoundPreset(preset);
    setState(prev => ({ ...prev, soundPreset: sanitized }));
  }, []);

  const setSoundVolume = useCallback((volume: number) => {
    const sanitized = sanitizeSoundVolume(volume);
    setState(prev => ({ ...prev, soundVolume: sanitized }));
  }, []);

  const testSound = useCallback(() => {
    unlockFocusAudio();
    const curr = stateRef.current;
    playFocusAlertSound(curr.soundPreset, 'test', curr.soundVolume);
    if (!curr.soundEnabled) {
      setState(prev => ({ ...prev, soundEnabled: true }));
    }
  }, []);

  const setDailyCycleGoal = useCallback((goal: number) => {
    const sanitized = sanitizeDailyCycleGoal(goal);
    setState(prev => ({ ...prev, dailyCycleGoal: sanitized }));
  }, []);

  const setLongBreakConfig = useCallback((enabled: boolean, minutes?: number) => {
    setState(prev => {
      const nextMin =
        minutes !== undefined
          ? Math.max(5, Math.min(60, Math.round(Number(minutes) || DEFAULT_LONG_BREAK_MINUTES)))
          : prev.longBreakMinutes;
      return {
        ...prev,
        longBreakEnabled: Boolean(enabled),
        longBreakMinutes: nextMin,
      };
    });
  }, []);

  const setAutoStartBreak = useCallback((enabled: boolean) => {
    unlockFocusAudio();
    setState(prev => ({
      ...prev,
      autoStartBreak: Boolean(enabled),
      autoFocusCyclesSinceInteraction: 0,
    }));
  }, []);

  const setAutoStartFocus = useCallback((enabled: boolean) => {
    unlockFocusAudio();
    setState(prev => ({
      ...prev,
      autoStartFocus: Boolean(enabled),
      autoFocusCyclesSinceInteraction: 0,
    }));
  }, []);

  const extendCurrentPhase = useCallback((addMinutes = 5) => {
    const curr = stateRef.current;
    if (curr.mode !== 'pomodoro' || curr.status === 'idle') return;
    unlockFocusAudio();
    const addSec = Math.max(60, Math.round(addMinutes * 60));
    completionLockRef.current = false;
    setState(prev => {
      if (prev.mode !== 'pomodoro' || prev.status === 'idle') return prev;
      return {
        ...prev,
        currentPhaseBonusSeconds: Math.min(7200, prev.currentPhaseBonusSeconds + addSec),
        autoFocusCyclesSinceInteraction: 0,
      };
    });
    setLastNotice({
      type: 'info',
      message: `+${Math.round(addSec / 60)} min adicionados ao bloco atual!`,
    });
  }, []);

  const setFloatingExpanded = useCallback((expanded: boolean) => {
    setState(prev => ({ ...prev, isFloatingExpanded: expanded }));
  }, []);

  const focusOnTopic = useCallback(
    (area: string, topicId?: string | null, autoStart = true) => {
      const foundTopic = topicId ? topics.find(t => t.id === topicId) : undefined;
      const resolvedTopicId = foundTopic
        ? foundTopic.id
        : topics.length === 0
        ? topicId || null
        : null;
      const rawArea = foundTopic?.area || area || defaultArea;
      const resolvedArea =
        areas.length === 0 || areas.some(a => a.name === rawArea) ? rawArea : defaultArea;
      const resolvedSubject = foundTopic?.subject_name || null;

      // Se há sessão em andamento (rodando ou pausada), NÃO trocar de canteiro/área para não transferir segundos entre áreas
      if (state.status !== 'idle') {
        setState(prev => ({
          ...prev,
          isFloatingExpanded: true,
        }));
        const targetLabel = resolvedSubject ? `${resolvedSubject} (${resolvedArea})` : resolvedArea;
        setLastNotice({
          type: 'info',
          message: `Há uma sessão ${
            state.status === 'paused' ? 'pausada' : 'em andamento'
          } no Canteiro ${activeSlotIndex + 1} (${effectiveArea}). Finalize/salve ou cancele antes de trocar para ${targetLabel}.`,
        });
        return;
      }

      let targetSlotIndex: 0 | 1 | 2 = activeSlotIndex;
      if (activeSlot.area !== resolvedArea && activeSlot.accumulatedSeconds > 0) {
        const sameAreaIdx = forestGarden.slots.findIndex(s => s.area === resolvedArea);
        if (sameAreaIdx === 0 || sameAreaIdx === 1 || sameAreaIdx === 2) {
          targetSlotIndex = sameAreaIdx;
        } else {
          const emptyIdx = forestGarden.slots.findIndex(s => s.accumulatedSeconds === 0);
          if (emptyIdx === 0 || emptyIdx === 1 || emptyIdx === 2) {
            targetSlotIndex = emptyIdx;
          }
        }
      }

      const nextSlots = forestGarden.slots.map((s, idx) =>
        idx === targetSlotIndex
          ? {
              ...s,
              area: resolvedArea,
              topicId: resolvedTopicId,
              subjectName: resolvedSubject,
            }
          : s
      ) as [NurserySlotState, NurserySlotState, NurserySlotState];

      void updateForestGarden({
        ...forestGarden,
        activeSlotIndex: targetSlotIndex,
        slots: nextSlots,
      });

      const now = Date.now();
      const shouldStart = autoStart !== false;
      if (shouldStart) {
        unlockFocusAudio();
        completionLockRef.current = false;
        didPersistUnloadPauseRef.current = false;
        pendingUnloadPauseStateRef.current = null;
        lastTickMsRef.current = now;
        lastHeartbeatMsRef.current = now;
        setNowMs(now);
      }

      setState(prev => {
        const base = {
          ...prev,
          selectedArea: resolvedArea,
          selectedTopicId: resolvedTopicId,
          isFloatingExpanded: true,
        };
        if (shouldStart) {
          return {
            ...base,
            phase: 'focus' as TimerPhase,
            status: 'running' as TimerRunStatus,
            startedAtMs: now,
            accumulatedSeconds: 0,
            sessionStartIso: new Date(now).toISOString(),
            activeBreakMinutes: null,
            isLongBreakActive: false,
            currentPhaseBonusSeconds: 0,
            autoFocusCyclesSinceInteraction: 0,
            lastActiveAtMs: now,
            ownerTabId: tabIdRef.current || getOrCreateTabId(),
            unloadedAtMs: null,
          };
        }
        return {
          ...base,
          phase: 'focus' as TimerPhase,
          startedAtMs: null,
          accumulatedSeconds: 0,
          sessionStartIso: null,
          activeBreakMinutes: null,
          isLongBreakActive: false,
          currentPhaseBonusSeconds: 0,
          autoFocusCyclesSinceInteraction: 0,
          lastActiveAtMs: null,
          ownerTabId: null,
          unloadedAtMs: null,
        };
      });

      const labelSuffix = resolvedSubject ? ` (${resolvedSubject})` : ` (${resolvedArea})`;
      setLastNotice({
        type: 'info',
        message: `Foco vinculado ao assunto!${labelSuffix}`,
      });
    },
    [
      areas,
      topics,
      defaultArea,
      activeSlotIndex,
      activeSlot,
      effectiveArea,
      forestGarden,
      state.status,
      updateForestGarden,
    ]
  );

  const start = useCallback(() => {
    unlockFocusAudio();
    const now = Date.now();
    if (!tabIdRef.current) {
      tabIdRef.current = getOrCreateTabId();
    }
    completionLockRef.current = false;
    didPersistUnloadPauseRef.current = false;
    pendingUnloadPauseStateRef.current = null;
    lastTickMsRef.current = now;
    lastHeartbeatMsRef.current = now;
    setTabAlertState(null);
    setLastNotice(null);
    setNowMs(now);
    setState(prev => ({
      ...prev,
      status: 'running',
      startedAtMs: now,
      sessionStartIso: prev.sessionStartIso || new Date(now).toISOString(),
      autoFocusCyclesSinceInteraction: 0,
      lastActiveAtMs: now,
      ownerTabId: tabIdRef.current,
      unloadedAtMs: null,
    }));
  }, []);

  const pause = useCallback(() => {
    const now = Date.now();
    didPersistUnloadPauseRef.current = false;
    pendingUnloadPauseStateRef.current = null;
    lastTickMsRef.current = now;
    lastHeartbeatMsRef.current = now;
    setState(prev => {
      if (prev.status !== 'running' || !prev.startedAtMs) return prev;
      const delta = Math.max(0, Math.floor((now - prev.startedAtMs) / 1000));
      return {
        ...prev,
        status: 'paused',
        startedAtMs: null,
        accumulatedSeconds: prev.accumulatedSeconds + delta,
        autoFocusCyclesSinceInteraction: 0,
        lastActiveAtMs: now,
        unloadedAtMs: null,
      };
    });
  }, []);

  const completePomodoroEarly = useCallback(async () => {
    if (isMutatingSessionRef.current) return;
    const curr = stateRef.current;
    if (curr.mode !== 'pomodoro' || curr.phase !== 'focus') return;
    unlockFocusAudio();

    const now = Date.now();
    const currentElapsed =
      curr.status === 'running' && curr.startedAtMs
        ? curr.accumulatedSeconds + Math.max(0, Math.floor((now - curr.startedAtMs) / 1000))
        : curr.accumulatedSeconds;

    if (currentElapsed < 60) {
      setLastNotice({
        type: 'info',
        message:
          'Estude pelo menos 1 minuto para concluir e salvar este bloco (ou clique em Desistir para cancelar).',
      });
      return;
    }

    isMutatingSessionRef.current = true;
    completionLockRef.current = true;
    didPersistUnloadPauseRef.current = false;
    pendingUnloadPauseStateRef.current = null;

    const today = getTodayDateString();
    const completedTodayBefore = studySessionsRef.current.filter(
      s => s.session_date === today && s.mode === 'pomodoro' && s.status === 'completed'
    ).length;
    const nextBreak = computeNextBreakDurationMinutes({
      completedFocusCountBeforeThis: completedTodayBefore,
      shortBreakMinutes: curr.breakMinutes,
      longBreakEnabled: curr.longBreakEnabled,
      longBreakMinutes: curr.longBreakMinutes,
    });

    const nextStatus: TimerRunStatus = curr.autoStartBreak ? 'running' : 'idle';
    if (nextStatus === 'running') {
      lastTickMsRef.current = now;
      lastHeartbeatMsRef.current = now;
      setNowMs(now);
    }

    const nextState: PersistedTimerState = {
      ...curr,
      phase: 'break',
      status: nextStatus,
      startedAtMs: nextStatus === 'running' ? now : null,
      accumulatedSeconds: 0,
      sessionStartIso: null,
      activeBreakMinutes: nextBreak.breakMinutes,
      isLongBreakActive: nextBreak.isLongBreak,
      currentPhaseBonusSeconds: 0,
      autoFocusCyclesSinceInteraction: 0,
      lastActiveAtMs: nextStatus === 'running' ? now : null,
      ownerTabId: nextStatus === 'running' ? tabIdRef.current || curr.ownerTabId : null,
      unloadedAtMs: null,
    };
    stateRef.current = nextState;
    setState(nextState);
    triggerAlertAudio('focus_end');

    try {
      const outcome = await recordSession('pomodoro', currentElapsed, currentElapsed);
      if (outcome.harvestedCount > 0) {
        setLastNotice({
          type: 'success',
          message: `Bloco concluído com ${formatDurationCompact(
            currentElapsed
          )}! +${outcome.harvestedCount} ${
            outcome.harvestedCount === 1
              ? 'árvore madura plantada'
              : 'árvores maduras plantadas'
          } na Floresta!`,
        });
      } else {
        setLastNotice({
          type: 'success',
          message: `Bloco concluído com ${formatDurationCompact(
            currentElapsed
          )} no Canteiro ${activeSlotIndex + 1} (${effectiveArea})!`,
        });
      }
    } catch {
      setLastNotice({
        type: 'info',
        message: 'Bloco encerrado, mas houve um erro ao salvar. Verifique sua conexão.',
      });
    } finally {
      isMutatingSessionRef.current = false;
    }
  }, [recordSession, triggerAlertAudio, activeSlotIndex, effectiveArea]);

  const finishAndSave = useCallback(async () => {
    if (isMutatingSessionRef.current) return;
    const curr = stateRef.current;
    const now = Date.now();
    const currentElapsed =
      curr.status === 'running' && curr.startedAtMs
        ? curr.accumulatedSeconds + Math.max(0, Math.floor((now - curr.startedAtMs) / 1000))
        : curr.accumulatedSeconds;
    if (curr.status === 'idle' && currentElapsed === 0) return;

    unlockFocusAudio();
    isMutatingSessionRef.current = true;
    const currentMode = curr.mode;
    const planned =
      currentMode === 'pomodoro'
        ? curr.focusMinutes * 60 + curr.currentPhaseBonusSeconds
        : null;
    completionLockRef.current = false;
    didPersistUnloadPauseRef.current = false;
    pendingUnloadPauseStateRef.current = null;
    lastStopwatchChimeMilestoneRef.current = 0;
    lastContinuousLimitMilestoneRef.current = 0;

    const resetState: PersistedTimerState = {
      ...curr,
      status: 'idle',
      phase: 'focus',
      startedAtMs: null,
      accumulatedSeconds: 0,
      sessionStartIso: null,
      activeBreakMinutes: null,
      isLongBreakActive: false,
      currentPhaseBonusSeconds: 0,
      autoFocusCyclesSinceInteraction: 0,
      lastActiveAtMs: null,
      ownerTabId: null,
      unloadedAtMs: null,
    };
    stateRef.current = resetState;
    setState(resetState);

    try {
      if (currentElapsed < 60) {
        setLastNotice({
          type: 'info',
          message: 'Sessão com menos de 1 minuto não foi registrada no histórico.',
        });
        return;
      }

      const outcome = await recordSession(currentMode, currentElapsed, planned);
      if (outcome.treesEarned > 0) {
        triggerAlertAudio('focus_end');
      }

      if (outcome.status === 'withered') {
        setLastNotice({
          type: 'withered',
          message: `Pomodoro interrompido antes do fim (${formatDurationCompact(
            currentElapsed
          )}). Um galho seco ficou registrado na floresta.`,
        });
      } else if (outcome.harvestedCount > 0) {
        setLastNotice({
          type: 'success',
          message: `Sessão de ${formatDurationCompact(currentElapsed)} salva! +${outcome.harvestedCount} ${
            outcome.harvestedCount === 1 ? 'árvore madura plantada' : 'árvores maduras plantadas'
          } na Floresta Permanente.`,
        });
      } else {
        setLastNotice({
          type: 'success',
          message: `+${formatDurationCompact(currentElapsed)} adicionados ao Canteiro ${
            activeSlotIndex + 1
          } (${effectiveArea})! Suas fases ficam salvas mesmo ao alternar entre os canteiros.`,
        });
      }
    } catch {
      setLastNotice({
        type: 'info',
        message: 'Não foi possível salvar a sessão no momento. Verifique sua conexão.',
      });
    } finally {
      isMutatingSessionRef.current = false;
    }
  }, [recordSession, activeSlotIndex, effectiveArea]);

  const abandonSession = useCallback(async () => {
    if (isMutatingSessionRef.current) return;
    const curr = stateRef.current;
    const now = Date.now();
    const currentElapsed =
      curr.status === 'running' && curr.startedAtMs
        ? curr.accumulatedSeconds + Math.max(0, Math.floor((now - curr.startedAtMs) / 1000))
        : curr.accumulatedSeconds;
    if (curr.status === 'idle' && currentElapsed === 0) return;

    isMutatingSessionRef.current = true;
    const wasFocusPomodoro = curr.mode === 'pomodoro' && curr.phase === 'focus';
    const planned = curr.focusMinutes * 60;
    completionLockRef.current = false;
    didPersistUnloadPauseRef.current = false;
    pendingUnloadPauseStateRef.current = null;
    lastStopwatchChimeMilestoneRef.current = 0;
    lastContinuousLimitMilestoneRef.current = 0;

    const resetState: PersistedTimerState = {
      ...curr,
      status: 'idle',
      phase: 'focus',
      startedAtMs: null,
      accumulatedSeconds: 0,
      sessionStartIso: null,
      activeBreakMinutes: null,
      isLongBreakActive: false,
      currentPhaseBonusSeconds: 0,
      autoFocusCyclesSinceInteraction: 0,
      lastActiveAtMs: null,
      ownerTabId: null,
      unloadedAtMs: null,
    };
    stateRef.current = resetState;
    setState(resetState);

    try {
      if (wasFocusPomodoro && currentElapsed >= 60) {
        await recordSession('pomodoro', currentElapsed, planned);
        setLastNotice({
          type: 'withered',
          message: `Pomodoro cancelado após ${formatDurationCompact(
            currentElapsed
          )}. Um galho seco foi marcado na Floresta.`,
        });
      } else {
        setLastNotice(null);
      }
    } catch {
      setLastNotice({
        type: 'info',
        message: 'Sessão encerrada, mas houve um erro ao registrar o cancelamento.',
      });
    } finally {
      isMutatingSessionRef.current = false;
    }
  }, [recordSession]);

  const skipBreak = useCallback(() => {
    completionLockRef.current = false;
    didPersistUnloadPauseRef.current = false;
    pendingUnloadPauseStateRef.current = null;
    setTabAlertState(null);
    setState(prev => ({
      ...prev,
      phase: 'focus',
      status: 'idle',
      startedAtMs: null,
      accumulatedSeconds: 0,
      sessionStartIso: null,
      activeBreakMinutes: null,
      isLongBreakActive: false,
      currentPhaseBonusSeconds: 0,
      autoFocusCyclesSinceInteraction: 0,
      lastActiveAtMs: null,
      ownerTabId: null,
      unloadedAtMs: null,
    }));
  }, []);

  const clearNotice = useCallback(() => {
    setLastNotice(null);
    setTabAlertState(null);
  }, []);

  return (
    <FocusTimerContext.Provider
      value={{
        mode: state.mode,
        phase: state.phase,
        status: state.status,
        focusMinutes: state.focusMinutes,
        breakMinutes: state.breakMinutes,
        effectiveBreakMinutes,
        elapsedSeconds,
        remainingSeconds,
        displaySeconds,
        progressRatio,
        treeStage,
        slotProgressRatio,
        slotStageNumber,
        slotLiveSeconds,
        pendingTreesPreview,
        selectedArea: effectiveArea,
        selectedTopicId: effectiveTopicId,
        stopwatchChimeMinutes: state.stopwatchChimeMinutes,
        pauseOnClose: state.pauseOnClose,
        pauseOnTabSwitch: state.pauseOnTabSwitch,
        showTimerInTabTitle: state.showTimerInTabTitle,
        maxContinuousMinutes: state.maxContinuousMinutes,
        forestGarden,
        activeSlotIndex,
        activeSlot,
        boostWallet,
        soundEnabled: state.soundEnabled,
        soundPreset: state.soundPreset,
        soundVolume: state.soundVolume,
        dailyCycleGoal: state.dailyCycleGoal,
        longBreakEnabled: state.longBreakEnabled,
        longBreakMinutes: state.longBreakMinutes,
        isLongBreakActive: state.isLongBreakActive,
        autoStartBreak: state.autoStartBreak,
        autoStartFocus: state.autoStartFocus,
        dailyCyclesSummary,
        notificationPermission,
        isFloatingExpanded: state.isFloatingExpanded,
        lastNotice,
        clearNotice,
        setMode,
        setPomodoroDurations,
        setStopwatchChimeMinutes,
        setPauseOnClose,
        setPauseOnTabSwitch,
        setShowTimerInTabTitle,
        setMaxContinuousMinutes,
        setSelectedArea,
        setSlotArea,
        setSelectedTopicId,
        selectNurserySlot,
        applyBoost,
        toggleSound,
        setSoundPreset,
        setSoundVolume,
        testSound,
        setDailyCycleGoal,
        setLongBreakConfig,
        setAutoStartBreak,
        setAutoStartFocus,
        extendCurrentPhase,
        completePomodoroEarly,
        requestBrowserNotificationPermission,
        setFloatingExpanded,
        focusOnTopic,
        start,
        pause,
        finishAndSave,
        abandonSession,
        skipBreak,
      }}
    >
      {children}
    </FocusTimerContext.Provider>
  );
};

export const useFocusTimer = () => {
  const ctx = useContext(FocusTimerContext);
  if (!ctx) {
    throw new Error('useFocusTimer deve ser usado dentro de FocusTimerProvider');
  }
  return ctx;
};
