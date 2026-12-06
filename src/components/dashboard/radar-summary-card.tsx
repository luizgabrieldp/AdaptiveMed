'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useData } from '@/lib/store/data-context';
import {
  RADAR_CONFIG_EVENT,
  RadarConfig,
  computeBancaApprovalProjection,
  computeRoiLevers,
  estimateTopicMemoryStates,
  getDefaultExamDate,
  readRadarConfig,
} from '@/lib/approval-radar';
import { getTodayDateString } from '@/lib/spaced-repetition';
import { getAreaStyle } from '@/types/database';
import { ArrowRight, Flame, ShieldAlert, Target, TrendingUp } from 'lucide-react';

export const RadarSummaryCard: React.FC = () => {
  const {
    profile,
    areas,
    topics,
    reviews,
    mockExams,
    institutionExams,
    prevalentTopics,
    errorLogs,
  } = useData();

  const [config, setConfig] = useState<RadarConfig>(() => readRadarConfig(profile));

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

  const todayStr = useMemo(() => getTodayDateString(), []);
  const examDate =
    config.examDateOverride || getDefaultExamDate(profile?.target_year, todayStr);
  const specialty =
    config.specialtyOverride || profile?.target_specialty || 'Residência Médica';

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

  const projection = useMemo(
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

  const topLevers = useMemo(
    () =>
      computeRoiLevers({
        bancaSlug: config.selectedBancaSlug,
        memoryStates,
        prevalentTopics,
        topTopicStatuses: projection.topTopicStatuses,
        limit: 2,
      }),
    [config.selectedBancaSlug, memoryStates, prevalentTopics, projection.topTopicStatuses]
  );

  const zoneMeta =
    projection.statusZone === 'aprovacao'
      ? {
          label: 'Na zona de aprovação',
          badgeClass:
            'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
          barColor: 'bg-emerald-500',
        }
      : projection.statusZone === 'zona_corte'
      ? {
          label: 'Perto do corte',
          badgeClass:
            'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/35',
          barColor: 'bg-blue-500',
        }
      : projection.statusZone === 'atencao'
      ? {
          label: 'Em construção',
          badgeClass:
            'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
          barColor: 'bg-amber-500',
        }
      : {
          label: 'Foco urgente',
          badgeClass:
            'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
          barColor: 'bg-rose-500',
        };

  const progressRatio = Math.max(
    6,
    Math.min(100, Math.round((projection.projectedToday / Math.max(1, projection.cutoff)) * 100))
  );

  return (
    <Card className="border-border/80 bg-gradient-to-br from-card via-card to-primary/5 shadow-sm overflow-hidden">
      <CardContent className="p-4 sm:p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Coluna Esquerda: Score Projetado vs Corte */}
          <div className="space-y-2.5 flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-primary">
                <Target className="h-4 w-4" />
                Radar de Aprovação ({projection.banca.shortName})
              </span>
              <Badge variant="outline" className={`text-[10px] font-bold ${zoneMeta.badgeClass}`}>
                {zoneMeta.label}
              </Badge>
              {config.triageModeEnabled && (
                <Badge
                  variant="outline"
                  className="text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35 gap-1"
                >
                  <ShieldAlert className="h-3 w-3" /> Reta Final Ativa
                </Badge>
              )}
              <span className="text-[11px] text-muted-foreground">
                • {projection.specialty} • {projection.daysToExam}d p/ prova
              </span>
            </div>

            <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
              <div className="flex items-baseline gap-1.5">
                <span className="text-2xl sm:text-3xl font-black text-foreground tabular-nums">
                  {projection.projectedToday.toFixed(1)}%
                </span>
                <span className="text-xs font-semibold text-muted-foreground tabular-nums">
                  ± {projection.confidenceMargin.toFixed(1)}%
                </span>
                <span className="text-[11px] text-muted-foreground ml-1">projetado hoje</span>
              </div>

              <div className="text-xs text-muted-foreground flex items-center gap-2">
                <span>
                  Corte alvo:{' '}
                  <strong className="text-foreground tabular-nums">
                    {projection.cutoff.toFixed(1)}%
                  </strong>
                </span>
                <span>•</span>
                <span
                  className={`font-bold tabular-nums ${
                    projection.gapToCutoff >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {projection.gapToCutoff >= 0
                    ? `+${projection.gapToCutoff.toFixed(1)} pts acima`
                    : `${projection.gapToCutoff.toFixed(1)} pts do corte`}
                </span>
              </div>
            </div>

            <div className="space-y-1 max-w-xl">
              <div className="w-full h-2 rounded-full bg-muted overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${zoneMeta.barColor}`}
                  style={{ width: `${progressRatio}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                <span className="flex items-center gap-1">
                  <TrendingUp className="h-3 w-3 text-emerald-500" />
                  Com FSRS-6 no Dia D:{' '}
                  <strong className="text-emerald-600 dark:text-emerald-400">
                    {projection.projectedAtExamWithFsrs.toFixed(1)}%
                  </strong>
                </span>
                <span>
                  Cobertura quente: {projection.studiedHighYieldCount}/{projection.totalHighYieldCount} temas
                </span>
              </div>
            </div>
          </div>

          {/* Coluna Direita: Top 2 Alavancas de ROI + CTA */}
          <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row items-stretch sm:items-center gap-3 shrink-0">
            {topLevers.length > 0 && (
              <div className="flex flex-col gap-1.5 min-w-[230px]">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                  <Flame className="h-3 w-3 text-amber-500" /> Maior retorno em pontos agora
                </span>
                {topLevers.map(lever => {
                  const st = getAreaStyle(lever.canonicalArea, areas);
                  return (
                    <div
                      key={lever.id}
                      className="px-2.5 py-1.5 rounded-lg border border-border/70 bg-background/70 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="h-2 w-2 rounded-full shrink-0"
                          style={{ backgroundColor: st.primary }}
                        />
                        <span className="font-semibold text-foreground truncate max-w-[165px]">
                          {lever.subjectName}
                        </span>
                      </div>
                      <span className="font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums shrink-0">
                        +{lever.estimatedGainPoints.toFixed(1)} pts
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            <Link href="/radar" className="shrink-0">
              <Button size="sm" className="w-full sm:w-auto h-10 px-4 text-xs font-extrabold gap-1.5 shadow-sm">
                Abrir Radar &amp; Simulador <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
          </div>
        </div>
      </CardContent>
    </Card>
  );
};
