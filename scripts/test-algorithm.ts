import assert from 'node:assert/strict';
import { Rating } from 'ts-fsrs';
import {
  normalizePercentage,
  mapAccuracyToFsrsRating,
  computeMaxIntervalForExamHorizon,
  calculateDynamicQuestionVolume,
  calculateNextReview,
  interleaveQueueByArea,
  findNextAvailableDate,
  addDaysToDate,
  diffInDays,
  calculateReviewStatus,
  calculateQualifiedStreak,
  computeErrorCauseAdjustment,
  computeRebalancedSchedule,
} from '../src/lib/spaced-repetition';
import { sanitizeCsvCell } from '../src/lib/export/csv-generator';
import { escapeICalText, generateICalendarFile } from '../src/lib/export/ical-generator';
import {
  buildDailyPomodoroCyclesSummary,
  calculateFocusOutcome,
  collectFinalErrorDrafts,
  computeNextBreakDurationMinutes,
  createInitialQuickErrorState,
  evaluatePersistedTimerRecovery,
  evaluatePomodoroAutoTransition,
  getLastStudiedMinutesForTopic,
  getTopicCurrentMomentLabel,
  getTreeGrowthStage,
  formatSecondsHMS,
  formatDurationCompact,
  createDefaultForestGarden,
  advanceNurserySlot,
  getExtraMaturedGardenTrees,
  getNurserySlotProgress,
  getBoostWallet,
  applyBoostToGarden,
  STAGE_BLOCK_SECONDS,
  FULL_TREE_SECONDS,
  STOPWATCH_MAX_CONTINUOUS_OPTIONS,
  DEFAULT_MAX_CONTINUOUS_MINUTES,
} from '../src/lib/focus-timer';
import type {
  ErrorLog,
  InstitutionExam,
  MockExam,
  PrevalentTopic,
  StudySession,
  StudyTopic,
  TopicReview,
} from '../src/types/database';
import {
  computeBancaApprovalProjection,
  computeRoiLevers,
  estimateTopicMemoryStates,
  getReferenceCutoff,
  normalizeCanonicalArea,
  scoreReviewForTriageMode,
  simulateWhatIfScore,
} from '../src/lib/approval-radar';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

console.log('=== AdaptiveMed: Suite de Testes Reais (FSRS-6, Interleaving, Export Security) ===');

test('normalizePercentage suporta 0-1 e 0-100 e clamp de limites', () => {
  assert.equal(normalizePercentage(0.75), 75);
  assert.equal(normalizePercentage(1), 100);
  assert.equal(normalizePercentage(0), 0);
  assert.equal(normalizePercentage(-10), 0);
  assert.equal(normalizePercentage(120), 100);
  assert.equal(normalizePercentage(82.44), 82.4);
});

test('mapAccuracyToFsrsRating mapeia faixas para Again/Hard/Good/Easy', () => {
  assert.equal(mapAccuracyToFsrsRating(35), Rating.Again);
  assert.equal(mapAccuracyToFsrsRating(49.9), Rating.Again);
  assert.equal(mapAccuracyToFsrsRating(50), Rating.Hard);
  assert.equal(mapAccuracyToFsrsRating(69.9), Rating.Hard);
  assert.equal(mapAccuracyToFsrsRating(70), Rating.Good);
  assert.equal(mapAccuracyToFsrsRating(89.9), Rating.Good);
  assert.equal(mapAccuracyToFsrsRating(90), Rating.Easy);
  assert.equal(mapAccuracyToFsrsRating(100), Rating.Easy);
});

test('computeMaxIntervalForExamHorizon modula pelo horizonte da prova (Cepeda et al., 2008)', () => {
  assert.equal(computeMaxIntervalForExamHorizon(undefined, '2026-05-01'), 75);
  // 2026-05-01 -> 2026-11-15 = 198 dias -> 20% = 40 dias
  const midHorizon = computeMaxIntervalForExamHorizon(2026, '2026-05-01');
  assert.equal(midHorizon, 40);
  // Prova iminente (10 dias antes): piso 14 dias
  const nearHorizon = computeMaxIntervalForExamHorizon(2026, '2026-11-05');
  assert.equal(nearHorizon, 14);
  // Prova já passada: teto curto 21 dias
  const pastHorizon = computeMaxIntervalForExamHorizon(2025, '2026-11-05');
  assert.equal(pastHorizon, 21);
});

test('calculateDynamicQuestionVolume respeita curva em U invertido (pico ~60%, piso 10, teto 30)', () => {
  const low = calculateDynamicQuestionVolume(30, 30);
  const peak = calculateDynamicQuestionVolume(60, 30);
  const high = calculateDynamicQuestionVolume(95, 30);

  assert.ok(peak.volume >= low.volume, 'Pico em 60% deve ser >= volume em 30%');
  assert.ok(peak.volume >= high.volume, 'Pico em 60% deve ser >= volume em 95% (anti-overlearning)');
  assert.ok(low.volume >= 10 && low.volume <= 30);
  assert.ok(peak.volume >= 10 && peak.volume <= 30);
  assert.ok(high.volume >= 10 && high.volume <= 30);
});

test('calculateNextReview (FSRS-6) gera R1 >= 3d para >=50% e 2d corretivo para <50%', () => {
  const lapseR0 = calculateNextReview({
    currentCycle: 0,
    accuracy: 40,
    baseQuestionsCount: 20,
    referenceDate: '2026-06-01',
  });
  assert.equal(lapseR0.nextCycle, 1);
  assert.equal(lapseR0.nextIntervalDays, 2);
  assert.equal(lapseR0.fsrsRating, Rating.Again);

  const goodR0 = calculateNextReview({
    currentCycle: 0,
    accuracy: 80,
    baseQuestionsCount: 20,
    referenceDate: '2026-06-01',
  });
  assert.equal(goodR0.nextCycle, 1);
  assert.ok(goodR0.nextIntervalDays >= 3);
  assert.equal(goodR0.fsrsRating, Rating.Good);
});

test('calculateNextReview desacopla review_number em lapses (sem regressão/colisão)', () => {
  const r3Lapse = calculateNextReview({
    currentCycle: 3,
    accuracy: 35,
    baseQuestionsCount: 25,
    previousIntervalDays: 14,
    actualElapsedDays: 18,
    referenceDate: '2026-06-20',
  });
  assert.equal(r3Lapse.nextCycle, 4, 'review_number deve avançar monotonicamente para R4 mesmo em lapse');
  assert.equal(r3Lapse.nextIntervalDays, 2, 'Lapse deve agendar reteste corretivo em 48h');
  assert.ok(r3Lapse.fsrsState && r3Lapse.fsrsState.lapses >= 1);
});

test('calculateNextReview usa actualElapsedDays e reviewHistory reais', () => {
  const shortElapsed = calculateNextReview({
    currentCycle: 2,
    accuracy: 85,
    baseQuestionsCount: 20,
    actualElapsedDays: 5,
    reviewHistory: [
      { date: '2026-05-01', accuracy: 75 },
      { date: '2026-05-06', accuracy: 80 },
    ],
    referenceDate: '2026-05-11',
  });

  const longElapsed = calculateNextReview({
    currentCycle: 2,
    accuracy: 85,
    baseQuestionsCount: 20,
    actualElapsedDays: 25,
    reviewHistory: [
      { date: '2026-05-01', accuracy: 75 },
      { date: '2026-05-06', accuracy: 80 },
    ],
    referenceDate: '2026-05-31',
  });

  assert.ok(
    longElapsed.nextIntervalDays >= shortElapsed.nextIntervalDays,
    'Maior tempo real decorrido com acerto >=85% deve produzir estabilidade/intervalo >= menor tempo'
  );
});

