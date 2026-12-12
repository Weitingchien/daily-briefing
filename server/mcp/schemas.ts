import { z } from 'zod'

import { conferenceVenues } from '../../shared/conferences.ts'
import { maximumResearchItems } from '../../shared/edition.ts'
import { maximumBriefingPublishLimit } from '../../shared/preferences.ts'
import {
  briefingRunCompletionOutcomes,
  briefingRunDetails,
  briefingRunOutcomes,
  briefingRunStages,
  briefingRunUpdatableStages,
  isBriefingRunId,
} from '../briefing-runs.ts'
import { isEditionDate, parseEditionInput } from '../edition.ts'

const nonBlankText = z.string().min(1).refine((value) => value.trim().length > 0, {
  message: 'Text must contain a non-whitespace character.',
})

const editionDate = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.')
  .refine(isEditionDate, 'Use a valid calendar date.')

const httpUrl = z.string().url().refine((value) => {
  if (!URL.canParse(value)) return false
  const protocol = new URL(value).protocol
  return protocol === 'http:' || protocol === 'https:'
}, 'Use an HTTP or HTTPS URL.')

const highlightSchema = z.strictObject({
  id: nonBlankText,
  kind: z.enum(['research', 'news']),
  summary: nonBlankText,
  title: nonBlankText,
})

const researchItemSchema = z.strictObject({
  category: z.enum(['預印本', '會議論文', '研究更新']),
  codeUrl: httpUrl.optional(),
  conference: z.strictObject({
    arxivUrl: httpUrl.optional().describe('Known arXiv abstract URL for the same paper, if verified.'),
    venue: z.enum(conferenceVenues),
    year: z.number().int().min(1900).max(9999),
  }).optional().describe('Official main-track publication metadata for a tracked conference paper.'),
  finding: nonBlankText,
  id: nonBlankText,
  limitation: nonBlankText,
  method: nonBlankText.optional().describe('The proposed approach, architecture, or mechanism.'),
  originalTitle: nonBlankText,
  problem: nonBlankText.optional().describe('The concrete problem or limitation in prior work this paper addresses.'),
  publishedOn: editionDate,
  source: nonBlankText,
  summary: nonBlankText,
  title: nonBlankText,
  url: httpUrl,
})

const newsItemSchema = z.strictObject({
  category: z.enum(['AI', '軟體工程', '科技']),
  id: nonBlankText,
  impact: nonBlankText,
  publishedOn: editionDate,
  source: nonBlankText,
  summary: nonBlankText,
  title: nonBlankText,
  url: httpUrl,
})

export const editionSchema = z.strictObject({
  date: editionDate.describe('The Asia/Taipei edition date in YYYY-MM-DD format.'),
  highlights: z.array(highlightSchema).min(1).max(3),
  intro: nonBlankText,
  news: z.array(newsItemSchema).max(maximumBriefingPublishLimit),
  research: z.array(researchItemSchema).max(maximumResearchItems),
  title: nonBlankText,
}).superRefine((edition, context) => {
  try {
    parseEditionInput(edition)
  } catch {
    context.addIssue({
      code: 'custom',
      message: 'Check item IDs, conference metadata, group counts, and highlight references.',
    })
  }
})

export const checkServiceInputSchema = z.strictObject({})

export const checkServiceOutputSchema = z.strictObject({
  database: z.enum(['ok', 'unavailable']),
  ready: z.boolean(),
})

export const getBriefingPreferencesInputSchema = z.strictObject({})

// A description keeps Zod from compacting these branches into a type array.
const nullableString = z.union([
  z.string(),
  z.null().describe('The local briefing preferences are unavailable.'),
])

export const getBriefingPreferencesOutputSchema = z.strictObject({
  conferenceCandidateLimits: z.partialRecord(
    z.enum(conferenceVenues), z.number().int().min(1).max(maximumBriefingPublishLimit * 2),
  ).optional(),
  conferencePublishLimits: z.partialRecord(
    z.enum(conferenceVenues), z.number().int().min(1).max(maximumBriefingPublishLimit),
  ).optional(),
  configured: z.boolean(),
  expectedRunTime: nullableString,
  keywords: z.array(nonBlankText).max(20),
  newsCandidateLimit: z.number().int().min(0).max(20).nullable(),
  newsPublishLimit: z.number().int().min(0).max(10).nullable(),
  researchCandidateLimit: z.number().int().min(0).max(20).nullable(),
  researchPublishLimit: z.number().int().min(0).max(10).nullable(),
  scheduleTimezone: nullableString,
  status: z.enum(['ok', 'unavailable']),
})

export const checkBriefingSourcesInputSchema = z.strictObject({
  urls: z.array(httpUrl).min(1).max(40).superRefine((urls, context) => {
    const seen = new Set<string>()
    for (const [index, url] of urls.entries()) {
      if (seen.has(url)) {
        context.addIssue({
          code: 'custom',
          message: 'Each candidate URL must be unique.',
          path: [index],
        })
      }
      seen.add(url)
    }
  }),
})

export const checkBriefingSourcesOutputSchema = z.strictObject({
  status: z.enum(['ok', 'configuration_error', 'unavailable']),
  used: z.array(z.boolean()).max(40),
})

const runId = z.uuidv4().refine(isBriefingRunId)

export const publishBriefingInputSchema = z.strictObject({
  edition: editionSchema,
  runId: runId.optional().describe('The existing run to complete when the briefing is published.'),
})

export const publishBriefingOutputSchema = z.strictObject({
  date: editionDate,
  status: z.enum([
    'created',
    'unchanged',
    'conflict',
    'duplicate_source',
    'run_not_found',
    'run_conflict',
    'rejected',
    'configuration_error',
    'unavailable',
  ]),
})

const runOutcome = z.enum(briefingRunOutcomes)

export const startBriefingRunInputSchema = z.strictObject({
  runId: runId.describe('Generate a UUID v4 for this run and reuse it when retrying.'),
  targetEditionDate: editionDate,
  trigger: z.enum(['scheduled', 'manual']),
})

export const updateBriefingRunStageInputSchema = z.strictObject({
  runId,
  stage: z.enum(briefingRunUpdatableStages),
})

export const completeBriefingRunInputSchema = z.strictObject({
  runId,
  outcome: z.enum(briefingRunCompletionOutcomes),
})

export const briefingRunSchema = startBriefingRunInputSchema.extend({
  status: z.enum(['running', 'published', 'skipped', 'failed']),
  stage: z.enum(briefingRunStages),
  startedAt: z.iso.datetime(),
  stageUpdatedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  outcome: runOutcome.nullable(),
}).refine((run) => {
  const { status, stage } = briefingRunDetails(run.outcome, run.stage)
  const startedMs = Date.parse(run.startedAt)
  const stageUpdatedMs = run.stageUpdatedAt === null ? null : Date.parse(run.stageUpdatedAt)
  const finishedMs = run.finishedAt === null ? null : Date.parse(run.finishedAt)
  return run.status === status
    && run.stage === stage
    && ((run.finishedAt === null) === (run.outcome === null))
    && (run.outcome !== null || ((run.stage === 'starting') === (run.stageUpdatedAt === null)))
    && (stageUpdatedMs === null || stageUpdatedMs >= startedMs)
    && (finishedMs === null || (finishedMs >= startedMs && (stageUpdatedMs === null || finishedMs >= stageUpdatedMs)))
}, 'The run status, stage, outcome and timestamps must agree.')

export const briefingRunToolOutputSchema = z.strictObject({
  status: z.enum(['recorded', 'conflict', 'missing', 'configuration_error', 'unavailable']),
  run: briefingRunSchema.nullable(),
})
