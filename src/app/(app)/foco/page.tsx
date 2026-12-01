'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { AppLayout } from '@/components/layout/app-layout';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useData } from '@/lib/store/data-context';
import { useFocusTimer } from '@/components/focus/focus-timer-context';
import {
  BOOST_CONFIG,
  FOCUS_SOUND_PRESETS,
  FOCUS_SOUND_VOLUME_OPTIONS,
  FULL_TREE_SECONDS,
  STAGE_BLOCK_SECONDS,
  STOPWATCH_CHIME_OPTIONS,
  STOPWATCH_MAX_CONTINUOUS_OPTIONS,
  formatDurationCompact,
  formatSecondsHMS,
  getExtraMaturedGardenTrees,
  getNurserySlotProgress,
  getTopicCurrentMomentLabel,
  getTreeStageLabel,
} from '@/lib/focus-timer';
import { getTodayDateString, addDaysToDate, formatDateBR } from '@/lib/spaced-repetition';
import { ForestBoostType, getAreaStyle } from '@/types/database';
import {
  Trees,
  Timer,
  Play,
  Pause,
  Square,
  Volume2,
  VolumeX,
  SkipForward,
  Clock,
  Flame,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Info,
  X,
  BarChart3,
  Sprout,
  Droplets,
  Flower2,
  Sparkles,
  Bell,
  ArrowUpRight,
  ShieldCheck,
  Hourglass,
  BellRing,
  Check,
  Plus,
  Minus,
  Repeat,
  Coffee,
  Settings2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

type ForestPeriodFilter = 'today' | 'week' | 'month' | 'all';

const Forest3DScene = dynamic(
  () => import('@/components/focus/forest-3d-scene').then(mod => mod.Forest3DScene),
  {
    ssr: false,
    loading: () => (
      <div className="h-[380px] sm:h-[440px] rounded-2xl border border-border bg-gradient-to-b from-sky-500/10 via-emerald-500/5 to-card flex flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 text-emerald-500 animate-pulse">
          <Trees className="h-7 w-7" />
        </div>
        <div className="space-y-1">
          <p className="text-xs font-bold text-foreground">Cultivando ambiente 3D da Floresta...</p>
          <p className="text-[11px] text-muted-foreground">
            Preparando iluminação PBR, lago interativo e partículas
          </p>
        </div>
      </div>
    ),
  }
);

export default function FocoFlorestaPage() {
  const { areas, topics, reviews, stats, studySessions, deleteStudySession } = useData();
  const {
    mode,
    phase,
    status,
    focusMinutes,
    breakMinutes,
    effectiveBreakMinutes,
    stopwatchChimeMinutes,
    pauseOnClose,
    pauseOnTabSwitch,
    showTimerInTabTitle,
    maxContinuousMinutes,
    displaySeconds,
    elapsedSeconds,
    progressRatio,
    treeStage,
    slotProgressRatio,
    slotStageNumber,
    slotLiveSeconds,
    pendingTreesPreview,
    selectedArea,
    selectedTopicId,
    forestGarden,
    activeSlotIndex,
    boostWallet,
    soundEnabled,
    soundPreset,
    soundVolume,
    dailyCycleGoal,
    longBreakEnabled,
    longBreakMinutes,
    isLongBreakActive,
    autoStartBreak,
    autoStartFocus,
    dailyCyclesSummary,
    notificationPermission,
    lastNotice,
    clearNotice,
    setMode,
    setPomodoroDurations,
    setStopwatchChimeMinutes,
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
    start,
    pause,
    finishAndSave,
    abandonSession,
    skipBreak,
  } = useFocusTimer();

  const [periodFilter, setPeriodFilter] = useState<ForestPeriodFilter>('week');
  const [customFocusInput, setCustomFocusInput] = useState(String(focusMinutes));
  const [customBreakInput, setCustomBreakInput] = useState(String(breakMinutes));
  const [customLongBreakInput, setCustomLongBreakInput] = useState(String(longBreakMinutes));
  const [clockNowMs, setClockNowMs] = useState<number>(0);
  const [todayStr, setTodayStr] = useState<string>(() => getTodayDateString());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  useEffect(() => {
    setCustomFocusInput(String(focusMinutes));
    setCustomBreakInput(String(breakMinutes));
  }, [focusMinutes, breakMinutes]);

  useEffect(() => {
    setCustomLongBreakInput(String(longBreakMinutes));
  }, [longBreakMinutes]);

  // Atualiza relógio reativo (badge "Abelhas") e a data local na virada da meia-noite (sem Date.now() no SSR/render)
  useEffect(() => {
    const syncClock = () => {
      setClockNowMs(Date.now());
      const currentDay = getTodayDateString();
      setTodayStr(prev => (prev === currentDay ? prev : currentDay));
    };
    syncClock();
    const intervalId = window.setInterval(syncClock, 30_000);
    document.addEventListener('visibilitychange', syncClock);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', syncClock);
    };
  }, []);
  const weekStartStr = useMemo(() => {
    const [y, m, d] = todayStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const dow = dt.getDay();
    const diff = dow === 0 ? -6 : 1 - dow;
    return addDaysToDate(todayStr, diff);
  }, [todayStr]);
  const monthPrefix = useMemo(() => todayStr.slice(0, 7), [todayStr]);

  const filteredTopics = useMemo(
    () => topics.filter(t => t.area === selectedArea),
    [topics, selectedArea]
  );

  const topicMomentById = useMemo(() => {
    const map = new Map<string, string>();
    for (const topic of filteredTopics) {
      map.set(topic.id, getTopicCurrentMomentLabel(topic, reviews));
    }
    return map;
  }, [filteredTopics, reviews]);

  const selectedTopic = useMemo(
    () => (selectedTopicId ? topics.find(t => t.id === selectedTopicId) : undefined),
    [topics, selectedTopicId]
  );
  const selectedTopicMoment = selectedTopic
    ? getTopicCurrentMomentLabel(selectedTopic, reviews)
    : null;

  // Estatísticas globais (Hoje / Semana / Mês / Total)
  const kpis = useMemo(() => {
    let todaySec = 0;
    let weekSec = 0;
    let monthSec = 0;
    const extraBoostTrees = getExtraMaturedGardenTrees(
      studySessions,
      forestGarden.maturedTrees
    );
    let totalTrees = extraBoostTrees.length;

    for (const s of studySessions) {
      if (s.session_date === todayStr) todaySec += s.duration_seconds;
      if (s.session_date >= weekStartStr && s.session_date <= todayStr) weekSec += s.duration_seconds;
      if (s.session_date.startsWith(monthPrefix)) monthSec += s.duration_seconds;
      if (s.status === 'completed') totalTrees += s.trees_earned;
    }

    return { todaySec, weekSec, monthSec, totalTrees };
  }, [studySessions, forestGarden.maturedTrees, todayStr, weekStartStr, monthPrefix]);

  // Sessões e árvores de boost filtradas para a Floresta 3D e distribuição por Área
  const periodSessions = useMemo(() => {
    return studySessions.filter(s => {
      if (periodFilter === 'today') return s.session_date === todayStr;
      if (periodFilter === 'week') return s.session_date >= weekStartStr && s.session_date <= todayStr;
      if (periodFilter === 'month') return s.session_date.startsWith(monthPrefix);
      return true;
    });
  }, [studySessions, periodFilter, todayStr, weekStartStr, monthPrefix]);

  const periodMaturedFromGarden = useMemo(() => {
    return forestGarden.maturedTrees.filter(t => {
      if (periodFilter === 'today') return t.sessionDate === todayStr;
      if (periodFilter === 'week') return t.sessionDate >= weekStartStr && t.sessionDate <= todayStr;
      if (periodFilter === 'month') return t.sessionDate.startsWith(monthPrefix);
      return true;
    });
  }, [forestGarden.maturedTrees, periodFilter, todayStr, weekStartStr, monthPrefix]);

  const areaBreakdown = useMemo(() => {
    const map = new Map<string, { seconds: number; trees: number }>();
    let totalSec = 0;

    for (const s of periodSessions) {
      totalSec += s.duration_seconds;
      const curr = map.get(s.area) || { seconds: 0, trees: 0 };
      curr.seconds += s.duration_seconds;
      if (s.status === 'completed') curr.trees += s.trees_earned;
      map.set(s.area, curr);
    }

    const extraMatured = getExtraMaturedGardenTrees(periodSessions, periodMaturedFromGarden);
    for (const m of extraMatured) {
      const curr = map.get(m.area) || { seconds: 0, trees: 0 };
      curr.trees += 1;
      map.set(m.area, curr);
    }

    return Array.from(map.entries())
      .map(([area, info]) => ({
        area,
        seconds: info.seconds,
        trees: info.trees,
        pct: totalSec > 0 ? Math.round((info.seconds / totalSec) * 100) : 0,
      }))
      .sort((a, b) => b.seconds - a.seconds);
  }, [periodSessions, periodMaturedFromGarden]);

  const activeAreaStyle = getAreaStyle(selectedArea, areas);
  const isBreak = mode === 'pomodoro' && phase === 'break';

  const applyCustomDurations = (focusVal: string, breakVal: string) => {
    setCustomFocusInput(focusVal);
    setCustomBreakInput(breakVal);
    const f = parseInt(focusVal, 10);
    const b = parseInt(breakVal, 10);
    const hasValidFocus = !isNaN(f) && f >= 5 && f <= 180;
    const hasValidBreak = !isNaN(b) && b >= 1 && b <= 60;
    if (hasValidFocus || hasValidBreak) {
      setPomodoroDurations(
        hasValidFocus ? f : focusMinutes,
        hasValidBreak ? b : breakMinutes
      );
    }
  };

  return (
    <AppLayout>
      <div className="space-y-6">
        {/* Cabeçalho */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
                Foco & Floresta
              </h1>
              <div className="p-1.5 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                <Trees className="h-5 w-5" />
              </div>
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-1">
              Cronometre seus blocos de estudo com Pomodoro ou Cronômetro Livre e cultive sua floresta por Grande Área.
            </p>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={toggleSound}
            className="text-xs font-semibold gap-1.5 self-start md:self-auto"
          >
            {soundEnabled ? (
              <>
                <Volume2 className="h-4 w-4 text-emerald-500" /> Alerta Sonoro Ativo
              </>
            ) : (
              <>
                <VolumeX className="h-4 w-4 text-muted-foreground" /> Alerta Silenciado
              </>
            )}
          </Button>
        </div>

        {/* Banner de feedback */}
        {lastNotice && (
          <div
            className={`p-3.5 rounded-2xl border flex items-center justify-between gap-3 text-xs font-semibold animate-fade-in ${
              lastNotice.type === 'withered'
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300'
                : lastNotice.type === 'info'
                ? 'bg-blue-500/10 border-blue-500/30 text-blue-800 dark:text-blue-300'
                : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
            }`}
          >
            <div className="flex items-center gap-2 flex-wrap">
              {lastNotice.type === 'withered' ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              ) : lastNotice.type === 'info' ? (
                <Info className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              )}
              <span>{lastNotice.message}</span>
              {lastNotice.type === 'success' && (
                <Link
                  href="/diario"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-600 text-white text-[11px] font-bold hover:bg-emerald-500 transition-colors"
                >
                  Validar no Diário <ArrowUpRight className="h-3 w-3" />
                </Link>
              )}
            </div>
            <button type="button" onClick={clearNotice} className="hover:opacity-75" aria-label="Fechar">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* KPIs */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <Card className="border-border bg-card shadow-sm">
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Foco Hoje
                </p>
                <p className="text-2xl font-black text-foreground mt-0.5 tabular-nums">
                  {formatDurationCompact(kpis.todaySec)}
                </p>
              </div>
              <div className="p-2.5 rounded-xl bg-blue-500/15 text-blue-600 dark:text-blue-400">
                <Clock className="h-5 w-5" />
              </div>
            </CardContent>
          </Card>

          <Card className="border-border bg-card shadow-sm">
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Esta Semana
                </p>
                <p className="text-2xl font-black text-foreground mt-0.5 tabular-nums">
                  {formatDurationCompact(kpis.weekSec)}
                </p>
              </div>
              <div className="p-2.5 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                <Timer className="h-5 w-5" />
              </div>
            </CardContent>
          </Card>

          <Card className="border-border bg-card shadow-sm">
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Neste Mês
                </p>
                <p className="text-2xl font-black text-foreground mt-0.5 tabular-nums">
                  {formatDurationCompact(kpis.monthSec)}
                </p>
              </div>
              <div className="p-2.5 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
                <Flame className="h-5 w-5" />
              </div>
            </CardContent>
          </Card>

          <Card className="border-border bg-card shadow-sm">
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Árvores Totais
                </p>
                <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-0.5 tabular-nums">
                  {kpis.totalTrees}
                </p>
              </div>
              <div className="p-2.5 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                <Trees className="h-5 w-5" />
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Grid Principal: Console do Timer + Floresta 3D Viva */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Coluna Esquerda (5 cols): Relógio & Controles */}
          <Card className="lg:col-span-5 border-border bg-card shadow-md">
            <CardHeader className="pb-3 border-b border-border/60">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base font-bold flex items-center gap-2">
                  <Timer className="h-4 w-4 text-primary" />
                  Sessão de Estudo ao Vivo
                </CardTitle>
                <Badge
                  variant="outline"
                  className={`text-[10px] font-bold ${
                    status === 'running'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                      : ''
                  }`}
                >
                  {status === 'running' ? 'Em andamento' : status === 'paused' ? 'Pausado' : 'Pronto'}
                </Badge>
              </div>
              <CardDescription className="text-xs">
                O relógio continua rodando mesmo se você navegar para o Diário ou Caderno de Erros.
              </CardDescription>
            </CardHeader>

            <CardContent className="p-5 space-y-4">
              {/* 1. Modo */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-muted/60 border border-border/60">
                <button
                  type="button"
                  disabled={status !== 'idle'}
                  onClick={() => setMode('pomodoro')}
                  className={`py-2 rounded-lg text-xs font-bold transition-all disabled:opacity-60 ${
                    mode === 'pomodoro'
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Pomodoro
                </button>
                <button
                  type="button"
                  disabled={status !== 'idle'}
                  onClick={() => setMode('stopwatch')}
                  className={`py-2 rounded-lg text-xs font-bold transition-all disabled:opacity-60 ${
                    mode === 'stopwatch'
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Cronômetro Livre
                </button>
              </div>

              {/* 2. Display Central do Relógio */}
              <div className="p-5 rounded-2xl border border-border bg-gradient-to-b from-muted/40 to-card text-center space-y-3">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-card border border-border text-[11px] font-bold">
                  <Sprout
                    className="h-3.5 w-3.5"
                    style={{ color: isBreak ? '#0ea5e9' : activeAreaStyle.primary }}
                  />
                  <span>
                    {isBreak
                      ? isLongBreakActive
                        ? `Pausa Longa merecida (${effectiveBreakMinutes} min)`
                        : `Descanso programado (${effectiveBreakMinutes} min)`
                      : `Canteiro ${activeSlotIndex + 1} • ${getTreeStageLabel(treeStage)}`}
                  </span>
                </div>

                <div className="font-mono text-5xl sm:text-6xl font-black tracking-tight tabular-nums text-foreground">
                  {formatSecondsHMS(displaySeconds)}
                </div>

                <div className="space-y-1.5">
                  <div className="w-full h-2 rounded-full bg-muted overflow-hidden">
                    <div
                      className="h-full transition-all duration-300 rounded-full"
                      style={{
                        width: `${Math.round((isBreak ? progressRatio : slotProgressRatio) * 100)}%`,
                        backgroundColor: isBreak ? '#0ea5e9' : activeAreaStyle.primary,
                      }}
                    />
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {isBreak
                      ? 'Recupere o fôlego antes do próximo bloco de estudo.'
                      : `Estágio ${slotStageNumber}/4 (${Math.round(
                          slotLiveSeconds / 60
                        )} de ${Math.round(
                          FULL_TREE_SECONDS / 60
                        )} min) • Cada 25 min sobe 1 estágio${
                          pendingTreesPreview > 0 ? ` • +${pendingTreesPreview} madura(s) nesta meta` : ''
                        }`}
                  </p>
                </div>
              </div>

              {/* 3. Ações Principais (logo abaixo do tempo!) */}
              <div className="flex flex-wrap items-center gap-2">
                {status === 'running' ? (
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    onClick={pause}
                    className="flex-1 h-11 text-sm font-bold gap-2 border-amber-500/40 text-amber-600 dark:text-amber-400"
                  >
                    <Pause className="h-4 w-4" /> Pausar
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="lg"
                    onClick={start}
                    className="flex-1 h-11 text-sm font-extrabold gap-2 bg-emerald-600 hover:bg-emerald-500 text-white shadow-md shadow-emerald-500/20"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    {status === 'paused'
                      ? isBreak
                        ? 'Retomar Pausa'
                        : 'Retomar Foco'
                      : isBreak
                      ? 'Iniciar Pausa'
                      : 'Plantar & Iniciar'}
                  </Button>
                )}

                {mode === 'pomodoro' && status !== 'idle' && (
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    onClick={() => extendCurrentPhase(5)}
                    className="h-11 text-xs font-bold gap-1 px-3"
                    title="Estender este bloco em +5 minutos sem alterar sua configuração padrão"
                  >
                    +5 min
                  </Button>
                )}

                {isBreak && (
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    onClick={skipBreak}
                    className="h-11 text-xs font-bold gap-1.5 px-4"
                  >
                    <SkipForward className="h-4 w-4" /> Pular Pausa
                  </Button>
                )}

                {mode === 'stopwatch' && (status !== 'idle' || elapsedSeconds > 0) && (
                  <Button
                    type="button"
                    size="lg"
                    onClick={finishAndSave}
                    className="h-11 text-xs font-extrabold gap-1.5 px-4"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" /> Finalizar & Salvar
                  </Button>
                )}

                {mode === 'pomodoro' && phase === 'focus' && (status !== 'idle' || elapsedSeconds > 0) && (
                  <Button
                    type="button"
                    size="lg"
                    onClick={() => void completePomodoroEarly()}
                    className="h-11 text-xs font-extrabold gap-1.5 px-3.5"
                    title="Concluir e salvar o tempo estudado até agora como ciclo completo (sem galho seco)"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Concluir & Salvar
                  </Button>
                )}

                {mode === 'pomodoro' && phase === 'focus' && status !== 'idle' && (
                  <Button
                    type="button"
                    size="lg"
                    variant="ghost"
                    onClick={abandonSession}
                    className="h-11 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 px-4"
                  >
                    Desistir
                  </Button>
                )}
              </div>

              {/* 4. Quadradinhos de Ciclos Diários (Pomodoro - visualização enxuta) */}
              {mode === 'pomodoro' && (
                <div className="p-3.5 rounded-2xl border border-border/70 bg-muted/25 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-extrabold text-foreground">
                      Meta de Hoje: {dailyCyclesSummary.completedCount}/{dailyCycleGoal} ciclos
                    </span>
                    {dailyCyclesSummary.goalReached ? (
                      <Badge
                        variant="outline"
                        className="text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
                      >
                        Meta batida!
                      </Badge>
                    ) : dailyCyclesSummary.currentCycleNumber ? (
                      <Badge
                        variant="outline"
                        className="text-[10px] font-bold bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30"
                      >
                        Ciclo #{dailyCyclesSummary.currentCycleNumber} em andamento
                      </Badge>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {dailyCyclesSummary.squares.map(sq => {
                      const sqColor = sq.area
                        ? getAreaStyle(sq.area, areas).primary
                        : activeAreaStyle.primary;
                      if (sq.state === 'completed') {
                        return (
                          <div
                            key={sq.cycleNumber}
                            title={`Ciclo ${sq.cycleNumber}${sq.isBonus ? ' (Bônus)' : ''}: ${sq.area}${
                              sq.subjectName ? ` • ${sq.subjectName}` : ''
                            }${
                              sq.durationSeconds
                                ? ` (${formatDurationCompact(sq.durationSeconds)})`
                                : ''
                            }`}
                            className="relative h-8 w-8 rounded-lg flex items-center justify-center text-white shadow-sm transition-transform hover:scale-105"
                            style={{ backgroundColor: sqColor }}
                          >
                            <Check className="h-4 w-4 stroke-[3]" />
                            {sq.isBonus && (
                              <span className="absolute -top-1 -right-1 h-3.5 w-3.5 rounded-full bg-amber-500 text-[9px] font-black text-white flex items-center justify-center shadow">
                                +
                              </span>
                            )}
                          </div>
                        );
                      }

                      if (sq.state === 'active') {
                        const pct = Math.round((sq.progressRatio || 0) * 100);
                        return (
                          <div
                            key={sq.cycleNumber}
                            title={`Ciclo #${sq.cycleNumber} em andamento (${pct}%): ${sq.area}`}
                            className="relative h-8 w-8 rounded-lg border-2 overflow-hidden flex items-center justify-center bg-background animate-pulse shadow-sm"
                            style={{ borderColor: sqColor }}
                          >
                            <div
                              className="absolute bottom-0 left-0 right-0 opacity-35 transition-all duration-300"
                              style={{ height: `${Math.max(12, pct)}%`, backgroundColor: sqColor }}
                            />
                            <span
                              className="relative text-[11px] font-black tabular-nums"
                              style={{ color: sqColor }}
                            >
                              {sq.cycleNumber}
                            </span>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={sq.cycleNumber}
                          title={`Ciclo ${sq.cycleNumber} pendente`}
                          className="h-8 w-8 rounded-lg border border-border/80 bg-muted/50 flex items-center justify-center text-[11px] font-bold text-muted-foreground/70"
                        >
                          {sq.cycleNumber}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 5. Seleção de Grande Área e Assunto */}
              <div className="space-y-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                    Grande Área Estudada (define a cor da árvore)
                  </label>
                  <select
                    value={selectedArea}
                    disabled={status !== 'idle'}
                    onChange={e => setSelectedArea(e.target.value)}
                    title={
                      status !== 'idle'
                        ? 'Finalize ou cancele a sessão ativa antes de alterar a Grande Área'
                        : undefined
                    }
                    className="w-full h-9 rounded-xl border border-border bg-background px-3 text-xs font-semibold text-foreground disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {areas.map(a => (
                      <option key={a.id} value={a.name}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                      Assunto Relacionado (opcional)
                    </label>
                    {selectedTopic && selectedTopicMoment && (
                      <Badge
                        variant="outline"
                        className="text-[10px] font-extrabold bg-primary/15 text-primary border-primary/30"
                      >
                        Momento atual: {selectedTopicMoment}
                      </Badge>
                    )}
                  </div>
                  <select
                    value={selectedTopicId || ''}
                    onChange={e => setSelectedTopicId(e.target.value || null)}
                    className="w-full h-9 rounded-xl border border-border bg-background px-3 text-xs text-foreground"
                  >
                    <option value="">Estudo geral da área (sem assunto fixo)</option>
                    {filteredTopics.map(t => (
                      <option key={t.id} value={t.id}>
                        {t.subject_name} ({topicMomentById.get(t.id) || 'R0'})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 6. Menu Recolhível de Configurações (fechado por padrão) */}
              <div className="rounded-2xl border border-border/70 bg-muted/20 overflow-hidden">
                <button
                  type="button"
                  aria-expanded={isSettingsOpen}
                  onClick={() => setIsSettingsOpen(prev => !prev)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-muted/40 transition-colors"
                >
                  <span className="text-xs font-bold text-foreground flex items-center gap-2">
                    <Settings2 className="h-3.5 w-3.5 text-primary shrink-0" />
                    Configurações
                  </span>
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[11px] font-medium text-muted-foreground truncate">
                      {mode === 'pomodoro'
                        ? `${focusMinutes}/${breakMinutes}m • ${
                            FOCUS_SOUND_PRESETS.find(p => p.id === soundPreset)?.shortLabel || 'Sino'
                          }`
                        : `${
                            stopwatchChimeMinutes === 0
                              ? 'Sem sinal'
                              : `Sinal ${stopwatchChimeMinutes}m`
                          } • ${
                            maxContinuousMinutes === 0
                              ? 'Sem limite'
                              : `Máx ${maxContinuousMinutes / 60}h`
                          }`}
                    </span>
                    {isSettingsOpen ? (
                      <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                    )}
                  </div>
                </button>

                {isSettingsOpen && (
                  <div className="px-3.5 pb-3.5 pt-2.5 border-t border-border/60 space-y-3 animate-fade-in">
                    {/* Durações / Presets ou Cronômetro Livre */}
                    {mode === 'pomodoro' ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                            Duração dos blocos
                          </span>
                          {status !== 'idle' && (
                            <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">
                              Finalize ou desista para editar
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={status !== 'idle' || phase !== 'focus'}
                            onClick={() => applyCustomDurations('25', '5')}
                            className={`py-2 px-3 rounded-xl border text-xs font-bold transition-all disabled:opacity-50 ${
                              focusMinutes === 25 && breakMinutes === 5
                                ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/40'
                                : 'bg-background text-muted-foreground border-border hover:text-foreground'
                            }`}
                          >
                            25 min / 5 min (Clássico)
                          </button>
                          <button
                            type="button"
                            disabled={status !== 'idle' || phase !== 'focus'}
                            onClick={() => applyCustomDurations('50', '10')}
                            className={`py-2 px-3 rounded-xl border text-xs font-bold transition-all disabled:opacity-50 ${
                              focusMinutes === 50 && breakMinutes === 10
                                ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/40'
                                : 'bg-background text-muted-foreground border-border hover:text-foreground'
                            }`}
                          >
                            50 min / 10 min (Bloco)
                          </button>
                        </div>

                        <div className="flex items-center gap-2 text-xs text-muted-foreground bg-background/70 p-2.5 rounded-xl border border-border/60">
                          <span className="font-semibold shrink-0">Personalizado:</span>
                          <input
                            type="number"
                            min={5}
                            max={180}
                            disabled={status !== 'idle' || phase !== 'focus'}
                            value={customFocusInput}
                            onChange={e => applyCustomDurations(e.target.value, customBreakInput)}
                            onBlur={() => setCustomFocusInput(String(focusMinutes))}
                            className="w-14 h-7 rounded-lg border border-border bg-background px-2 text-center font-mono font-bold text-foreground disabled:opacity-50"
                            aria-label="Minutos de foco"
                          />
                          <span>min foco •</span>
                          <input
                            type="number"
                            min={1}
                            max={60}
                            disabled={status !== 'idle' || phase !== 'focus'}
                            value={customBreakInput}
                            onChange={e => applyCustomDurations(customFocusInput, e.target.value)}
                            onBlur={() => setCustomBreakInput(String(breakMinutes))}
                            className="w-12 h-7 rounded-lg border border-border bg-background px-2 text-center font-mono font-bold text-foreground disabled:opacity-50"
                            aria-label="Minutos de pausa"
                          />
                          <span>min pausa</span>
                        </div>

                        {/* Meta Diária de Ciclos */}
                        <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-background/70 border border-border/60">
                          <span className="text-xs font-bold text-foreground">
                            Meta diária de ciclos
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setDailyCycleGoal(dailyCycleGoal - 1)}
                              disabled={dailyCycleGoal <= 1}
                              className="h-6 w-6 rounded-md border border-border bg-background flex items-center justify-center hover:text-foreground disabled:opacity-40"
                              aria-label="Diminuir meta diária de ciclos"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="w-5 text-center font-mono text-xs font-bold text-foreground tabular-nums">
                              {dailyCycleGoal}
                            </span>
                            <button
                              type="button"
                              onClick={() => setDailyCycleGoal(dailyCycleGoal + 1)}
                              disabled={dailyCycleGoal >= 12}
                              className="h-6 w-6 rounded-md border border-border bg-background flex items-center justify-center hover:text-foreground disabled:opacity-40"
                              aria-label="Aumentar meta diária de ciclos"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {/* Fluxo Automático e Pausa Longa */}
                        <div className="p-2.5 rounded-xl bg-background/70 border border-border/60 space-y-2">
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                              <Repeat className="h-3.5 w-3.5 text-sky-500" />
                              Auto-iniciar Pausa ao fim do foco
                            </span>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={autoStartBreak}
                              aria-label="Auto-iniciar Pausa"
                              onClick={() => setAutoStartBreak(!autoStartBreak)}
                              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                                autoStartBreak ? 'bg-emerald-600' : 'bg-muted-foreground/30'
                              }`}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                                  autoStartBreak ? 'translate-x-[18px]' : 'translate-x-1'
                                }`}
                              />
                            </button>
                          </div>

                          <div className="flex items-center justify-between gap-3">
                            <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                              <Play className="h-3.5 w-3.5 text-emerald-500" />
                              Auto-iniciar Próximo Foco após pausa
                            </span>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={autoStartFocus}
                              aria-label="Auto-iniciar Próximo Foco"
                              onClick={() => setAutoStartFocus(!autoStartFocus)}
                              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                                autoStartFocus ? 'bg-emerald-600' : 'bg-muted-foreground/30'
                              }`}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                                  autoStartFocus ? 'translate-x-[18px]' : 'translate-x-1'
                                }`}
                              />
                            </button>
                          </div>

                          {autoStartBreak && autoStartFocus && (
                            <p className="text-[10.5px] text-emerald-700 dark:text-emerald-400 font-medium">
                              Trava anti-esquecimento ativa: pausa ao fechar {Math.max(2, dailyCycleGoal)} ciclos seguidos sem clique.
                            </p>
                          )}

                          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-border/50">
                            <div className="flex items-center gap-1.5">
                              <Coffee className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                              <span className="text-xs font-bold text-foreground">
                                Pausa Longa a cada 4 ciclos
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              {longBreakEnabled && (
                                <div className="flex items-center gap-1">
                                  <input
                                    type="number"
                                    min={5}
                                    max={60}
                                    value={customLongBreakInput}
                                    onChange={e => {
                                      setCustomLongBreakInput(e.target.value);
                                      const v = parseInt(e.target.value, 10);
                                      if (!isNaN(v) && v >= 5 && v <= 60) {
                                        setLongBreakConfig(true, v);
                                      }
                                    }}
                                    onBlur={() => setCustomLongBreakInput(String(longBreakMinutes))}
                                    className="w-12 h-6 rounded-md border border-border bg-background px-1.5 text-center font-mono text-[11px] font-bold text-foreground"
                                    aria-label="Minutos da pausa longa"
                                  />
                                  <span className="text-[10.5px] text-muted-foreground">min</span>
                                </div>
                              )}
                              <button
                                type="button"
                                role="switch"
                                aria-checked={longBreakEnabled}
                                aria-label="Ativar Pausa Longa"
                                onClick={() => setLongBreakConfig(!longBreakEnabled)}
                                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                                  longBreakEnabled ? 'bg-emerald-600' : 'bg-muted-foreground/30'
                                }`}
                              >
                                <span
                                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                                    longBreakEnabled ? 'translate-x-[18px]' : 'translate-x-1'
                                  }`}
                                />
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <div className="p-2.5 rounded-xl bg-background/70 border border-border/60 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                              <Bell className="h-3.5 w-3.5 text-primary" />
                              Aviso sonoro periódico (sem pausar)
                            </span>
                            <span className="text-[11px] font-semibold text-muted-foreground">
                              {stopwatchChimeMinutes === 0
                                ? 'Desativado'
                                : `Toca a cada ${stopwatchChimeMinutes} min`}
                            </span>
                          </div>
                          <div className="grid grid-cols-5 gap-1.5">
                            {STOPWATCH_CHIME_OPTIONS.map(mins => (
                              <button
                                key={mins}
                                type="button"
                                onClick={() => setStopwatchChimeMinutes(mins)}
                                className={`py-1.5 rounded-lg border text-xs font-bold transition-all ${
                                  stopwatchChimeMinutes === mins
                                    ? 'bg-primary/15 text-primary border-primary/40 shadow-sm'
                                    : 'bg-background text-muted-foreground border-border hover:text-foreground'
                                }`}
                              >
                                {mins === 0 ? 'Off' : `${mins}m`}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="p-2.5 rounded-xl bg-background/70 border border-border/60 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                              <Hourglass className="h-3.5 w-3.5 text-primary" />
                              Auto-pausa contínua
                            </span>
                            <span className="text-[11px] font-semibold text-muted-foreground">
                              {maxContinuousMinutes === 0
                                ? 'Sem limite'
                                : `Pausa após ${maxContinuousMinutes / 60}h seguidas`}
                            </span>
                          </div>
                          <div className="grid grid-cols-4 gap-1.5">
                            {STOPWATCH_MAX_CONTINUOUS_OPTIONS.map(mins => (
                              <button
                                key={mins}
                                type="button"
                                onClick={() => setMaxContinuousMinutes(mins)}
                                className={`py-1.5 rounded-lg border text-xs font-bold transition-all ${
                                  maxContinuousMinutes === mins
                                    ? 'bg-primary/15 text-primary border-primary/40 shadow-sm'
                                    : 'bg-background text-muted-foreground border-border hover:text-foreground'
                                }`}
                              >
                                {mins === 0 ? 'Off' : `${mins / 60}h`}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Som & Alertas */}
                    <div className="p-2.5 rounded-xl bg-background/70 border border-border/60 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-foreground flex items-center gap-1.5">
                          <Volume2 className="h-3.5 w-3.5 text-primary" />
                          Timbre & Volume
                        </span>
                        <div className="flex items-center gap-1 flex-wrap">
                          {FOCUS_SOUND_PRESETS.map(p => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => setSoundPreset(p.id)}
                              className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold border transition-all ${
                                soundPreset === p.id
                                  ? 'bg-primary/15 text-primary border-primary/40'
                                  : 'bg-background text-muted-foreground border-border hover:text-foreground'
                              }`}
                            >
                              {p.shortLabel}
                            </button>
                          ))}
                          <span className="text-muted-foreground/40 px-0.5">|</span>
                          {FOCUS_SOUND_VOLUME_OPTIONS.map(vol => {
                            const isSel = Math.abs(soundVolume - vol) < 0.12;
                            return (
                              <button
                                key={vol}
                                type="button"
                                onClick={() => setSoundVolume(vol)}
                                className={`px-1.5 py-0.5 rounded-md text-[10.5px] font-bold border transition-all ${
                                  isSel
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40'
                                    : 'bg-background text-muted-foreground border-border hover:text-foreground'
                                }`}
                              >
                                {Math.round(vol * 100)}%
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/50">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={testSound}
                          className="h-7 px-2.5 text-[11px] font-semibold gap-1.5"
                        >
                          <Bell className="h-3 w-3 text-primary" /> Testar som
                        </Button>

                        {notificationPermission === 'default' && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => void requestBrowserNotificationPermission()}
                            className="h-7 px-2.5 text-[11px] font-semibold gap-1.5 border-blue-500/40 text-blue-600 dark:text-blue-400"
                          >
                            <BellRing className="h-3 w-3" /> Ativar aviso na tela
                          </Button>
                        )}
                      </div>
                    </div>

                    {/* Aba & Proteção */}
                    <div className="p-2.5 rounded-xl bg-background/70 border border-border/60 space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-xs font-bold text-foreground">
                            Mostrar tempo no título da aba
                          </p>
                          <p className="text-[10.5px] text-muted-foreground">
                            Exibe o relógio e alerta na guia do navegador enquanto você estuda.
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={showTimerInTabTitle}
                          aria-label="Mostrar tempo no título da aba"
                          onClick={() => setShowTimerInTabTitle(!showTimerInTabTitle)}
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                            showTimerInTabTitle ? 'bg-emerald-600' : 'bg-muted-foreground/30'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                              showTimerInTabTitle ? 'translate-x-[18px]' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-3 pt-1.5 border-t border-border/50">
                        <div>
                          <p className="text-xs font-bold text-foreground">Pausar ao sair da aba</p>
                          <p className="text-[10.5px] text-muted-foreground">
                            Desligado por padrão para você estudar em PDFs e bancos de questões.
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={pauseOnTabSwitch}
                          aria-label="Pausar ao sair da aba"
                          onClick={() => setPauseOnTabSwitch(!pauseOnTabSwitch)}
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                            pauseOnTabSwitch ? 'bg-emerald-600' : 'bg-muted-foreground/30'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                              pauseOnTabSwitch ? 'translate-x-[18px]' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>

                      {pauseOnClose && (
                        <div className="flex items-center gap-1.5 pt-1.5 border-t border-border/50 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                          <span>Auto-pausa ativa ao fechar navegador ou hibernar PC</span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Coluna Direita (7 cols): Floresta 3D Viva */}
          <Card className="lg:col-span-7 border-border bg-card shadow-md overflow-hidden">
            <CardHeader className="pb-3 border-b border-border/60">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <CardTitle className="text-base font-bold flex items-center gap-2">
                    <Trees className="h-4 w-4 text-emerald-500" />
                    Sua Floresta 3D de Foco
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Cada bloco concluído planta uma árvore viva na cor da Grande Área estudada.
                  </CardDescription>
                </div>

                <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl border border-border/60 self-start sm:self-auto">
                  {[
                    { id: 'today', label: 'Hoje' },
                    { id: 'week', label: 'Semana' },
                    { id: 'month', label: 'Mês' },
                    { id: 'all', label: 'Tudo' },
                  ].map(tab => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setConfirmDeleteId(null);
                        setPeriodFilter(tab.id as ForestPeriodFilter);
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                        periodFilter === tab.id
                          ? 'bg-primary text-primary-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>
            </CardHeader>

            <CardContent className="p-4 space-y-4">
              <Forest3DScene
                sessions={periodSessions}
                maturedFromGarden={periodMaturedFromGarden}
                nurserySlots={forestGarden.slots}
                activeSlotIndex={activeSlotIndex}
                activeSlotLiveSeconds={slotLiveSeconds}
                isTimerRunningOrPaused={status !== 'idle' && !isBreak}
                areas={areas}
                onSelectSlot={selectNurserySlot}
              />

              {/* Viveiro Paralelo: 3 Plantas Simultâneas por Estágios de 25 min */}
              <div className="space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                  <p className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
                    <Sprout className="h-3.5 w-3.5 text-emerald-500" />
                    Cultivos Simultâneos no Mapa (3 plantas • 4 estágios de 25 min)
                  </p>
                  <span className="text-[11px] text-muted-foreground">
                    Escolha qualquer área (GO, Preventiva, Clínica, etc.) em cada planta
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {forestGarden.slots.map(slot => {
                    const isSelected = slot.slotIndex === activeSlotIndex;
                    const sStyle = getAreaStyle(slot.area, areas);
                    const liveSec = isSelected ? slotLiveSeconds : slot.accumulatedSeconds;
                    const prog = getNurserySlotProgress(liveSec);
                    const hasBees = Boolean(
                      clockNowMs > 0 &&
                        slot.beesActiveUntilMs &&
                        slot.beesActiveUntilMs > clockNowMs
                    );

                    return (
                      <div
                        key={slot.slotIndex}
                        role="button"
                        tabIndex={0}
                        onClick={() => selectNurserySlot(slot.slotIndex)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            selectNurserySlot(slot.slotIndex);
                          }
                        }}
                        className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                          isSelected
                            ? 'border-emerald-500/70 bg-emerald-500/10 ring-1 ring-emerald-500/30 shadow-sm'
                            : 'border-border bg-muted/25 hover:bg-muted/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-[11px] font-extrabold text-foreground flex items-center gap-1.5">
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: sStyle.primary }}
                            />
                            Planta #{slot.slotIndex + 1}
                          </span>
                          <div className="flex items-center gap-1">
                            {hasBees && (
                              <span
                                className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-700 dark:text-amber-300"
                                title="Abelhas polinizando esta planta"
                              >
                                Abelhas
                              </span>
                            )}
                            <span
                              className="text-[10px] font-bold px-1.5 py-0.5 rounded border border-border bg-card"
                              style={{ color: sStyle.primary }}
                            >
                              Estágio {prog.stageNumber}/4
                            </span>
                          </div>
                        </div>

                        <div
                          className="mt-1.5"
                          onClick={e => e.stopPropagation()}
                          onKeyDown={e => e.stopPropagation()}
                        >
                          <select
                            value={slot.area}
                            disabled={status !== 'idle' && isSelected}
                            onChange={e => setSlotArea(slot.slotIndex, e.target.value)}
                            aria-label={`Área da Planta ${slot.slotIndex + 1}`}
                            className="w-full h-7 rounded-lg border border-border bg-background px-2 text-[11px] font-bold text-foreground disabled:opacity-60"
                          >
                            {areas.map(a => (
                              <option key={a.id} value={a.name}>
                                {a.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        {slot.subjectName && (
                          <p className="text-[10px] text-muted-foreground truncate mt-1">
                            {slot.subjectName}
                          </p>
                        )}

                        {/* 4 Barrinhas de Estágio (25 min cada) */}
                        <div className="grid grid-cols-4 gap-1 mt-2">
                          {[0, 1, 2, 3].map(seg => {
                            const segStart = seg * STAGE_BLOCK_SECONDS;
                            const segFill = Math.max(
                              0,
                              Math.min(1, (liveSec - segStart) / STAGE_BLOCK_SECONDS)
                            );
                            return (
                              <div
                                key={seg}
                                className="h-1.5 rounded-full bg-muted overflow-hidden"
                              >
                                <div
                                  className="h-full rounded-full transition-all"
                                  style={{
                                    width: `${Math.round(segFill * 100)}%`,
                                    backgroundColor: sStyle.primary,
                                  }}
                                />
                              </div>
                            );
                          })}
                        </div>

                        <p className="text-[10px] text-muted-foreground mt-1.5 tabular-nums">
                          {Math.round(liveSec / 60)}/100 min • faltam{' '}
                          {Math.ceil(prog.remainingToNextStageSec / 60)} min p/ próx. estágio
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Boosts por Questões Resolvidas (Água / Adubo / Abelhas) */}
              <div className="p-3.5 rounded-xl border border-border bg-muted/20 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                  <p className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                    Nutrição pelas suas Questões ({stats.totalQuestions.toLocaleString('pt-BR')} questões feitas)
                  </p>
                  <span className="text-[10.5px] text-muted-foreground">
                    Aplica no <strong>Canteiro #{activeSlotIndex + 1}</strong> (Abelhas acelera os 3!)
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      {
                        type: 'water' as ForestBoostType,
                        icon: Droplets,
                        accent: 'text-sky-600 dark:text-sky-400 bg-sky-500/15 border-sky-500/30',
                      },
                      {
                        type: 'fertilizer' as ForestBoostType,
                        icon: Flower2,
                        accent:
                          'text-emerald-600 dark:text-emerald-400 bg-emerald-500/15 border-emerald-500/30',
                      },
                      {
                        type: 'bees' as ForestBoostType,
                        icon: Sparkles,
                        accent:
                          'text-amber-600 dark:text-amber-400 bg-amber-500/15 border-amber-500/30',
                      },
                    ] as const
                  ).map(item => {
                    const cfg = BOOST_CONFIG[item.type];
                    const avail = boostWallet.available[item.type];
                    const nextQ = boostWallet.nextInQuestions[item.type];
                    const Icon = item.icon;

                    return (
                      <div
                        key={item.type}
                        className="p-2.5 rounded-xl border border-border bg-card flex flex-col justify-between gap-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className={`p-1.5 rounded-lg border shrink-0 ${item.accent}`}>
                              <Icon className="h-3.5 w-3.5" />
                            </div>
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-foreground truncate">
                                {cfg.label}
                              </p>
                              <p className="text-[10px] text-muted-foreground leading-tight">
                                {cfg.effectDesc}
                              </p>
                            </div>
                          </div>
                          <Badge
                            variant="outline"
                            className="text-[10px] font-extrabold shrink-0 tabular-nums"
                          >
                            {avail}x
                          </Badge>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] text-muted-foreground">
                            +1 a cada {cfg.questionsRequired} Qs (falta {nextQ})
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            disabled={avail <= 0}
                            onClick={() => void applyBoost(item.type, activeSlotIndex)}
                            className="h-7 px-2.5 text-[11px] font-bold"
                          >
                            Aplicar
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Legenda de Cores por Grande Área */}
              <div className="flex flex-wrap items-center gap-2">
                {areas.map(a => (
                  <span
                    key={a.id}
                    className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border border-border bg-muted/30 text-foreground"
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: a.color }}
                    />
                    {a.name}
                  </span>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Distribuição de Horas + Histórico */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Distribuição por Grande Área */}
          <Card className="lg:col-span-5 border-border bg-card shadow-sm">
            <CardHeader className="pb-3 border-b border-border/60">
              <CardTitle className="text-sm font-bold flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-primary" />
                Horas por Grande Área (Período Selecionado)
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 space-y-3">
              {areaBreakdown.length === 0 ? (
                <p className="text-xs text-muted-foreground italic py-6 text-center">
                  Nenhuma sessão registrada neste período ainda. Inicie o cronômetro para começar!
                </p>
              ) : (
                areaBreakdown.map(item => {
                  const style = getAreaStyle(item.area, areas);
                  return (
                    <div key={item.area} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-foreground flex items-center gap-1.5">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: style.primary }}
                          />
                          {item.area}
                        </span>
                        <span className="font-mono font-semibold text-muted-foreground">
                          {formatDurationCompact(item.seconds)} • {item.trees}🌳 ({item.pct}%)
                        </span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-muted overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(4, item.pct)}%`,
                            backgroundColor: style.primary,
                          }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          {/* Histórico de Sessões */}
          <Card className="lg:col-span-7 border-border bg-card shadow-sm">
            <CardHeader className="pb-3 border-b border-border/60">
              <CardTitle className="text-sm font-bold flex items-center gap-2">
                <Clock className="h-4 w-4 text-primary" />
                Histórico de Sessões ({periodSessions.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4">
              {periodSessions.length === 0 ? (
                <p className="text-xs text-muted-foreground italic py-6 text-center">
                  Suas sessões concluídas no Pomodoro ou Cronômetro Livre aparecerão aqui automaticamente.
                </p>
              ) : (
                <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1 scrollbar-thin">
                  {periodSessions.map(sess => {
                    const style = getAreaStyle(sess.area, areas);
                    const isWithered = sess.status === 'withered';

                    return (
                      <div
                        key={sess.id}
                        className="p-3 rounded-xl border border-border/80 bg-muted/20 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center flex-wrap gap-1.5">
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${style.bg} ${style.text} ${style.border}`}
                            >
                              {sess.area}
                            </span>
                            <Badge variant="outline" className="text-[10px] font-semibold">
                              {sess.mode === 'pomodoro' ? 'Pomodoro' : 'Cronômetro'}
                            </Badge>
                            {isWithered ? (
                              <Badge
                                variant="outline"
                                className="text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                              >
                                Galho seco (interrompido)
                              </Badge>
                            ) : sess.trees_earned > 0 ? (
                              <Badge
                                variant="outline"
                                className="text-[10px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                              >
                                +{sess.trees_earned} {sess.trees_earned === 1 ? 'árvore' : 'árvores'}
                              </Badge>
                            ) : null}
                          </div>

                          <p className="text-xs font-semibold text-foreground truncate">
                            {sess.subject_name || 'Estudo Geral da Grande Área'}
                          </p>
                          <p className="text-[10.5px] text-muted-foreground">
                            {formatDateBR(sess.session_date)} • Duração: {formatDurationCompact(sess.duration_seconds)}
                          </p>
                        </div>

                        {confirmDeleteId === sess.id ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              onClick={() => {
                                setConfirmDeleteId(null);
                                void deleteStudySession(sess.id);
                              }}
                              className="h-7 px-2 text-[11px] font-bold"
                            >
                              Confirmar?
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setConfirmDeleteId(null)}
                              className="h-7 px-2 text-[11px] font-semibold text-muted-foreground"
                            >
                              Cancelar
                            </Button>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            onClick={() => setConfirmDeleteId(sess.id)}
                            className="h-8 w-8 text-muted-foreground hover:text-destructive shrink-0"
                            title="Excluir sessão do histórico"
                            aria-label="Excluir sessão do histórico"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </AppLayout>
  );
}