test('interleaveQueueByArea evita áreas consecutivas idênticas quando há alternativas', () => {
  const queue = [
    { id: '1', area: 'Clínica Médica' },
    { id: '2', area: 'Clínica Médica' },
    { id: '3', area: 'Pediatria' },
    { id: '4', area: 'Cirurgia Geral' },
  ];
  const interleaved = interleaveQueueByArea(queue, i => i.area);
  assert.equal(interleaved.length, 4);
  for (let i = 1; i < interleaved.length; i++) {
    assert.notEqual(
      interleaved[i].area,
      interleaved[i - 1].area,
      'Não deve haver duas áreas iguais consecutivas quando há diversidade'
    );
  }
});

test('findNextAvailableDate respeita cota diária e empurra para próximo dia livre', () => {
  const counts = new Map<string, number>([
    ['2026-06-10', 3],
    ['2026-06-11', 3],
    ['2026-06-12', 1],
  ]);
  const next = findNextAvailableDate('2026-06-10', counts, 3);
  assert.equal(next, '2026-06-12');
  assert.equal(diffInDays(next, '2026-06-10'), 2);
});

test('calculateReviewStatus e calculateQualifiedStreak funcionam em casos de borda', () => {
  assert.equal(calculateReviewStatus('2026-06-08', null, '2026-06-10').status, 'ATRASADO');
  assert.equal(calculateReviewStatus('2026-06-10', null, '2026-06-10').status, 'REVISAR HOJE');
  assert.equal(calculateReviewStatus('2026-06-12', null, '2026-06-10').status, 'PROGRAMADO');
  assert.equal(calculateReviewStatus('2026-06-08', '2026-06-09', '2026-06-10').status, 'CONCLUÍDO');

  const streak = calculateQualifiedStreak(
    [{ initial_date: addDaysToDate('2026-06-10', -1), initial_questions: 12 }],
    [{ completed_date: '2026-06-10', questions_done: 10 }],
    [],
    '2026-06-10'
  );
  assert.equal(streak.currentStreak, 2);
  assert.equal(streak.streakQualifiedToday, true);
});

test('sanitizeCsvCell previne CSV Formula Injection (=, +, -, @, |, tab, cr)', () => {
  assert.equal(sanitizeCsvCell('=CMD("calc")'), '"\'=CMD(""calc"")"');
  assert.equal(sanitizeCsvCell('+1+1'), '"\'+1+1"');
  assert.equal(sanitizeCsvCell('-2+3'), '"\'-2+3"');
  assert.equal(sanitizeCsvCell('@SUM(A1:A2)'), '"\'@SUM(A1:A2)"');
  assert.equal(sanitizeCsvCell('|calc.exe'), '"\'|calc.exe"');
  assert.equal(sanitizeCsvCell('  |cmd'), '"\'  |cmd"');
  assert.equal(sanitizeCsvCell('\t=1+1'), '"\'\t=1+1"');
  assert.equal(sanitizeCsvCell('\tfoo'), '"\'\tfoo"');
  assert.equal(sanitizeCsvCell(' \tfoo'), '"\' \tfoo"');
  assert.equal(sanitizeCsvCell('\rfoo'), '"\' foo"');
  assert.equal(sanitizeCsvCell('  =1+1'), '"\'  =1+1"');
  assert.equal(sanitizeCsvCell('Cardiologia'), '"Cardiologia"');
});

test('escapeICalText e generateICalendarFile previnem iCalendar Injection (RFC 5545)', () => {
  const malicious = 'IAM\r\nBEGIN:VEVENT\r\nSUMMARY:HACKED;foo,bar\\baz';
  const escaped = escapeICalText(malicious);
  assert.ok(!escaped.includes('\r') && !escaped.includes('\n'));
  assert.ok(escaped.includes('\\;'));
  assert.ok(escaped.includes('\\,'));
  assert.ok(escaped.includes('\\\\'));

  const topics: StudyTopic[] = [
    {
      id: 't1',
      user_id: 'u1',
      area: 'Clínica Médica',
      subject_name: malicious,
      initial_date: '2026-06-01',
      initial_questions: 20,
      initial_correct: 15,
      initial_percentage: 75,
      created_at: '2026-06-01T00:00:00Z',
    },
  ];
  const reviews: TopicReview[] = [
    {
      id: 'r1',
      topic_id: 't1',
      user_id: 'u1',
      review_number: 1,
      scheduled_date: addDaysToDate(new Date().toISOString().slice(0, 10), 1),
      completed_date: null,
      questions_done: null,
      questions_correct: null,
      percentage: null,
      created_at: '2026-06-01T00:00:00Z',
    },
  ];
  const ics = generateICalendarFile(topics, reviews, 30);
  const eventCount = (ics.match(/^BEGIN:VEVENT$/gm) || []).length;
  assert.equal(eventCount, 1, 'Injeção não pode criar linha BEGIN:VEVENT extra');
});

test('generateICalendarFile sanitiza scheduled_date e review_number adulterados', () => {
  const tomorrow = addDaysToDate(new Date().toISOString().slice(0, 10), 1);
  const topics: StudyTopic[] = [
    {
      id: 't-sec',
      user_id: 'u1',
      area: 'Pediatria',
      subject_name: 'Bronquiolite',
      initial_date: '2026-06-01',
      initial_questions: 20,
      initial_correct: 15,
      initial_percentage: 75,
      created_at: '2026-06-01T00:00:00Z',
    },
  ];
  const tamperedReviews: TopicReview[] = [
    {
      id: 'r-date-tamper',
      topic_id: 't-sec',
      user_id: 'u1',
      review_number: '2\r\nBEGIN:VEVENT\r\nSUMMARY:PWNED' as unknown as number,
      scheduled_date: `${tomorrow}\r\nBEGIN:VEVENT\r\nSUMMARY:PWNED`,
      completed_date: null,
      questions_done: null,
      questions_correct: null,
      percentage: null,
      created_at: '2026-06-01T00:00:00Z',
    },
    {
      id: 'r-short-date-tamper',
      topic_id: 't-sec',
      user_id: 'u1',
      review_number: 'invalid' as unknown as number,
      scheduled_date: '123\r\nSUMMARY:PWNED',
      completed_date: null,
      questions_done: null,
      questions_correct: null,
      percentage: null,
      created_at: '2026-06-01T00:00:00Z',
    },
    {
      id: 'r-invalid-calendar-date',
      topic_id: 't-sec',
      user_id: 'u1',
      review_number: 0,
      scheduled_date: '20259999',
      completed_date: null,
      questions_done: null,
      questions_correct: null,
      percentage: null,
      created_at: '2026-06-01T00:00:00Z',
    },
    {
      id: 'r-leap-invalid-date',
      topic_id: 't-sec',
      user_id: 'u1',
      review_number: -3,
      scheduled_date: '2026-02-30',
      completed_date: null,
      questions_done: null,
      questions_correct: null,
      percentage: null,
      created_at: '2026-06-01T00:00:00Z',
    },
  ];

  const ics = generateICalendarFile(topics, tamperedReviews, 30);
  const eventCount = (ics.match(/^BEGIN:VEVENT$/gm) || []).length;
  assert.equal(eventCount, 4, 'Adulteração em data/review_number não pode criar VEVENT extra');
  assert.ok(!ics.includes('SUMMARY:PWNED'), 'Conteúdo injetado deve ser removido');
  assert.ok(!ics.includes('NaN'), 'Datas inválidas não devem gerar NaN no calendário');
  assert.ok(!ics.includes('20259999'), 'Data calendário inválida (mês/dia 99) deve sofrer fallback para hoje');
  assert.ok(!ics.includes('20260230'), 'Data 30/02 inválida deve sofrer fallback para hoje');
  assert.ok(ics.includes('SUMMARY:[R1] Bronquiolite (Pediatria)'));

  const dtStartLines = ics.match(/^DTSTART;VALUE=DATE:.+$/gm) || [];
  const dtEndLines = ics.match(/^DTEND;VALUE=DATE:.+$/gm) || [];
  assert.equal(dtStartLines.length, 4);
  assert.equal(dtEndLines.length, 4);
  dtStartLines.forEach(line => assert.match(line, /^DTSTART;VALUE=DATE:\d{8}$/));
  dtEndLines.forEach(line => assert.match(line, /^DTEND;VALUE=DATE:\d{8}$/));
});

