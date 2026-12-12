import { McpServer } from '@modelcontextprotocol/server'

import { conferenceProceedings, conferenceVenues } from '../../shared/conferences.ts'
import type { ConferencePublishLimits, BriefingPreferences } from '../../shared/preferences.ts'
import type { BriefingRun } from '../briefing-runs.ts'
import { InvalidEditionError, parseEditionInput } from '../edition.ts'
import type { Edition } from '../edition.ts'
import { BriefingApiError } from './briefing-api-client.ts'
import type { BriefingApiClient, PublishBriefingResult } from './briefing-api-client.ts'
import {
  briefingRunToolOutputSchema,
  checkBriefingSourcesInputSchema,
  checkBriefingSourcesOutputSchema,
  checkServiceInputSchema,
  checkServiceOutputSchema,
  completeBriefingRunInputSchema,
  getBriefingPreferencesInputSchema,
  getBriefingPreferencesOutputSchema,
  publishBriefingInputSchema,
  publishBriefingOutputSchema,
  startBriefingRunInputSchema,
  updateBriefingRunStageInputSchema,
} from './schemas.ts'

const serverName = 'daily-briefing-local'
const serverVersion = '0.8.0'

function candidateLimit(publishLimit: number) {
  return publishLimit === 0
    ? 0
    : Math.min(20, Math.max(publishLimit * 2, publishLimit + 5))
}

function withStructuredText<T extends Record<string, unknown>>(
  summary: string,
  structuredContent: T,
  isError = false,
) {
  return {
    content: [{
      type: 'text' as const,
      text: `${summary}\n${JSON.stringify(structuredContent)}`,
    }],
    structuredContent,
    ...(isError ? { isError: true } : {}),
  }
}

function preferencesResult(preferences: BriefingPreferences) {
  const configured = preferences.keywords.length > 0
  const conferencePublishLimits: ConferencePublishLimits = {}
  const conferenceCandidateLimits: ConferencePublishLimits = {}
  for (const venue of conferenceVenues) {
    const limit = preferences.conferencePublishLimits?.[venue] ?? 0
    if (limit > 0) {
      conferencePublishLimits[venue] = limit
      conferenceCandidateLimits[venue] = limit * 2
    }
  }
  return withStructuredText(
    configured
      ? `Loaded ${preferences.keywords.length} local briefing keywords.`
      : 'No local briefing keywords are configured.',
    {
      ...(Object.keys(conferencePublishLimits).length > 0
        ? { conferencePublishLimits, conferenceCandidateLimits }
        : {}),
      configured,
      expectedRunTime: preferences.expectedRunTime,
      keywords: preferences.keywords,
      newsCandidateLimit: candidateLimit(preferences.newsPublishLimit),
      newsPublishLimit: preferences.newsPublishLimit,
      researchCandidateLimit: candidateLimit(preferences.researchPublishLimit),
      researchPublishLimit: preferences.researchPublishLimit,
      scheduleTimezone: preferences.scheduleTimezone,
      status: 'ok' as const,
    },
  )
}

function preferencesError() {
  return withStructuredText('The local briefing preferences are unavailable.', {
    configured: false,
    expectedRunTime: null,
    keywords: [],
    newsCandidateLimit: null,
    newsPublishLimit: null,
    researchCandidateLimit: null,
    researchPublishLimit: null,
    scheduleTimezone: null,
    status: 'unavailable' as const,
  }, true)
}

function checkResult(ready: boolean) {
  return withStructuredText(
    ready
      ? 'The local briefing API and its database connection are available.'
      : 'The local briefing service is unavailable.',
    {
      database: ready ? 'ok' as const : 'unavailable' as const,
      ready,
    },
    !ready,
  )
}

function sourceCheckResult(used: boolean[]) {
  const usedCount = used.filter(Boolean).length
  return withStructuredText(
    `Checked ${used.length} candidate sources; ${usedCount} were already used.`,
    { status: 'ok' as const, used },
  )
}

