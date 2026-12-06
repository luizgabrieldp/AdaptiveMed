'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AppLayout } from '@/components/layout/app-layout';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { useData } from '@/lib/store/data-context';
import { useFocusTimer } from '@/components/focus/focus-timer-context';
import { PlanTopicModal } from '@/components/diary/plan-topic-modal';
import { BANCAS_SEO } from '@/lib/seo/bancas';
import {
  RADAR_CONFIG_EVENT,
  RADAR_SPECIALTIES,
  RadarConfig,
  RoiLeverItem,
  computeBancaApprovalProjection,
  computeRoiLevers,
  estimateTopicMemoryStates,
  getDefaultExamDate,
  matchTopicByName,
  readRadarConfig,
  resolveUserAreaName,
  saveRadarConfig,
  simulateWhatIfScore,
} from '@/lib/approval-radar';
import { getTodayDateString } from '@/lib/spaced-repetition';
import { getAreaStyle } from '@/types/database';
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
  Legend,
} from 'recharts';
import {
  Radar,
  Target,
  TrendingUp,
  Flame,
  CalendarPlus,
  Timer,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Plus,
  X,
  RotateCcw,
  ShieldAlert,
  BookOpen,
  Check,
  Download,
  ArrowUpRight,
} from 'lucide-react';