test('computeRebalancedSchedule redistribui atrasados respeitando cota diária e ordem cronológica', () => {
  const ref = '2026-06-15';
  const mkRev = (id: string, scheduled_date: string, completed_date: string | null = null): TopicReview => ({
    id,
    topic_id: 't1',
    user_id: 'u1',
    review_number: 1,
    scheduled_date,
    completed_date,
    questions_done: completed_date ? 20 : null,
    questions_correct: completed_date ? 16 : null,
    percentage: completed_date ? 80 : null,
    created_at: '2026-06-01T00:00:00Z',
  });

  const mockReviews: TopicReview[] = [
    mkRev('done', '2026-06-05', '2026-06-05'),
    mkRev('today-1', ref),
    mkRev('future-1', '2026-06-16'),
    mkRev('future-2', '2026-06-16'),
    mkRev('over-old', '2026-06-08'),
    mkRev('over-mid', '2026-06-10'),
    mkRev('over-new', '2026-06-14'),
  ];

  // Cota máxima = 2/dia. Hoje já tem 1 ('today-1'), amanhã (16) já tem 2 ('future-1', 'future-2').
  // Então 'over-old' vai para 2026-06-15 (completa cota 2),
  // 2026-06-16 já está lotado (2/2), então 'over-mid' e 'over-new' vão para 2026-06-17!
  const updates = computeRebalancedSchedule(mockReviews, 2, ref);
  assert.equal(updates.length, 3);
  assert.deepEqual(updates, [
    { reviewId: 'over-old', newScheduledDate: '2026-06-15' },
    { reviewId: 'over-mid', newScheduledDate: '2026-06-17' },
    { reviewId: 'over-new', newScheduledDate: '2026-06-17' },
  ]);

  // Lista sem atrasos retorna []
  assert.deepEqual(
    computeRebalancedSchedule([mkRev('f', '2026-06-20')], 2, ref),
    []
  );
});

test('calculateFocusOutcome, getTreeGrowthStage e formatters de foco funcionam corretamente', () => {
  // Menos de 60s não deve registrar
  assert.deepEqual(calculateFocusOutcome('pomodoro', 45, 1500), {
    status: 'withered',
    treesEarned: 0,
    shouldRecord: false,
  });

  // Pomodoro 25 min concluído = 1 árvore
  assert.deepEqual(calculateFocusOutcome('pomodoro', 1500, 1500), {
    status: 'completed',
    treesEarned: 1,
    shouldRecord: true,
  });

  // Pomodoro 50 min concluído = 2 árvores
  assert.deepEqual(calculateFocusOutcome('pomodoro', 3000, 3000), {
    status: 'completed',
    treesEarned: 2,
    shouldRecord: true,
  });

  // Pomodoro interrompido com >= 60s = galho seco
  assert.deepEqual(calculateFocusOutcome('pomodoro', 600, 1500), {
    status: 'withered',
    treesEarned: 0,
    shouldRecord: true,
  });

  // Cronômetro livre 20 min = completa horas sem galho seco (0 árvores)
  assert.deepEqual(calculateFocusOutcome('stopwatch', 1200, null), {
    status: 'completed',
    treesEarned: 0,
    shouldRecord: true,
  });

  // Cronômetro livre 55 min = 2 árvores completas (50 min)
  assert.deepEqual(calculateFocusOutcome('stopwatch', 3300, null), {
    status: 'completed',
    treesEarned: 2,
    shouldRecord: true,
  });

  assert.equal(getTreeGrowthStage(0.1), 'seed');
  assert.equal(getTreeGrowthStage(0.4), 'sprout');
  assert.equal(getTreeGrowthStage(0.6), 'sapling');
  assert.equal(getTreeGrowthStage(0.85), 'mature');

  assert.equal(formatSecondsHMS(65), '01:05');
  assert.equal(formatSecondsHMS(3665), '01:01:05');
  assert.equal(formatDurationCompact(5400), '1h 30min');
});

test('Viveiro paralelo de 3 plantas (4x25min) e Boosts por Questões funcionam corretamente', () => {
  let garden = createDefaultForestGarden(['Clínica Médica', 'Cirurgia Geral', 'Pediatria']);
  assert.equal(garden.slots.length, 3);
  assert.equal(FULL_TREE_SECONDS, 4 * STAGE_BLOCK_SECONDS);

  // 55 questões = 5 Água (10q), 2 Adubos (25q), 1 Abelha (50q)
  const wallet = getBoostWallet(55, garden.boostsSpent);
  assert.deepEqual(wallet.available, { water: 5, fertilizer: 2, bees: 1 });

  // Aplica Adubo (+25 min) no canteiro 0 -> vai para Estágio 2 (1500s)
  const resFert = applyBoostToGarden(garden, 55, 'fertilizer', 0, '2026-11-13', 1000);
  assert.equal(resFert.applied, true);
  assert.equal(resFert.harvestedCount, 0);
  assert.equal(resFert.nextGarden.slots[0].accumulatedSeconds, 1500);
  assert.equal(getNurserySlotProgress(resFert.nextGarden.slots[0].accumulatedSeconds).stageNumber, 2);

  // Aplica Enxame de Abelhas (+25 min em TODOS os 3 canteiros!)
  const resBees = applyBoostToGarden(resFert.nextGarden, 55, 'bees', 0, '2026-11-13', 2000);
  assert.equal(resBees.applied, true);
  assert.equal(resBees.nextGarden.slots[0].accumulatedSeconds, 3000); // Estágio 3
  assert.equal(resBees.nextGarden.slots[1].accumulatedSeconds, 1500); // Estágio 2
  assert.equal(resBees.nextGarden.slots[2].accumulatedSeconds, 1500); // Estágio 2

  // Mais 2 Adubos no canteiro 0 (3000 + 3000 = 6000s) -> colhe 1 árvore madura para floresta e zera canteiro 0
  let step = applyBoostToGarden(resBees.nextGarden, 100, 'fertilizer', 0, '2026-11-13', 3000);
  assert.equal(step.nextGarden.slots[0].accumulatedSeconds, 4500);
  step = applyBoostToGarden(step.nextGarden, 100, 'fertilizer', 0, '2026-11-13', 4000);
  assert.equal(step.harvestedCount, 1);
  assert.equal(step.nextGarden.slots[0].accumulatedSeconds, 0);
  assert.equal(step.nextGarden.maturedTrees.length, 1);
  assert.equal(step.nextGarden.maturedTrees[0].area, 'Clínica Médica');
  assert.equal(step.nextGarden.maturedTrees[0].source, 'boost');
  assert.equal(step.nextGarden.maturedTrees[0].durationSeconds, FULL_TREE_SECONDS);
});