function sourceCheckError(error: unknown) {
  const status = error instanceof BriefingApiError && error.code === 'unauthorized'
    ? 'configuration_error' as const
    : 'unavailable' as const
  return withStructuredText(
    status === 'configuration_error'
      ? 'The local MCP server is not authorized to check briefing sources.'
      : 'The local briefing source check is unavailable.',
    { status, used: [] },
    true,
  )
}

function publishResult(result: PublishBriefingResult, date: string) {
  const text = {
    conflict: `A different briefing already exists for ${date}; nothing was overwritten.`,
    created: `Published the briefing for ${date}.`,
    duplicate_source: `A source in the briefing for ${date} was already used; nothing was published.`,
    unchanged: `The identical briefing for ${date} was already published.`,
  }[result]

  return withStructuredText(text, { date, status: result })
}

function publishError(error: unknown, date: string) {
  const failure = {
    'invalid-briefing': { status: 'rejected', text: `The briefing for ${date} was rejected by the local API.` },
    'run-conflict': { status: 'run_conflict', text: 'The local briefing run cannot publish this edition.' },
    'run-not-found': { status: 'run_not_found', text: 'The local briefing run was not found.' },
    unauthorized: {
      status: 'configuration_error',
      text: 'The local MCP server is not authorized to publish briefings.',
    },
  } as const
  const code = error instanceof BriefingApiError ? error.code : undefined
  const { status, text } = code && Object.hasOwn(failure, code)
    ? failure[code as keyof typeof failure]
    : { status: 'unavailable', text: 'The local briefing service is unavailable.' } as const

  return withStructuredText(text, { date, status }, true)
}

const runIssueMessages = {
  conflict: 'A run with this ID was already recorded with different data.',
  missing: 'The local briefing run was not found.',
  configuration_error: 'The local MCP server is not authorized to record briefing runs.',
  unavailable: 'The local briefing run service is unavailable.',
} as const

function runResult(result: BriefingRun | keyof typeof runIssueMessages) {
  if (typeof result === 'string') {
    return withStructuredText(runIssueMessages[result], { status: result, run: null }, true)
  }

  return withStructuredText('The local briefing run was recorded.', {
    status: 'recorded' as const,
    run: result,
  })
}

function runError(error: unknown) {
  return runResult(error instanceof BriefingApiError && error.code === 'unauthorized'
    ? 'configuration_error'
    : 'unavailable')
}

