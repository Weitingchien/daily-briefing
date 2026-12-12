export const briefingRunRetentionDays = 3

export const briefingRunStages = [
  'starting',
  'loading_preferences',
  'checking_service',
  'collecting_candidates',
  'checking_sources',
  'publishing',
] as const

export const briefingRunUpdatableStages = [
  'loading_preferences',
  'checking_service',
  'collecting_candidates',
  'checking_sources',
  'publishing',
] as const

export type BriefingRunStage = typeof briefingRunStages[number]
export type BriefingRunUpdatableStage = typeof briefingRunUpdatableStages[number]

export const briefingRunCompletionOutcomes = [
  'no_keywords',
  'no_new_content',
  'preferences_unavailable',
  'service_unavailable',
  'search_failed',
  'source_check_failed',
  'publish_failed',
] as const

export const briefingRunOutcomes = [...briefingRunCompletionOutcomes, 'published', 'unchanged'] as const
export type BriefingRunCompletionOutcome = typeof briefingRunCompletionOutcomes[number]
export type BriefingRunOutcome = typeof briefingRunOutcomes[number]

const outcomeDetails = {
  no_keywords: { status: 'skipped', stage: 'loading_preferences' },
  no_new_content: { status: 'skipped', stage: 'collecting_candidates' },
  preferences_unavailable: { status: 'failed', stage: 'loading_preferences' },
  service_unavailable: { status: 'failed', stage: 'checking_service' },
  search_failed: { status: 'failed', stage: 'collecting_candidates' },
  source_check_failed: { status: 'failed', stage: 'checking_sources' },
  publish_failed: { status: 'failed', stage: 'publishing' },
  published: { status: 'published', stage: 'publishing' },
  unchanged: { status: 'published', stage: 'publishing' },
} as const satisfies Record<BriefingRunOutcome, { status: string; stage: BriefingRunStage }>

export interface BriefingRunStart {
  runId: string
  targetEditionDate: string
  trigger: 'scheduled' | 'manual'
}

export interface BriefingRun extends BriefingRunStart {
  status: ReturnType<typeof briefingRunDetails>['status']
  stage: BriefingRunStage
  startedAt: string
  stageUpdatedAt: string | null
  finishedAt: string | null
  outcome: BriefingRunOutcome | null
}

export function isBriefingRunId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length === 36
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

export function isBriefingRunStage(value: unknown): value is BriefingRunStage {
  return briefingRunStages.some((stage) => stage === value)
}

export function isBriefingRunUpdatableStage(value: unknown): value is BriefingRunUpdatableStage {
  return briefingRunUpdatableStages.some((stage) => stage === value)
}

export function briefingRunStageOrder(stage: BriefingRunStage): number {
  return briefingRunStages.indexOf(stage)
}

export function isBriefingRunCompletionOutcome(value: unknown): value is BriefingRunCompletionOutcome {
  return briefingRunCompletionOutcomes.some((outcome) => outcome === value)
}

export function isBriefingRunOutcome(value: unknown): value is BriefingRunOutcome {
  return typeof value === 'string' && Object.hasOwn(outcomeDetails, value)
}

export function briefingRunDetails(
  outcome: BriefingRunOutcome | null,
  stage: BriefingRunStage = 'starting',
) {
  return outcome === null
    ? { status: 'running', stage } as const
    : outcomeDetails[outcome]
}