test('advanceNurserySlot e getExtraMaturedGardenTrees preservam metadados de colheita sem duplicar sessões', () => {
  const garden = createDefaultForestGarden(['Clínica Médica', 'Cirurgia Geral', 'Pediatria']);
  const slotWithTopic = {
    ...garden.slots[0],
    subjectName: 'Insuficiência Cardíaca',
    accumulatedSeconds: 5100, // 85 min
  };

  // Mais 25 min (1500s) -> completa 100 min (6600s) e colhe 1 árvore com metadados ricos
  const { updatedSlot, harvestedTrees } = advanceNurserySlot(
    slotWithTopic,
    1500,
    false,
    '2026-11-15',
    1700000000000,
    {
      source: 'session',
      durationSeconds: 1500,
      areaOverride: 'Clínica Médica',
      subjectNameOverride: 'Insuficiência Cardíaca',
      sessionId: 'sess-ic-1',
    }
  );

  assert.equal(updatedSlot.accumulatedSeconds, 600);
  assert.equal(harvestedTrees.length, 1);
  assert.equal(harvestedTrees[0].source, 'session');
  assert.equal(harvestedTrees[0].sessionId, 'sess-ic-1');
  assert.equal(harvestedTrees[0].durationSeconds, 1500);
  assert.equal(harvestedTrees[0].subjectName, 'Insuficiência Cardíaca');

  const sessions: Array<Pick<StudySession, 'id'>> = [{ id: 'sess-ic-1' }];
  const maturedList = [
    harvestedTrees[0],
    {
      id: 'boost-tree-1',
      area: 'Pediatria',
      subjectName: null,
      completedAtIso: '2026-11-15T12:00:00Z',
      sessionDate: '2026-11-15',
      durationSeconds: FULL_TREE_SECONDS,
      source: 'boost' as const,
    },
    {
      id: 'legacy-boost-tree',
      area: 'Cirurgia Geral',
      completedAtIso: '2026-11-14T12:00:00Z',
      sessionDate: '2026-11-14',
    },
  ];

  // Árvore já representada em `sessions` ('sess-ic-1') deve ser deduplicada; boosts e legados permanecem
  const extra = getExtraMaturedGardenTrees(sessions, maturedList);
  assert.equal(extra.length, 2);
  assert.deepEqual(
    extra.map(t => t.id),
    ['boost-tree-1', 'legacy-boost-tree']
  );
  assert.deepEqual(getExtraMaturedGardenTrees([], []), []);
});

test('getTopicCurrentMomentLabel retorna R0 para planejado, menor revisão pendente ou Concluído (R8)', () => {
  assert.equal(getTopicCurrentMomentLabel({ id: 't1', is_planned: true }, []), 'R0');

  const reviewsMixed: Array<Pick<TopicReview, 'topic_id' | 'review_number' | 'completed_date'>> = [
    { topic_id: 't2', review_number: 1, completed_date: '2026-11-10' },
    { topic_id: 't2', review_number: 3, completed_date: null },
    { topic_id: 't2', review_number: 2, completed_date: null },
  ];
  assert.equal(getTopicCurrentMomentLabel({ id: 't2', is_planned: false }, reviewsMixed), 'R2');

  const reviewsAllDone: Array<Pick<TopicReview, 'topic_id' | 'review_number' | 'completed_date'>> = [
    { topic_id: 't3', review_number: 1, completed_date: '2026-11-10' },
    { topic_id: 't3', review_number: 2, completed_date: '2026-11-14' },
  ];
  assert.equal(
    getTopicCurrentMomentLabel({ id: 't3', is_planned: false }, reviewsAllDone),
    'Concluído (R8)'
  );
});

test('getLastStudiedMinutesForTopic puxa última sessão finalizada (>=60s) hoje e prioriza topic_id', () => {
  const baseSession = (
    id: string,
    overrides: Partial<StudySession>
  ): StudySession => ({
    id,
    user_id: 'u1',
    area: 'Medicina Preventiva',
    mode: 'stopwatch',
    duration_seconds: 1500,
    started_at: '2026-11-15T10:00:00Z',
    ended_at: '2026-11-15T10:25:00Z',
    session_date: '2026-11-15',
    status: 'completed',
    trees_earned: 1,
    created_at: '2026-11-15T10:25:00Z',
    ...overrides,
  });

  const sessions: StudySession[] = [
    // Ontem: deve ser ignorada
    baseSession('old', {
      topic_id: 'ofidismo',
      duration_seconds: 3600,
      session_date: '2026-11-14',
      ended_at: '2026-11-14T18:00:00Z',
    }),
    // Menor que 60s hoje: deve ser ignorada
    baseSession('tiny', {
      topic_id: 'ofidismo',
      duration_seconds: 45,
      ended_at: '2026-11-15T15:00:00Z',
    }),
    // Sessão mais antiga de hoje para o assunto (20 min)
    baseSession('s1', {
      topic_id: 'ofidismo',
      duration_seconds: 1200,
      ended_at: '2026-11-15T11:00:00Z',
    }),
    // Sessão mais recente de hoje para o assunto (32 min) -> deve vencer!
    baseSession('s2', {
      topic_id: 'ofidismo',
      duration_seconds: 1920,
      ended_at: '2026-11-15T14:00:00Z',
    }),
    // Sessão geral da mesma área sem assunto fixo (40 min) -> usada só quando topicId não casa
    baseSession('area-only', {
      topic_id: undefined,
      duration_seconds: 2400,
      ended_at: '2026-11-15T14:30:00Z',
    }),
  ];

  const byTopic = getLastStudiedMinutesForTopic(sessions, 'ofidismo', 'Medicina Preventiva', '2026-11-15');
  assert.equal(byTopic?.minutes, 32);
  assert.equal(byTopic?.session.id, 's2');

  const byAreaFallback = getLastStudiedMinutesForTopic(sessions, 'outro-assunto', 'Medicina Preventiva', '2026-11-15');
  assert.equal(byAreaFallback?.minutes, 40);
  assert.equal(byAreaFallback?.session.id, 'area-only');

  const noMatch = getLastStudiedMinutesForTopic(sessions, 'outro-assunto', 'Pediatria', '2026-11-15');
  assert.equal(noMatch, null);
});

test('collectFinalErrorDrafts preserva rascunhos adicionados e linha pendente sem perder dados', () => {
  const state = createInitialQuickErrorState();
  state.drafts = [
    {
      localId: '1',
      cause: 'Pegadinha da banca',
      concept_summary: '  Crotálico causa rabdomiólise e IRA  ',
      question_ref: ' Q10 ',
    },
  ];
  state.pendingCause = 'Lacuna teórica';
  state.pendingSummary = '  Botrópico consome fibrinogênio e causa incoagulabilidade ';
  state.pendingRef = 'ENARE 2024';

  const collected = collectFinalErrorDrafts(state);
  assert.equal(collected.length, 2);
  assert.deepEqual(collected[0], {
    cause: 'Pegadinha da banca',
    concept_summary: 'Crotálico causa rabdomiólise e IRA',
    question_ref: 'Q10',
  });
  assert.deepEqual(collected[1], {
    cause: 'Lacuna teórica',
    concept_summary: 'Botrópico consome fibrinogênio e causa incoagulabilidade',
    question_ref: 'ENARE 2024',
  });
});