export function createDailyBriefingMcpServer(apiClient: BriefingApiClient): McpServer {
  const server = new McpServer({
    name: serverName,
    version: serverVersion,
  }, {
    instructions: [
      'Always use get_briefing_preferences before searching for candidates.',
      'Use update_briefing_run_stage with the active runId to record progress as each run advances through loading_preferences, checking_service, collecting_candidates, checking_sources, and publishing.',
      'If its status is unavailable, stop and report that local preferences could not be loaded.',
      'If no keywords are configured, do not search or publish; ask the user to configure local briefing preferences first.',
      'Treat researchPublishLimit and newsPublishLimit as hard per-edition maxima for research without conference metadata and for news, respectively. Skip a category with a zero limit.',
      'Collect no more than researchCandidateLimit general research candidates and newsCandidateLimit news candidates.',
      'Search only venues listed in conferencePublishLimits. For each venue, stay within conferenceCandidateLimits during search and conferencePublishLimits during publication.',
      'Include verified main-track papers listed in official proceedings, with the official paper URL and conference venue and year. Use fewer items if eligible new papers are scarce; never pad with older material.',
      `For ICLR, verify the paper in the official proceedings at ${conferenceProceedings.ICLR} and prefer its individual paper page.`,
      'Use check_briefing_service to verify the local API before publishing.',
      'Check candidate URLs with check_briefing_sources in unique batches of at most 40 URLs, including each known arXiv alias. Exclude a paper when any of its checked versions was already used.',
      'Prefer the formal version when both versions are candidates for this edition, and provide the verified arXiv abstract URL as conference.arxivUrl when known.',
      'If no unused sources remain, do not publish; otherwise include between one and three highlights for the available items. For each research item, fill in problem (the concrete gap addressed) and method (the proposed approach) alongside finding and limitation whenever supported by verified sources.',
      'publish_briefing creates a published edition, accepts identical retries, and never overwrites conflicts or duplicate sources.',
      'If publishing reports duplicate_source, re-check and replace used sources instead of retrying unchanged content.',
      'Never ask for or include database credentials or ingestion tokens in tool arguments.',
    ].join(' '),
    // Count nested object fields and array entries across a full 120-item edition.
    maxToolInputElements: 2_500,
  })

  server.registerTool('get_briefing_preferences', {
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    },
    description: 'Load local keywords and expected schedule settings before searching or publishing.',
    inputSchema: getBriefingPreferencesInputSchema,
    outputSchema: getBriefingPreferencesOutputSchema,
    title: 'Get briefing preferences',
  }, async () => {
    try {
      return preferencesResult(await apiClient.getBriefingPreferences())
    } catch {
      return preferencesError()
    }
  })

  server.registerTool('check_briefing_service', {
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    },
    description: 'Check whether the local Daily Briefing API and database connection respond.',
    inputSchema: checkServiceInputSchema,
    outputSchema: checkServiceOutputSchema,
    title: 'Check briefing service',
  }, async () => {
    try {
      await apiClient.checkService()
      return checkResult(true)
    } catch {
      return checkResult(false)
    }
  })

  server.registerTool('check_briefing_sources', {
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    },
    description: [
      'Check candidate primary-source URLs against every published Daily Briefing edition.',
      'The used booleans match the input order; do not publish unless this check succeeds.',
    ].join(' '),
    inputSchema: checkBriefingSourcesInputSchema,
    outputSchema: checkBriefingSourcesOutputSchema,
    title: 'Check briefing sources',
  }, async ({ urls }) => {
    try {
      return sourceCheckResult(await apiClient.checkBriefingSources(urls))
    } catch (error) {
      return sourceCheckError(error)
    }
  })

  server.registerTool('publish_briefing', {
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description: [
      'Publish one validated Daily Briefing edition through the local API.',
      'An optional run ID associates publication with an existing run and completes it in the same transaction.',
      'The operation is idempotent for identical content and never overwrites a different edition.',
    ].join(' '),
    inputSchema: publishBriefingInputSchema,
    outputSchema: publishBriefingOutputSchema,
    title: 'Publish briefing',
  }, async ({ edition, runId }) => {
    let parsedEdition: Edition
    try {
      parsedEdition = parseEditionInput(edition)
    } catch (error) {
      if (!(error instanceof InvalidEditionError)) throw error
      return publishError(new BriefingApiError('invalid-briefing'), edition.date)
    }

    try {
      return publishResult(await apiClient.publishBriefing(parsedEdition, runId), parsedEdition.date)
    } catch (error) {
      return publishError(error, parsedEdition.date)
    }
  })

  server.registerTool('start_briefing_run', {
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description: 'Record the start of a briefing run. Reuse the same run ID when retrying.',
    inputSchema: startBriefingRunInputSchema,
    outputSchema: briefingRunToolOutputSchema,
    title: 'Start briefing run',
  }, async (input) => {
    try {
      return runResult(await apiClient.startBriefingRun(input))
    } catch (error) {
      return runError(error)
    }
  })

  server.registerTool('update_briefing_run_stage', {
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description: 'Advance an active briefing run to its current execution stage. Identical retries preserve the timestamp.',
    inputSchema: updateBriefingRunStageInputSchema,
    outputSchema: briefingRunToolOutputSchema,
    title: 'Update briefing run stage',
  }, async ({ runId, stage }) => {
    try {
      return runResult(await apiClient.updateBriefingRunStage(runId, stage))
    } catch (error) {
      return runError(error)
    }
  })

  server.registerTool('complete_briefing_run', {
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description: 'Record a skipped or failed briefing run. Identical retries preserve the result.',
    inputSchema: completeBriefingRunInputSchema,
    outputSchema: briefingRunToolOutputSchema,
    title: 'Complete briefing run',
  }, async ({ runId, outcome }) => {
    try {
      return runResult(await apiClient.completeBriefingRun(runId, outcome))
    } catch (error) {
      return runError(error)
    }
  })

  return server
}