export default function RadarAprovacaoPage() {
  const {
    profile,
    areas,
    topics,
    reviews,
    mockExams,
    institutionExams,
    prevalentTopics,
    errorLogs,
    addPrevalentTopic,
  } = useData();
  const { focusOnTopic } = useFocusTimer();

  const [config, setConfig] = useState<RadarConfig>(() => readRadarConfig(profile));
  const [selectedLeverIds, setSelectedLeverIds] = useState<string[]>([]);
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [planTarget, setPlanTarget] = useState<{ area: string; subject: string } | null>(null);
  const [isImportingTrack, setIsImportingTrack] = useState(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);
  const [cutoffInput, setCutoffInput] = useState<string>('');

  useEffect(() => {
    const sync = () => setConfig(readRadarConfig(profile));
    sync();
    window.addEventListener(RADAR_CONFIG_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(RADAR_CONFIG_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, [profile]);

  const updateConfig = (updater: (prev: RadarConfig) => RadarConfig) => {
    setConfig(prev => {
      const next = updater(prev);
      saveRadarConfig(next);
      return next;
    });
  };

  const todayStr = useMemo(() => getTodayDateString(), []);
  const examDate =
    config.examDateOverride || getDefaultExamDate(profile?.target_year, todayStr);
  const specialty =
    config.specialtyOverride || profile?.target_specialty || 'Clínica Médica';

  const specialtyOptions = useMemo(() => {
    const list = [...RADAR_SPECIALTIES];
    if (specialty && !list.some(s => s.toLowerCase() === specialty.toLowerCase())) {
      list.unshift(specialty);
    }
    return list;
  }, [specialty]);

  const memoryStates = useMemo(
    () =>
      estimateTopicMemoryStates({
        topics,
        reviews,
        errorLogs,
        examDate,
        todayDate: todayStr,
      }),
    [topics, reviews, errorLogs, examDate, todayStr]
  );

  const primaryProjection = useMemo(
    () =>
      computeBancaApprovalProjection({
        bancaSlug: config.selectedBancaSlug,
        specialty,
        examDate,
        customCutoff: config.customCutoffs[config.selectedBancaSlug],
        profileFallbackCutoff: profile?.target_cutoff_percentage,
        topics,
        reviews,
        mockExams,
        institutionExams,
        prevalentTopics,
        errorLogs,
        memoryStates,
        todayDate: todayStr,
      }),
    [
      config.selectedBancaSlug,
      config.customCutoffs,
      specialty,
      examDate,
      profile?.target_cutoff_percentage,
      topics,
      reviews,
      mockExams,
      institutionExams,
      prevalentTopics,
      errorLogs,
      memoryStates,
      todayStr,
    ]
  );

  useEffect(() => {
    setCutoffInput(String(primaryProjection.cutoff));
  }, [primaryProjection.cutoff, config.selectedBancaSlug]);

  useEffect(() => {
    setSelectedLeverIds([]);
    setImportFeedback(null);
  }, [config.selectedBancaSlug]);

  const comparedProjections = useMemo(() => {
    const uniqueSlugs = Array.from(
      new Set([config.selectedBancaSlug, ...config.comparedBancaSlugs])
    ).slice(0, 4);
    return uniqueSlugs.map(slug =>
      computeBancaApprovalProjection({
        bancaSlug: slug,
        specialty,
        examDate,
        customCutoff: config.customCutoffs[slug],
        profileFallbackCutoff: profile?.target_cutoff_percentage,
        topics,
        reviews,
        mockExams,
        institutionExams,
        prevalentTopics,
        errorLogs,
        memoryStates,
        todayDate: todayStr,
      })
    );
  }, [
    config.selectedBancaSlug,
    config.comparedBancaSlugs,
    config.customCutoffs,
    specialty,
    examDate,
    profile?.target_cutoff_percentage,
    topics,
    reviews,
    mockExams,
    institutionExams,
    prevalentTopics,
    errorLogs,
    memoryStates,
    todayStr,
  ]);

  const roiLevers = useMemo(
    () =>
      computeRoiLevers({
        bancaSlug: config.selectedBancaSlug,
        memoryStates,
        prevalentTopics,
        topTopicStatuses: primaryProjection.topTopicStatuses,
        limit: 8,
      }),
    [config.selectedBancaSlug, memoryStates, prevalentTopics, primaryProjection.topTopicStatuses]
  );

  const selectedLevers = useMemo(
    () => roiLevers.filter(l => selectedLeverIds.includes(l.id)),
    [roiLevers, selectedLeverIds]
  );

  const whatIf = useMemo(
    () =>
      simulateWhatIfScore(
        primaryProjection.projectedToday,
        primaryProjection.cutoff,
        selectedLevers
      ),
    [primaryProjection.projectedToday, primaryProjection.cutoff, selectedLevers]
  );

  const missingTrackTopics = useMemo(
    () =>
      primaryProjection.topTopicStatuses.filter(t => t.status === 'nao_estudado'),
    [primaryProjection.topTopicStatuses]
  );

  const addableCompareBancas = useMemo(
    () =>
      BANCAS_SEO.filter(
        b =>
          b.slug !== config.selectedBancaSlug &&
          !config.comparedBancaSlugs.includes(b.slug)
      ),
    [config.selectedBancaSlug, config.comparedBancaSlugs]
  );

  const handleToggleLever = (id: string) => {
    setSelectedLeverIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  const handleApplyCutoffInput = (raw: string) => {
    setCutoffInput(raw);
    const val = parseFloat(raw.replace(',', '.'));
    if (!isNaN(val) && val >= 50 && val <= 98) {
      updateConfig(prev => ({
        ...prev,
        customCutoffs: {
          ...prev.customCutoffs,
          [prev.selectedBancaSlug]: Math.round(val * 10) / 10,
        },
      }));
    }
  };

  const handleResetCutoff = () => {
    updateConfig(prev => {
      const nextCutoffs = { ...prev.customCutoffs };
      delete nextCutoffs[prev.selectedBancaSlug];
      return { ...prev, customCutoffs: nextCutoffs };
    });
  };

  const handleImportBancaTrack = async () => {
    if (isImportingTrack || missingTrackTopics.length === 0) return;
    setIsImportingTrack(true);
    setImportFeedback(null);
    let importedCount = 0;

    try {
      let nextRank =
        prevalentTopics.reduce((max, p) => Math.max(max, p.rank_order || 0), 0) + 1;

      for (const item of missingTrackTopics) {
        const alreadyExists = prevalentTopics.some(p =>
          matchTopicByName(p.subject_name, item.topic)
        );
        if (alreadyExists) continue;

        const targetArea = resolveUserAreaName(item.area, areas);
        await addPrevalentTopic({
          area: targetArea,
          subject_name: item.topic,
          prevalence_level: item.incidence === 'Muito Alta' ? 'ALTA' : 'MEDIA',
          rank_order: nextRank++,
          banca: primaryProjection.banca.shortName,
          frequency_notes: item.rationale,
        });
        importedCount++;
      }

      setImportFeedback(
        importedCount > 0
          ? `${importedCount} ${
              importedCount === 1 ? 'tema importado' : 'temas importados'
            } da ${primaryProjection.banca.shortName} para sua lista de Assuntos Prevalentes!`
          : 'Todos os temas principais desta banca já estavam cadastrados.'
      );
    } catch {
      setImportFeedback('Erro ao importar temas para Prevalência. Tente novamente.');
    } finally {
      setIsImportingTrack(false);
    }
  };

  const handleScheduleLever = (lever: RoiLeverItem) => {
    setPlanTarget({
      area: resolveUserAreaName(lever.canonicalArea, areas),
      subject: lever.subjectName,
    });
    setPlanModalOpen(true);
  };

  const zoneMeta =
    primaryProjection.statusZone === 'aprovacao'
      ? {
          label: 'Na zona de aprovação',
          badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
        }
      : primaryProjection.statusZone === 'zona_corte'
      ? {
          label: 'Perto da nota de corte',
          badge: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/35',
        }
      : primaryProjection.statusZone === 'atencao'
      ? {
          label: 'Em construção competitiva',
          badge: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
        }
      : {
          label: 'Abaixo do corte — foco urgente',
          badge: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
        };

  return (
    <AppLayout>
      <div className="space-y-6">
        {/* Cabeçalho + Switch Reta Final */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
                Radar de Aprovação &amp; GPS de ROI
              </h1>
              <div className="p-1.5 rounded-lg bg-primary/15 text-primary">
                <Radar className="h-5 w-5" />
              </div>
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-1">
              Nota projetada no Dia D cruzando retenção FSRS-6, simulados e matriz de prevalência oficial de cada banca.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl border border-border bg-card shadow-sm">
              <ShieldAlert
                className={`h-4 w-4 shrink-0 ${
                  config.triageModeEnabled ? 'text-rose-500' : 'text-muted-foreground'
                }`}
              />
              <div>
                <p className="text-xs font-bold text-foreground leading-none">
                  Modo Reta Final (Triage)
                </p>
                <p className="text-[10px] text-muted-foreground mt-0.5">
                  Reordena a fila do Diário por ROI da banca
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={config.triageModeEnabled}
                aria-label="Ativar Modo Reta Final no Diário"
                onClick={() =>
                  updateConfig(prev => ({
                    ...prev,
                    triageModeEnabled: !prev.triageModeEnabled,
                  }))
                }
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  config.triageModeEnabled ? 'bg-rose-600' : 'bg-muted-foreground/30'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                    config.triageModeEnabled ? 'translate-x-[18px]' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <Link href="/diario">
              <Button variant="outline" size="sm" className="h-10 text-xs font-bold gap-1.5">
                <BookOpen className="h-3.5 w-3.5" /> Abrir Diário
              </Button>
            </Link>
          </div>
        </div>

        {/* Barra de Parâmetros do Radar */}
        <Card className="border-border bg-card shadow-sm">
          <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Banca Principal
              </label>
              <select
                value={config.selectedBancaSlug}
                onChange={e =>
                  updateConfig(prev => ({
                    ...prev,
                    selectedBancaSlug: e.target.value,
                    comparedBancaSlugs: prev.comparedBancaSlugs.includes(e.target.value)
                      ? prev.comparedBancaSlugs
                      : [e.target.value, ...prev.comparedBancaSlugs].slice(0, 4),
                  }))
                }
                className="w-full h-9 rounded-xl border border-border bg-background px-3 text-xs font-bold text-foreground"
              >
                {BANCAS_SEO.map(b => (
                  <option key={b.slug} value={b.slug}>
                    {b.shortName} — {b.stateOrScope.split('(')[0].trim()}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Especialidade Alvo
              </label>
              <select
                value={specialty}
                onChange={e =>
                  updateConfig(prev => ({
                    ...prev,
                    specialtyOverride: e.target.value,
                  }))
                }
                className="w-full h-9 rounded-xl border border-border bg-background px-3 text-xs font-semibold text-foreground"
              >
                {specialtyOptions.map(sp => (
                  <option key={sp} value={sp}>
                    {sp}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Data Estimada da Prova
              </label>
              <Input
                type="date"
                value={examDate}
                min={todayStr}
                onChange={e =>
                  e.target.value &&
                  updateConfig(prev => ({ ...prev, examDateOverride: e.target.value }))
                }
                className="h-9 text-xs"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  Nota de Corte (%)
                </label>
                {primaryProjection.isCustomCutoff && (
                  <button
                    type="button"
                    onClick={handleResetCutoff}
                    className="inline-flex items-center gap-1 text-[10px] font-bold text-primary hover:underline"
                  >
                    <RotateCcw className="h-2.5 w-2.5" /> Restaurar ref.
                  </button>
                )}
              </div>
              <Input
                type="number"
                step={0.5}
                min={50}
                max={98}
                value={cutoffInput}
                onChange={e => handleApplyCutoffInput(e.target.value)}
                onBlur={() => setCutoffInput(String(primaryProjection.cutoff))}
                className="h-9 text-xs font-mono font-bold"
              />
            </div>
          </CardContent>
        </Card>

        {/* Hero Preditivo + Comparador Multi-Banca */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
          {/* Card Principal */}
          <Card className="xl:col-span-5 border-border bg-gradient-to-br from-card via-card to-primary/5 shadow-md flex flex-col justify-between">
            <CardHeader className="pb-3 border-b border-border/60">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <CardTitle className="text-base font-extrabold flex items-center gap-2">
                  <Target className="h-4 w-4 text-primary" />
                  {primaryProjection.banca.shortName} • {primaryProjection.specialty}
                </CardTitle>
                <Badge variant="outline" className={`text-[10px] font-bold ${zoneMeta.badge}`}>
                  {zoneMeta.label}
                </Badge>
              </div>
              <CardDescription className="text-xs">
                {primaryProjection.cutoffSourceLabel}
              </CardDescription>
            </CardHeader>

            <CardContent className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-2xl border border-border bg-background/70 space-y-1">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground">
                    Se a prova fosse hoje
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-3xl font-black text-foreground tabular-nums">
                      {primaryProjection.projectedToday.toFixed(1)}%
                    </span>
                    <span className="text-xs font-semibold text-muted-foreground tabular-nums">
                      ± {primaryProjection.confidenceMargin.toFixed(1)}%
                    </span>
                  </div>
                  <p
                    className={`text-[11px] font-bold tabular-nums ${
                      primaryProjection.gapToCutoff >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {primaryProjection.gapToCutoff >= 0
                      ? `+${primaryProjection.gapToCutoff.toFixed(1)} pts acima do corte`
                      : `${primaryProjection.gapToCutoff.toFixed(1)} pts até o corte (${primaryProjection.cutoff.toFixed(1)}%)`}
                  </p>
                </div>

                <div className="p-3.5 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 space-y-1">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                    Dia D mantendo FSRS-6
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-3xl font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                      {primaryProjection.projectedAtExamWithFsrs.toFixed(1)}%
                    </span>
                  </div>
                  <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 tabular-nums">
                    Se parar de revisar: {primaryProjection.projectedAtExamNoReview.toFixed(1)}%
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2.5 rounded-xl border border-border/70 bg-muted/25">
                  <p className="text-[10px] font-semibold text-muted-foreground">Faltam p/ Prova</p>
                  <p className="text-sm font-black text-foreground tabular-nums">
                    {primaryProjection.daysToExam} dias
                  </p>
                </div>
                <div className="p-2.5 rounded-xl border border-border/70 bg-muted/25">
                  <p className="text-[10px] font-semibold text-muted-foreground">Temas Quentes</p>
                  <p className="text-sm font-black text-foreground tabular-nums">
                    {primaryProjection.studiedHighYieldCount}/{primaryProjection.totalHighYieldCount} (
                    {primaryProjection.highYieldCoveragePct}%)
                  </p>
                </div>
                <div className="p-2.5 rounded-xl border border-border/70 bg-muted/25">
                  <p className="text-[10px] font-semibold text-muted-foreground">Simulados/Provas</p>
                  <p className="text-sm font-black text-foreground tabular-nums">
                    {primaryProjection.mockAverage !== null
                      ? `${primaryProjection.mockAverage.toFixed(1)}% (${primaryProjection.mockCount})`
                      : 'Nenhum ainda'}
                  </p>
                </div>
              </div>

              <div className="p-3 rounded-xl border border-border/60 bg-muted/30 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-muted-foreground">
                  Confiança estatística:{' '}
                  <strong className="text-foreground capitalize">
                    {primaryProjection.confidenceLevel}
                  </strong>{' '}
                  ({primaryProjection.studiedTopicsCount} assuntos + {primaryProjection.mockCount}{' '}
                  simulados/provas)
                </span>
              </div>
            </CardContent>
          </Card>

          {/* Comparador Multi-Banca */}
          <Card className="xl:col-span-7 border-border bg-card shadow-sm flex flex-col">
            <CardHeader className="pb-3 border-b border-border/60 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <CardTitle className="text-base font-bold flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-primary" />
                  Comparador Multi-Banca Lado a Lado
                </CardTitle>
                <CardDescription className="text-xs">
                  Veja sua projeção simultânea em até 4 bancas com os pesos reais de cada prova. Clique em um card para focar nele.
                </CardDescription>
              </div>

              {comparedProjections.length < 4 && addableCompareBancas.length > 0 && (
                <select
                  value=""
                  onChange={e => {
                    const slug = e.target.value;
                    if (!slug) return;
                    updateConfig(prev => ({
                      ...prev,
                      comparedBancaSlugs: Array.from(
                        new Set([...prev.comparedBancaSlugs, slug])
                      ).slice(0, 4),
                    }));
                  }}
                  aria-label="Adicionar banca ao comparador"
                  className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs font-semibold text-foreground"
                >
                  <option value="">+ Comparar banca</option>
                  {addableCompareBancas.map(b => (
                    <option key={b.slug} value={b.slug}>
                      {b.shortName}
                    </option>
                  ))}
                </select>
              )}
            </CardHeader>

            <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
              {comparedProjections.map(proj => {
                const isPrimary = proj.banca.slug === config.selectedBancaSlug;
                const fillRatio = Math.max(
                  8,
                  Math.min(100, Math.round((proj.projectedToday / Math.max(1, proj.cutoff)) * 100))
                );
                return (
                  <div
                    key={proj.banca.slug}
                    onClick={() =>
                      updateConfig(prev => ({ ...prev, selectedBancaSlug: proj.banca.slug }))
                    }
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between gap-2.5 ${
                      isPrimary
                        ? 'border-primary bg-primary/10 ring-1 ring-primary/30 shadow-sm'
                        : 'border-border bg-muted/20 hover:bg-muted/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-extrabold text-foreground">
                            {proj.banca.shortName}
                          </span>
                          {isPrimary && (
                            <Badge variant="outline" className="text-[9.5px] font-bold bg-primary/15 text-primary border-primary/30">
                              Principal
                            </Badge>
                          )}
                        </div>
                        <p className="text-[10.5px] text-muted-foreground">
                          Corte: {proj.cutoff.toFixed(1)}% • Cobertura: {proj.highYieldCoveragePct}%
                        </p>
                      </div>

                      {!isPrimary && comparedProjections.length > 1 && (
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            updateConfig(prev => ({
                              ...prev,
                              comparedBancaSlugs: prev.comparedBancaSlugs.filter(
                                s => s !== proj.banca.slug
                              ),
                            }));
                          }}
                          className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
                          aria-label={`Remover ${proj.banca.shortName} do comparador`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-2xl font-black text-foreground tabular-nums">
                          {proj.projectedToday.toFixed(1)}%
                        </span>
                        <span
                          className={`text-xs font-extrabold tabular-nums ${
                            proj.gapToCutoff >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {proj.gapToCutoff >= 0
                            ? `+${proj.gapToCutoff.toFixed(1)} pts`
                            : `${proj.gapToCutoff.toFixed(1)} pts`}
                        </span>
                      </div>

                      <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            proj.gapToCutoff >= 0 ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                          style={{ width: `${fillRatio}%` }}
                        />
                      </div>

                      <p className="text-[10px] text-muted-foreground">
                        Dia D c/ FSRS-6:{' '}
                        <strong className="text-emerald-600 dark:text-emerald-400">
                          {proj.projectedAtExamWithFsrs.toFixed(1)}%
                        </strong>
                      </p>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </div>

        {/* Gráfico "Hoje vs Dia da Prova" + Breakdown por Grande Área */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          <Card className="xl:col-span-7 border-border bg-card shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-emerald-500" />
                Projeção: Hoje até o Dia da Prova ({primaryProjection.banca.shortName})
              </CardTitle>
              <CardDescription className="text-xs">
                Comparação entre manter a cadência adaptativa FSRS-6 versus abandonar revisões até a data do exame.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-4">
              <div className="h-[290px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={primaryProjection.trajectoryPoints}
                    margin={{ top: 10, right: 16, left: -12, bottom: 0 }}
                  >
                    <defs>
                      <linearGradient id="radarFsrsGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.28} />
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.18} />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                    <YAxis domain={[40, 100]} tick={{ fontSize: 11 }} unit="%" />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'hsl(var(--card))',
                        borderColor: 'hsl(var(--border))',
                        borderRadius: '0.75rem',
                        fontSize: '12px',
                      }}
                      formatter={(value: unknown, name: string) => [
                        `${Number(value).toFixed(1)}%`,
                        name === 'comFsrs'
                          ? 'Mantendo FSRS-6'
                          : name === 'semRevisao'
                          ? 'Se parar de revisar'
                          : 'Nota de Corte',
                      ]}
                    />
                    <Legend
                      formatter={(value: string) =>
                        value === 'comFsrs'
                          ? 'Mantendo FSRS-6'
                          : value === 'semRevisao'
                          ? 'Se parar de revisar'
                          : 'Nota de Corte'
                      }
                      wrapperStyle={{ fontSize: '11px' }}
                    />
                    <ReferenceLine
                      y={primaryProjection.cutoff}
                      stroke="#3b82f6"
                      strokeDasharray="5 4"
                      strokeWidth={2}
                      label={{
                        value: `Corte ${primaryProjection.cutoff.toFixed(1)}%`,
                        position: 'insideTopRight',
                        fill: '#3b82f6',
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="comFsrs"
                      stroke="#10b981"
                      strokeWidth={2.5}
                      fill="url(#radarFsrsGrad)"
                    />
                    <Line
                      type="monotone"
                      dataKey="semRevisao"
                      stroke="#f43f5e"
                      strokeDasharray="4 4"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>

          {/* Breakdown Ponderado pelas 5 Grandes Áreas da Banca */}
          <Card className="xl:col-span-5 border-border bg-card shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-base font-bold">
                Peso Oficial &amp; Retenção por Grande Área
              </CardTitle>
              <CardDescription className="text-xs">
                Contribuição real de cada área para sua nota na {primaryProjection.banca.shortName}.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-4 space-y-3">
              {primaryProjection.areaProjections.map(ap => {
                const st = getAreaStyle(ap.area, areas);
                return (
                  <div
                    key={ap.area}
                    className="p-2.5 rounded-xl border border-border/70 bg-muted/20 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-foreground flex items-center gap-1.5 truncate">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: st.primary }}
                        />
                        {ap.area}
                      </span>
                      <span className="text-[11px] font-bold text-muted-foreground shrink-0 tabular-nums">
                        Peso {ap.bancaWeightPct}% • Hoje {ap.scoreToday.toFixed(0)}%
                      </span>
                    </div>

                    <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.max(5, Math.min(100, ap.scoreToday))}%`,
                          backgroundColor: st.primary,
                        }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[10.5px] text-muted-foreground tabular-nums">
                      <span>
                        Entrega hoje: <strong className="text-foreground">{ap.pointsToday.toFixed(1)}</strong>{' '}
                        / {ap.bancaWeightPct} pts
                      </span>
                      <span>
                        Quentes: {ap.studiedHighYieldCount}/{ap.totalHighYieldCount}
                        {ap.pendingErrorsCount > 0 ? ` • ${ap.pendingErrorsCount} erro(s)` : ''}
                      </span>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </div>

        {/* GPS de ROI & Simulador Interativo "E se?" */}
        <Card className="border-border bg-card shadow-md">
          <CardHeader className="pb-3 border-b border-border/60">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
              <div>
                <CardTitle className="text-base font-bold flex items-center gap-2">
                  <Flame className="h-4 w-4 text-amber-500" />
                  GPS de ROI &amp; Simulador &ldquo;E se?&rdquo; ({primaryProjection.banca.shortName})
                </CardTitle>
                <CardDescription className="text-xs">
                  Marque os temas abaixo para simular quanto sua nota sobe por hora investida e dispare estudo ou agendamento em 1 clique.
                </CardDescription>
              </div>

              {selectedLevers.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedLeverIds([])}
                  className="text-xs font-semibold self-start md:self-auto"
                >
                  Limpar seleção ({selectedLevers.length})
                </Button>
              )}
            </div>
          </CardHeader>

          <CardContent className="p-4 space-y-4">
            {/* Banner Dinâmico do Simulador "E se?" */}
            <div
              className={`p-3.5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                selectedLevers.length === 0
                  ? 'border-border/70 bg-muted/25'
                  : whatIf.crossesCutoff
                  ? 'border-emerald-500/40 bg-emerald-500/10'
                  : 'border-primary/35 bg-primary/10'
              }`}
            >
              {selectedLevers.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Selecione uma ou mais alavancas abaixo para simular quantos pontos reais você ganha na{' '}
                  <strong className="text-foreground">{primaryProjection.banca.shortName}</strong>.
                </p>
              ) : (
                <>
                  <div className="space-y-0.5">
                    <p className="text-xs sm:text-sm font-extrabold text-foreground tabular-nums">
                      Simulação:{' '}
                      <span className="text-muted-foreground">
                        {primaryProjection.projectedToday.toFixed(1)}%
                      </span>{' '}
                      →{' '}
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {whatIf.simulatedScore.toFixed(1)}%
                      </span>{' '}
                      <span className="text-emerald-600 dark:text-emerald-400">
                        (+{whatIf.totalGainPoints.toFixed(1)} pts)
                      </span>{' '}
                      em ~{whatIf.totalHours.toFixed(1)}h estimadas
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Baseado nos pesos da {primaryProjection.banca.shortName} com retorno decrescente próximo ao teto.
                    </p>
                  </div>

                  <Badge
                    variant="outline"
                    className={`text-xs font-extrabold shrink-0 ${
                      whatIf.crossesCutoff
                        ? 'bg-emerald-600 text-white border-emerald-500'
                        : 'bg-background text-foreground border-border'
                    }`}
                  >
                    {whatIf.crossesCutoff
                      ? `Cruza a nota de corte (+${whatIf.newGapToCutoff.toFixed(1)} pts)!`
                      : `Faltam ${Math.abs(whatIf.newGapToCutoff).toFixed(1)} pts para o corte`}
                  </Badge>
                </>
              )}
            </div>

            {roiLevers.length === 0 ? (
              <div className="py-8 text-center text-xs text-emerald-600 dark:text-emerald-400 font-semibold">
                Excelente! Você já cobriu os temas quentes e está com retenção alta na {primaryProjection.banca.shortName}.
              </div>
            ) : (
              <div className="space-y-2.5">
                {roiLevers.map(lever => {
                  const isChecked = selectedLeverIds.includes(lever.id);
                  const st = getAreaStyle(lever.canonicalArea, areas);
                  const resolvedArea = resolveUserAreaName(lever.canonicalArea, areas);

                  return (
                    <div
                      key={lever.id}
                      onClick={() => handleToggleLever(lever.id)}
                      className={`p-3 rounded-xl border transition-all cursor-pointer flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                        isChecked
                          ? 'border-emerald-500/60 bg-emerald-500/10'
                          : 'border-border/80 bg-muted/20 hover:bg-muted/40'
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div
                          className={`mt-0.5 h-5 w-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                            isChecked
                              ? 'bg-emerald-600 border-emerald-600 text-white'
                              : 'border-border bg-background'
                          }`}
                        >
                          {isChecked && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                        </div>

                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center flex-wrap gap-1.5">
                            <span
                              className={`text-[9.5px] font-bold px-1.5 py-0.5 rounded border ${st.bg} ${st.text} ${st.border}`}
                            >
                              {lever.canonicalArea} ({lever.areaWeightPct}%)
                            </span>
                            <Badge
                              variant="outline"
                              className={`text-[9.5px] font-bold ${
                                lever.kind === 'review_weak'
                                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35'
                                  : 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/35'
                              }`}
                            >
                              {lever.kind === 'review_weak'
                                ? 'Revisar / Corrigir'
                                : 'Tema Quente Novo'}
                            </Badge>
                            {lever.incidence !== 'Geral' && (
                              <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400">
                                Incidência {lever.incidence}
                              </span>
                            )}
                          </div>

                          <p className="text-xs sm:text-sm font-bold text-foreground">
                            {lever.subjectName}
                          </p>
                          <p className="text-[11px] text-muted-foreground">{lever.reason}</p>
                        </div>
                      </div>

                      <div
                        className="flex flex-wrap items-center gap-2 shrink-0 pl-8 lg:pl-0"
                        onClick={e => e.stopPropagation()}
                      >
                        <div className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-right">
                          <p className="text-xs font-black text-emerald-700 dark:text-emerald-300 tabular-nums leading-none">
                            +{lever.estimatedGainPoints.toFixed(1)} pts
                          </p>
                          <p className="text-[9.5px] text-muted-foreground tabular-nums mt-0.5">
                            ~{lever.estimatedHours}h ({lever.roiPointsPerHour.toFixed(1)} pts/h)
                          </p>
                        </div>

                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => handleScheduleLever(lever)}
                          className="h-8 text-xs font-bold gap-1"
                        >
                          <CalendarPlus className="h-3.5 w-3.5" /> Agendar
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          onClick={() => focusOnTopic(resolvedArea, lever.topicId, true)}
                          className="h-8 text-xs font-bold gap-1 bg-emerald-600 hover:bg-emerald-500 text-white"
                        >
                          <Timer className="h-3.5 w-3.5" /> Focar agora
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Trilha Oficial de Prevalência da Banca */}
        <Card className="border-border bg-card shadow-sm">
          <CardHeader className="pb-3 border-b border-border/60">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <CardTitle className="text-base font-bold flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  Mapa de Cobertura Oficial — {primaryProjection.banca.shortName}
                </CardTitle>
                <CardDescription className="text-xs">
                  Temas de alta incidência histórica na banca e status atual no seu histórico.
                </CardDescription>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={missingTrackTopics.length === 0 || isImportingTrack}
                  onClick={() => void handleImportBancaTrack()}
                  className="text-xs font-bold gap-1.5"
                >
                  <Download className="h-3.5 w-3.5" />
                  {missingTrackTopics.length > 0
                    ? `Importar ${missingTrackTopics.length} faltantes p/ Prevalência`
                    : 'Trilha 100% importada'}
                </Button>

                <Link href="/prevalencia">
                  <Button type="button" size="sm" variant="outline" className="text-xs font-semibold gap-1">
                    Ver Prevalência <ArrowUpRight className="h-3.5 w-3.5" />
                  </Button>
                </Link>
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-4 space-y-3">
            {importFeedback && (
              <div className="p-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{importFeedback}</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {primaryProjection.topTopicStatuses.map(item => {
                const st = getAreaStyle(item.area, areas);
                const statusBadge =
                  item.status === 'dominado'
                    ? {
                        label: `Dominado (${Math.round(item.memoryScore || 0)}%)`,
                        cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
                      }
                    : item.status === 'em_risco'
                    ? {
                        label: `Em risco (${Math.round(item.memoryScore || 0)}%)`,
                        cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
                      }
                    : item.status === 'na_prevalencia'
                    ? {
                        label: 'Na sua Prevalência',
                        cls: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/35',
                      }
                    : {
                        label: 'Não estudado',
                        cls: 'bg-muted text-muted-foreground border-border',
                      };

                return (
                  <div
                    key={`${item.area}-${item.topic}`}
                    className="p-3 rounded-xl border border-border/70 bg-muted/20 flex items-start justify-between gap-2.5"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center flex-wrap gap-1.5">
                        <span
                          className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${st.bg} ${st.text} ${st.border}`}
                        >
                          {item.area}
                        </span>
                        <span className="text-[9.5px] font-bold text-rose-600 dark:text-rose-400">
                          {item.incidence}
                        </span>
                      </div>
                      <p className="text-xs font-bold text-foreground">{item.topic}</p>
                      <p className="text-[10.5px] text-muted-foreground leading-snug">
                        {item.rationale}
                      </p>
                    </div>

                    <Badge variant="outline" className={`text-[10px] font-bold shrink-0 ${statusBadge.cls}`}>
                      {statusBadge.label}
                    </Badge>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      </div>

      <PlanTopicModal
        open={planModalOpen}
        onOpenChange={setPlanModalOpen}
        defaultDate={todayStr}
        defaultArea={planTarget?.area}
        defaultSubject={planTarget?.subject}
      />
    </AppLayout>
  );
}