test('computeErrorCauseAdjustment e calculateNextReview aplicam peso da causa do erro no FSRS-6', () => {
  const noErrors = computeErrorCauseAdjustment([]);
  assert.equal(noErrors.activeCount, 0);
  assert.equal(noErrors.intervalMultiplier, 1);
  assert.equal(noErrors.bonusQuestions, 0);

  const lacunaAdj = computeErrorCauseAdjustment(['Lacuna teórica', 'Distração']);
  assert.equal(lacunaAdj.activeCount, 2);
  assert.equal(lacunaAdj.dominantCause, 'Lacuna teórica');
  assert.equal(lacunaAdj.bonusQuestions, 3);
  assert.ok(lacunaAdj.intervalMultiplier < 0.8);

  const baseInput = {
    currentCycle: 2,
    accuracy: 85,
    baseQuestionsCount: 25,
    previousIntervalDays: 14,
    actualElapsedDays: 14,
    referenceDate: '2026-11-16',
  };

  const withoutErrors = calculateNextReview(baseInput);
  const withDistracao = calculateNextReview({
    ...baseInput,
    errorCauses: ['Distração'],
  });
  const withLacuna = calculateNextReview({
    ...baseInput,
    errorCauses: ['Lacuna teórica', 'Interpretação'],
  });

  assert.equal(withoutErrors.errorWeightApplied, undefined);
  assert.ok(withDistracao.errorWeightApplied);
  assert.equal(withDistracao.recommendedQuestions, withoutErrors.recommendedQuestions);
  assert.ok(withLacuna.nextIntervalDays <= withoutErrors.nextIntervalDays);
  assert.ok(withLacuna.recommendedQuestions > withoutErrors.recommendedQuestions);
  assert.equal(withLacuna.errorWeightApplied?.dominantCause, 'Lacuna teórica');
});

test('evaluatePersistedTimerRecovery: fechamento de página com pauseOnClose congela em unloadedAtMs', () => {
  assert.deepEqual([...STOPWATCH_MAX_CONTINUOUS_OPTIONS], [0, 120, 180, 240]);
  assert.equal(DEFAULT_MAX_CONTINUOUS_MINUTES, 180);

  const tStart = 1_700_000_000_000;
  const tClose = tStart + 15 * 60 * 1000; // estudou 15 min
  const tNextDay = tClose + 14 * 60 * 60 * 1000; // voltou 14h depois em nova aba

  const res = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'stopwatch',
    startedAtMs: tStart,
    accumulatedSeconds: 300, // 5 min prévios
    lastActiveAtMs: tClose - 2_000,
    ownerTabId: 'tab-A',
    currentTabId: 'tab-B',
    nowMs: tNextDay,
    pauseOnClose: true,
    unloadedAtMs: tClose,
  });

  assert.equal(res.shouldAutoPause, true);
  assert.equal(res.reason, 'page_closed');
  assert.equal(res.pausedAtMs, tClose);
  // 5 min prévios + 15 min até o fechamento = 20 min (1200s), ZERO das 14h fechadas!
  assert.equal(res.recoveredAccumulatedSeconds, 1200);
});

test('evaluatePersistedTimerRecovery: F5 rápido na mesma aba (< 8s) retoma sem pausar, e > 8s pausa', () => {
  const tStart = 1_700_000_000_000;
  const tUnload = tStart + 600_000; // 10 min

  // Reload rápido (2.5s depois) na MESMA aba -> continua rodando!
  const fastReload = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'pomodoro',
    startedAtMs: tStart,
    accumulatedSeconds: 0,
    lastActiveAtMs: tUnload,
    ownerTabId: 'tab-same',
    currentTabId: 'tab-same',
    nowMs: tUnload + 2_500,
    pauseOnClose: true,
    unloadedAtMs: tUnload,
  });
  assert.equal(fastReload.shouldAutoPause, false);
  assert.equal(fastReload.reason, 'none');

  // Mesmo na mesma aba, se demorou 12s (> 8s) -> pausa em tUnload
  const slowReload = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'pomodoro',
    startedAtMs: tStart,
    accumulatedSeconds: 0,
    lastActiveAtMs: tUnload,
    ownerTabId: 'tab-same',
    currentTabId: 'tab-same',
    nowMs: tUnload + 12_000,
    pauseOnClose: true,
    unloadedAtMs: tUnload,
  });
  assert.equal(slowReload.shouldAutoPause, true);
  assert.equal(slowReload.reason, 'page_closed');
  assert.equal(slowReload.pausedAtMs, tUnload);
  assert.equal(slowReload.recoveredAccumulatedSeconds, 600);
});

test('evaluatePersistedTimerRecovery: crash / navegador fechado de um dia pro outro congela em lastActiveAtMs', () => {
  const tStart = 1_700_000_000_000;
  const tLastHeartbeat = tStart + 22 * 60 * 1000; // último heartbeat após 22 min
  const tNextMorning = tLastHeartbeat + 11 * 60 * 60 * 1000; // 11h depois, sem unloadedAtMs

  const crashRes = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'stopwatch',
    startedAtMs: tStart,
    accumulatedSeconds: 120,
    lastActiveAtMs: tLastHeartbeat,
    ownerTabId: 'tab-crashed',
    currentTabId: 'tab-new',
    nowMs: tNextMorning,
    pauseOnClose: true,
    unloadedAtMs: null,
  });

  assert.equal(crashRes.shouldAutoPause, true);
  assert.equal(crashRes.reason, 'stale_heartbeat');
  assert.equal(crashRes.pausedAtMs, tLastHeartbeat);
  // 120s prévios + 1320s até último heartbeat = 1440s (24 min), NÃO 11h!
  assert.equal(crashRes.recoveredAccumulatedSeconds, 1440);

  // Estado legado sem lastActiveAtMs nem unloadedAtMs, apenas startedAtMs antigo (> 120s): congela em startedAtMs
  const legacyRes = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'pomodoro',
    startedAtMs: tStart,
    accumulatedSeconds: 60,
    lastActiveAtMs: null,
    ownerTabId: null,
    currentTabId: 'tab-new',
    nowMs: tStart + 5 * 60 * 60 * 1000,
    pauseOnClose: true,
    unloadedAtMs: null,
  });
  assert.equal(legacyRes.shouldAutoPause, true);
  assert.equal(legacyRes.reason, 'stale_heartbeat');
  assert.equal(legacyRes.pausedAtMs, tStart);
  assert.equal(legacyRes.recoveredAccumulatedSeconds, 60);
});

test('evaluatePersistedTimerRecovery: aba viva em outro tab dentro da janela de heartbeat e casos de borda', () => {
  const tStart = 1_700_000_000_000;
  const tHeartbeat = tStart + 10 * 60 * 1000;

  // Outra aba enviou heartbeat há 15s (< 120s) -> continua rodando em sincronia
  const liveOtherTab = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'stopwatch',
    startedAtMs: tStart,
    accumulatedSeconds: 0,
    lastActiveAtMs: tHeartbeat,
    ownerTabId: 'tab-A',
    currentTabId: 'tab-B',
    nowMs: tHeartbeat + 15_000,
    pauseOnClose: true,
    unloadedAtMs: null,
  });
  assert.equal(liveOtherTab.shouldAutoPause, false);
  assert.equal(liveOtherTab.reason, 'none');

  // pauseOnClose === false -> nunca auto-pausa
  const disabledRes = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'stopwatch',
    startedAtMs: tStart,
    accumulatedSeconds: 100,
    lastActiveAtMs: tStart,
    ownerTabId: 'tab-A',
    currentTabId: 'tab-B',
    nowMs: tStart + 10 * 60 * 60 * 1000,
    pauseOnClose: false,
    unloadedAtMs: tStart + 5_000,
  });
  assert.equal(disabledRes.shouldAutoPause, false);
  assert.equal(disabledRes.reason, 'none');

  // status idle/paused -> nunca auto-pausa
  const pausedRes = evaluatePersistedTimerRecovery({
    status: 'paused',
    mode: 'pomodoro',
    startedAtMs: null,
    accumulatedSeconds: 450,
    lastActiveAtMs: tStart,
    ownerTabId: 'tab-A',
    currentTabId: 'tab-B',
    nowMs: tStart + 10 * 60 * 60 * 1000,
    pauseOnClose: true,
    unloadedAtMs: tStart,
  });
  assert.equal(pausedRes.shouldAutoPause, false);
  assert.equal(pausedRes.recoveredAccumulatedSeconds, 450);
  assert.equal(pausedRes.reason, 'none');
});

test('evaluatePersistedTimerRecovery: fronteiras exatas, NaN em parâmetros opcionais e timestamps degenerados', () => {
  const tStart = 1_700_000_000_000;
  const tUnload = tStart + 300_000;

  // Fronteira exata de F5 rápido na mesma aba (8000ms -> retoma; 8001ms -> pausa)
  const exactBoundaryOk = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'pomodoro',
    startedAtMs: tStart,
    accumulatedSeconds: 10,
    lastActiveAtMs: tUnload,
    ownerTabId: 'tab-1',
    currentTabId: 'tab-1',
    nowMs: tUnload + 8_000,
    pauseOnClose: true,
    unloadedAtMs: tUnload,
    sameTabReloadWindowMs: Number.NaN, // deve cair para o default 8000ms
  });
  assert.equal(exactBoundaryOk.shouldAutoPause, false);
  assert.equal(exactBoundaryOk.reason, 'none');

  const exactBoundaryExpired = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'pomodoro',
    startedAtMs: tStart,
    accumulatedSeconds: 10,
    lastActiveAtMs: tUnload,
    ownerTabId: 'tab-1',
    currentTabId: 'tab-1',
    nowMs: tUnload + 8_001,
    pauseOnClose: true,
    unloadedAtMs: tUnload,
    sameTabReloadWindowMs: Number.NaN,
  });
  assert.equal(exactBoundaryExpired.shouldAutoPause, true);
  assert.equal(exactBoundaryExpired.reason, 'page_closed');
  assert.equal(exactBoundaryExpired.recoveredAccumulatedSeconds, 310);

  // Fronteira exata de heartbeat (120_000ms -> vivo; 120_001ms -> stale_heartbeat) com NaN
  const heartbeatBoundaryAlive = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'stopwatch',
    startedAtMs: tStart,
    accumulatedSeconds: 0,
    lastActiveAtMs: tUnload,
    ownerTabId: 'tab-A',
    currentTabId: 'tab-B',
    nowMs: tUnload + 120_000,
    pauseOnClose: true,
    unloadedAtMs: null,
    staleHeartbeatThresholdMs: Number.NaN, // deve cair para 120_000ms
  });
  assert.equal(heartbeatBoundaryAlive.shouldAutoPause, false);

  const heartbeatBoundaryStale = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'stopwatch',
    startedAtMs: tStart,
    accumulatedSeconds: 0,
    lastActiveAtMs: tUnload,
    ownerTabId: 'tab-A',
    currentTabId: 'tab-B',
    nowMs: tUnload + 120_001,
    pauseOnClose: true,
    unloadedAtMs: null,
    staleHeartbeatThresholdMs: Number.NaN,
  });
  assert.equal(heartbeatBoundaryStale.shouldAutoPause, true);
  assert.equal(heartbeatBoundaryStale.reason, 'stale_heartbeat');
  assert.equal(heartbeatBoundaryStale.recoveredAccumulatedSeconds, 300);

  // Timestamps degenerados: unloadedAtMs < startedAtMs e accumulatedSeconds negativo -> nunca subtrai tempo
  const skewedRes = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'stopwatch',
    startedAtMs: tStart,
    accumulatedSeconds: -50,
    lastActiveAtMs: tStart - 5_000,
    ownerTabId: 'tab-A',
    currentTabId: 'tab-B',
    nowMs: tStart + 60_000,
    pauseOnClose: true,
    unloadedAtMs: tStart - 10_000,
  });
  assert.equal(skewedRes.shouldAutoPause, true);
  assert.equal(skewedRes.recoveredAccumulatedSeconds, 0);

  // Estado running corrompido sem startedAtMs nem lastActiveAtMs nem unloadedAtMs
  const corruptedRunning = evaluatePersistedTimerRecovery({
    status: 'running',
    mode: 'pomodoro',
    startedAtMs: null,
    accumulatedSeconds: 180,
    lastActiveAtMs: null,
    ownerTabId: null,
    currentTabId: 'tab-B',
    nowMs: tStart,
    pauseOnClose: true,
    unloadedAtMs: null,
  });
  assert.equal(corruptedRunning.shouldAutoPause, true);
  assert.equal(corruptedRunning.reason, 'stale_heartbeat');
  assert.equal(corruptedRunning.recoveredAccumulatedSeconds, 180);
  assert.equal(corruptedRunning.pausedAtMs, tStart);
});

test('buildDailyPomodoroCyclesSummary: ordena sessões Pomodoro do dia, exclui secas/cronômetro/outras datas e expande bônus', () => {
  const mkSession = (
    id: string,
    overrides: Partial<StudySession>
  ): StudySession => ({
    id,
    user_id: 'u1',
    area: 'Clínica Médica',
    subject_name: 'Cardiologia',
    mode: 'pomodoro',
    status: 'completed',
    duration_seconds: 1500,
    planned_seconds: 1500,
    trees_earned: 1,
    session_date: '2026-11-30',
    started_at: '2026-11-30T10:00:00Z',
    ended_at: '2026-11-30T10:25:00Z',
    created_at: '2026-11-30T10:25:00Z',
    ...overrides,
  });

  const sessions: StudySession[] = [
    // Outro dia -> ignorada
    mkSession('s-yesterday', { session_date: '2026-11-29', area: 'Pediatria' }),
    // Desistência (galho seco) -> ignorada
    mkSession('s-withered', { status: 'withered', area: 'Cirurgia' }),
    // Cronômetro livre -> ignorado
    mkSession('s-stopwatch', { mode: 'stopwatch', area: 'Medicina Preventiva' }),
    // 2ª cronológica hoje
    mkSession('s-2', {
      area: 'Cirurgia',
      subject_name: 'Trauma',
      started_at: '2026-11-30T11:00:00Z',
    }),
    // 1ª cronológica hoje
    mkSession('s-1', {
      area: 'Clínica Médica',
      subject_name: 'IC',
      started_at: '2026-11-30T09:00:00Z',
    }),
  ];

  const summary = buildDailyPomodoroCyclesSummary({
    sessions,
    todayDate: '2026-11-30',
    dailyGoal: 4,
    isFocusActive: true,
    activeArea: 'Pediatria',
    activeSubjectName: 'Bronquiolite',
    activeProgressRatio: 0.42,
  });

  assert.equal(summary.completedCount, 2);
  assert.equal(summary.dailyGoal, 4);
  assert.equal(summary.goalReached, false);
  assert.equal(summary.currentCycleNumber, 3);
  assert.equal(summary.squares.length, 4);
  assert.equal(summary.squares[0].state, 'completed');
  assert.equal(summary.squares[0].area, 'Clínica Médica');
  assert.equal(summary.squares[1].state, 'completed');
  assert.equal(summary.squares[1].area, 'Cirurgia');
  assert.equal(summary.squares[2].state, 'active');
  assert.equal(summary.squares[2].area, 'Pediatria');
  assert.equal(summary.squares[2].progressRatio, 0.42);
  assert.equal(summary.squares[3].state, 'empty');

  // Expansão automática para ciclos bônus (4 concluídos + 1 ativo = 5 quadradinhos)
  const bonusSessions: StudySession[] = [
    ...sessions,
    mkSession('s-3', { area: 'Pediatria', started_at: '2026-11-30T13:00:00Z' }),
    mkSession('s-4', { area: 'Ginecologia e Obstetrícia', started_at: '2026-11-30T14:00:00Z' }),
  ];
  const bonusSummary = buildDailyPomodoroCyclesSummary({
    sessions: bonusSessions,
    todayDate: '2026-11-30',
    dailyGoal: 4,
    isFocusActive: true,
    activeArea: 'Medicina Preventiva',
    activeProgressRatio: 0.1,
  });

  assert.equal(bonusSummary.completedCount, 4);
  assert.equal(bonusSummary.goalReached, true);
  assert.equal(bonusSummary.squares.length, 5);
  assert.equal(bonusSummary.squares[4].isBonus, true);
  assert.equal(bonusSummary.squares[4].state, 'active');
  assert.equal(bonusSummary.squares[4].cycleNumber, 5);
});

test('computeNextBreakDurationMinutes: pausa curta nos ciclos 1-3 e Pausa Longa no 4º e 8º ciclos', () => {
  for (const before of [0, 1, 2, 4, 5, 6]) {
    const res = computeNextBreakDurationMinutes({
      completedFocusCountBeforeThis: before,
      shortBreakMinutes: 5,
      longBreakEnabled: true,
      longBreakMinutes: 15,
    });
    assert.equal(res.isLongBreak, false);
    assert.equal(res.breakMinutes, 5);
  }

  for (const before of [3, 7]) {
    const res = computeNextBreakDurationMinutes({
      completedFocusCountBeforeThis: before,
      shortBreakMinutes: 5,
      longBreakEnabled: true,
      longBreakMinutes: 20,
    });
    assert.equal(res.isLongBreak, true);
    assert.equal(res.breakMinutes, 20);
    assert.equal(res.nextCompletedCount, before + 1);
  }

  const disabledLong = computeNextBreakDurationMinutes({
    completedFocusCountBeforeThis: 3,
    shortBreakMinutes: 7,
    longBreakEnabled: false,
    longBreakMinutes: 15,
  });
  assert.equal(disabledLong.isLongBreak, false);
  assert.equal(disabledLong.breakMinutes, 7);
});

test('evaluatePomodoroAutoTransition: switches independentes e trava anti-esquecimento ao fechar bateria', () => {
  // Tudo desligado -> pausa e espera clique humano
  const manualFocus = evaluatePomodoroAutoTransition({
    finishedPhase: 'focus',
    autoStartBreak: false,
    autoStartFocus: false,
    autoFocusCyclesSinceInteraction: 0,
    dailyCycleGoal: 4,
  });
  assert.deepEqual(manualFocus, {
    nextPhase: 'break',
    nextStatus: 'idle',
    nextAutoFocusCycles: 0,
    hitSafetyCap: false,
  });

  // Só Auto-Pausa ligado
  const onlyAutoBreak = evaluatePomodoroAutoTransition({
    finishedPhase: 'focus',
    autoStartBreak: true,
    autoStartFocus: false,
    autoFocusCyclesSinceInteraction: 1,
    dailyCycleGoal: 4,
  });
  assert.equal(onlyAutoBreak.nextPhase, 'break');
  assert.equal(onlyAutoBreak.nextStatus, 'running');
  assert.equal(onlyAutoBreak.hitSafetyCap, false);

  // Só Auto-Foco ligado no fim da pausa
  const onlyAutoFocus = evaluatePomodoroAutoTransition({
    finishedPhase: 'break',
    autoStartBreak: false,
    autoStartFocus: true,
    autoFocusCyclesSinceInteraction: 2,
    dailyCycleGoal: 4,
  });
  assert.equal(onlyAutoFocus.nextPhase, 'focus');
  assert.equal(onlyAutoFocus.nextStatus, 'running');
  assert.equal(onlyAutoFocus.hitSafetyCap, false);

  // Ambos ligados no 3º de 4 ciclos -> continua automático
  const beforeCap = evaluatePomodoroAutoTransition({
    finishedPhase: 'focus',
    autoStartBreak: true,
    autoStartFocus: true,
    autoFocusCyclesSinceInteraction: 2,
    dailyCycleGoal: 4,
  });
  assert.equal(beforeCap.nextStatus, 'running');
  assert.equal(beforeCap.nextAutoFocusCycles, 3);
  assert.equal(beforeCap.hitSafetyCap, false);

  // Ambos ligados no 4º de 4 ciclos -> aciona trava de segurança!
  const atCap = evaluatePomodoroAutoTransition({
    finishedPhase: 'focus',
    autoStartBreak: true,
    autoStartFocus: true,
    autoFocusCyclesSinceInteraction: 3,
    dailyCycleGoal: 4,
  });
  assert.equal(atCap.nextPhase, 'break');
  assert.equal(atCap.nextStatus, 'idle');
  assert.equal(atCap.nextAutoFocusCycles, 0);
  assert.equal(atCap.hitSafetyCap, true);
});

test('approval-radar: normalizeCanonicalArea e getReferenceCutoff calibram bancas e especialidades', () => {
  assert.equal(normalizeCanonicalArea('Cirurgia'), 'Cirurgia Geral');
  assert.equal(normalizeCanonicalArea('GO'), 'Ginecologia e Obstetrícia');
  assert.equal(normalizeCanonicalArea('Medicina Preventiva'), 'Medicina Preventiva');

  const uspDerm = getReferenceCutoff('usp-sp', 'Dermatologia');
  const susMfc = getReferenceCutoff('sus-sp', 'Medicina de Família e Comunidade');
  const revalida = getReferenceCutoff('revalida', 'Clínica Médica');

  assert.ok(uspDerm.cutoff > susMfc.cutoff);
  assert.equal(revalida.cutoff, 68);
});

test('approval-radar: projeção multi-banca FSRS-6 no Dia D, fusão com simulados e confiança crescente', () => {
  const mkTopic = (id: string, area: string, subject: string, pct: number, initDate: string): StudyTopic => ({
    id,
    user_id: 'u1',
    area,
    subject_name: subject,
    initial_date: initDate,
    initial_questions: 30,
    initial_correct: Math.round((pct / 100) * 30),
    initial_percentage: pct,
    created_at: `${initDate}T10:00:00Z`,
  });

  const topics: StudyTopic[] = [
    mkTopic('t1', 'Clínica Médica', 'Diabetes Mellitus e Hipertensão', 82, '2026-10-01'),
    mkTopic('t2', 'Cirurgia', 'ATLS, Trauma Torácico e Abdominal', 76, '2026-10-10'),
    mkTopic('t3', 'Pediatria', 'Reanimação Neonatal', 84, '2026-10-20'),
    mkTopic('t4', 'Ginecologia e Obstetrícia', 'Pré-Eclâmpsia', 60, '2026-10-25'),
    mkTopic('t5', 'Medicina Preventiva', 'Políticas Públicas do SUS', 88, '2026-11-01'),
  ];

  const reviews: TopicReview[] = [
    {
      id: 'r1',
      topic_id: 't1',
      user_id: 'u1',
      review_number: 1,
      scheduled_date: '2026-10-08',
      completed_date: '2026-10-08',
      questions_done: 20,
      questions_correct: 17,
      percentage: 85,
      created_at: '2026-10-01T10:00:00Z',
    },
  ];

  const errorLogs: ErrorLog[] = [
    {
      id: 'e1',
      user_id: 'u1',
      topic_id: 't4',
      cause: 'Lacuna teórica',
      concept_summary: 'Critérios de gravidade na pré-eclâmpsia',
      is_reviewed: false,
      created_at: '2026-10-26T10:00:00Z',
    },
  ];

  const mockExams: MockExam[] = [
    {
      id: 'm1',
      user_id: 'u1',
      exam_name: 'Simulado ENARE 1',
      exam_date: '2026-11-28',
      total_questions: 100,
      correct_answers: 79,
      score_percentage: 79,
      created_at: '2026-11-28T10:00:00Z',
    },
  ];

  const instExams: InstitutionExam[] = [
    {
      id: 'i1',
      user_id: 'u1',
      institution_name: 'USP-SP 2025',
      exam_year: 2025,
      score_percentage: 72,
      created_at: '2026-11-20T10:00:00Z',
    },
  ];

  const mem = estimateTopicMemoryStates({
    topics,
    reviews,
    errorLogs,
    examDate: '2027-03-15',
    todayDate: '2026-12-05',
  });
  assert.equal(mem.length, 5);

  const projEnare = computeBancaApprovalProjection({
    bancaSlug: 'enare',
    specialty: 'Anestesiologia',
    examDate: '2027-03-15',
    topics,
    reviews,
    mockExams,
    institutionExams: instExams,
    prevalentTopics: [],
    errorLogs,
    memoryStates: mem,
    todayDate: '2026-12-05',
  });

  assert.ok(projEnare.projectedAtExamWithFsrs >= projEnare.projectedToday);
  assert.ok(projEnare.projectedAtExamNoReview <= projEnare.projectedToday);
  assert.equal(projEnare.trajectoryPoints.length, 7);
  assert.equal(projEnare.areaProjections.length, 5);
  assert.ok(projEnare.studiedHighYieldCount >= 2);
});

test('approval-radar: GPS de ROI, Simulador E se? e Triage Reta Final priorizam alta prevalência e risco', () => {
  const highRiskTopic: StudyTopic = {
    id: 't-high',
    user_id: 'u1',
    area: 'Ginecologia e Obstetrícia',
    subject_name: 'Pré-Eclâmpsia',
    initial_date: '2026-10-01',
    initial_questions: 20,
    initial_correct: 10,
    initial_percentage: 50,
    created_at: '2026-10-01T10:00:00Z',
  };
  const lowRiskTopic: StudyTopic = {
    id: 't-low',
    user_id: 'u1',
    area: 'Medicina Preventiva',
    subject_name: 'Assunto Raro Dominado',
    initial_date: '2026-11-25',
    initial_questions: 20,
    initial_correct: 19,
    initial_percentage: 95,
    created_at: '2026-11-25T10:00:00Z',
  };

  const prevalent: PrevalentTopic[] = [
    {
      id: 'p1',
      area: 'Ginecologia e Obstetrícia',
      subject_name: 'Pré-Eclâmpsia',
      prevalence_level: 'ALTA',
      rank_order: 1,
      created_at: '2026-10-01T10:00:00Z',
    },
  ];
  const errorLogs: ErrorLog[] = [
    {
      id: 'e1',
      user_id: 'u1',
      topic_id: 't-high',
      cause: 'Lacuna teórica',
      concept_summary: 'Sulfato de magnésio',
      is_reviewed: false,
      created_at: '2026-10-02T10:00:00Z',
    },
  ];

  const mem = estimateTopicMemoryStates({
    topics: [highRiskTopic, lowRiskTopic],
    reviews: [],
    errorLogs,
    examDate: '2027-02-01',
    todayDate: '2026-12-05',
  });

  const proj = computeBancaApprovalProjection({
    bancaSlug: 'usp-sp',
    specialty: 'Clínica Médica',
    examDate: '2027-02-01',
    topics: [highRiskTopic, lowRiskTopic],
    reviews: [],
    mockExams: [],
    institutionExams: [],
    prevalentTopics: prevalent,
    errorLogs,
    memoryStates: mem,
    todayDate: '2026-12-05',
  });

  const levers = computeRoiLevers({
    bancaSlug: 'usp-sp',
    memoryStates: mem,
    prevalentTopics: prevalent,
    topTopicStatuses: proj.topTopicStatuses,
    limit: 6,
  });
  assert.ok(levers.length >= 2);
  const sim = simulateWhatIfScore(74, 80, levers.slice(0, 4));
  assert.ok(sim.simulatedScore > 74);
  assert.ok(sim.totalGainPoints > 0);
  assert.ok(sim.totalHours > 0);

  const highScore = scoreReviewForTriageMode({
    topic: highRiskTopic,
    review: {
      id: 'r-h',
      topic_id: 't-high',
      user_id: 'u1',
      review_number: 1,
      scheduled_date: '2026-11-30',
      completed_date: null,
      questions_done: null,
      questions_correct: null,
      percentage: null,
      created_at: '2026-10-01T10:00:00Z',
    },
    bancaSlug: 'usp-sp',
    prevalentTopics: prevalent,
    errorLogs,
    memoryState: mem.find(m => m.topicId === 't-high'),
    todayDate: '2026-12-05',
  });

  const lowScore = scoreReviewForTriageMode({
    topic: lowRiskTopic,
    review: {
      id: 'r-l',
      topic_id: 't-low',
      user_id: 'u1',
      review_number: 1,
      scheduled_date: '2026-12-05',
      completed_date: null,
      questions_done: null,
      questions_correct: null,
      percentage: null,
      created_at: '2026-11-25T10:00:00Z',
    },
    bancaSlug: 'usp-sp',
    prevalentTopics: prevalent,
    errorLogs,
    memoryState: mem.find(m => m.topicId === 't-low'),
    todayDate: '2026-12-05',
  });

  assert.ok(highScore.priorityScore > lowScore.priorityScore);
  assert.equal(highScore.tier, 'critico');
});

console.log(`\nTodos os ${passed} testes passaram com 100% de sucesso!`);
