export const qaEffortLevels = ['low', 'medium', 'high'] as const
export type QaEffort = typeof qaEffortLevels[number]

export interface ResearchQaCitation {
  index: number
  page: number
  lineStart: number
  lineEnd: number
  quote: string
  explanation: string
}

export interface ResearchQaModelOption {
  id: string
  label: string
  variants?: Partial<Record<QaEffort, string>>
}

export interface ResearchQaModelsResponse {
  defaultModelId: string | null
  defaultModelLabel: string
  models: ResearchQaModelOption[]
}

export interface ResearchQaTurn {
  id: string
  question: string
  answer: string
  citations: ResearchQaCitation[]
  effort: QaEffort
  model?: string
  askedAt: string
}

export interface ResearchQaSession {
  conversationId: string | null
  indexedPages: number
  indexedLines: number
  skippedReferences: boolean
  messages: ResearchQaTurn[]
  updatedAt: string | null
}

export interface AskResearchQuestionRequest {
  question: string
  effort?: QaEffort
  model?: string
  documentText?: string
  indexedPages?: number
  indexedLines?: number
  skippedReferences?: boolean
  resetConversation?: boolean
}

export class InvalidResearchQaError extends Error {
  constructor() {
    super('The research Q&A payload does not match the API contract.')
    this.name = 'InvalidResearchQaError'
  }
}

const effortSet = new Set<string>(qaEffortLevels)
const maximumQuestionLength = 2_000
const maximumDocumentTextLength = 260_000
const maximumAnswerLength = 16_000
const maximumQuoteLength = 2_000
const maximumExplanationLength = 2_000
const maximumCitationsPerTurn = 20
const maximumMessagesPerSession = 100
const maximumPageOrLine = 50_000

const askRequestAllowedKeys = new Set([
  'question',
  'effort',
  'model',
  'documentText',
  'indexedPages',
  'indexedLines',
  'skippedReferences',
  'resetConversation',
])
const citationAllowedKeys = new Set(['index', 'page', 'lineStart', 'lineEnd', 'quote', 'explanation'])
const turnAllowedKeys = new Set(['id', 'question', 'answer', 'citations', 'effort', 'model', 'askedAt'])
const sessionAllowedKeys = new Set([
  'conversationId',
  'indexedPages',
  'indexedLines',
  'skippedReferences',
  'messages',
  'updatedAt',
])
const modelOptionAllowedKeys = new Set(['id', 'label', 'variants'])
const modelsResponseAllowedKeys = new Set(['defaultModelId', 'defaultModelLabel', 'models'])
const modelIdPattern = /^[a-zA-Z0-9._:-]{1,80}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string'
    && value.length <= maxLength
    && !value.includes('\0')
    && !/\p{Surrogate}/u.test(value)
}

function isPositiveInt(value: unknown, max = maximumPageOrLine): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max
}

function isNonNegativeInt(value: unknown, max = maximumPageOrLine): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
}

function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)) {
    return false
  }
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19)
}

export function isQaEffort(value: unknown): value is QaEffort {
  return typeof value === 'string' && effortSet.has(value)
}

export function parseResearchQaCitation(value: unknown): ResearchQaCitation {
  if (!isRecord(value)) throw new InvalidResearchQaError()
  const keys = Object.keys(value)
  if (keys.length !== 6 || keys.some((key) => !citationAllowedKeys.has(key))) {
    throw new InvalidResearchQaError()
  }
  const { index, page, lineStart, lineEnd, quote, explanation } = value
  if (
    !isPositiveInt(index, 100)
    || !isPositiveInt(page, 2_000)
    || !isPositiveInt(lineStart, maximumPageOrLine)
    || !isPositiveInt(lineEnd, maximumPageOrLine)
    || lineEnd < lineStart
    || !isSafeString(quote, maximumQuoteLength) || quote.trim().length === 0
    || !isSafeString(explanation, maximumExplanationLength) || explanation.trim().length === 0
  ) {
    throw new InvalidResearchQaError()
  }
  return {
    index,
    page,
    lineStart,
    lineEnd,
    quote: quote.trim(),
    explanation: explanation.trim(),
  }
}

export function parseResearchQaTurn(value: unknown): ResearchQaTurn {
  if (!isRecord(value)) throw new InvalidResearchQaError()
  const keys = Object.keys(value)
  if (keys.length < 6 || keys.length > 7 || keys.some((key) => !turnAllowedKeys.has(key))) {
    throw new InvalidResearchQaError()
  }
  const { id, question, answer, citations, effort, model, askedAt } = value
  if (
    !isSafeString(id, 80) || id.trim().length === 0
    || !isSafeString(question, maximumQuestionLength) || question.trim().length === 0
    || !isSafeString(answer, maximumAnswerLength) || answer.trim().length === 0
    || !Array.isArray(citations) || citations.length > maximumCitationsPerTurn
    || !isQaEffort(effort)
    || (model !== undefined && (!isSafeString(model, 100) || model.trim().length === 0))
    || !isUtcTimestamp(askedAt)
  ) {
    throw new InvalidResearchQaError()
  }
  return {
    id: id.trim(),
    question: question.trim(),
    answer: answer.trim(),
    citations: citations.map(parseResearchQaCitation),
    effort,
    ...(model !== undefined ? { model: model.trim() } : {}),
    askedAt,
  }
}

export function parseResearchQaSession(value: unknown): ResearchQaSession {
  if (!isRecord(value)) throw new InvalidResearchQaError()
  const keys = Object.keys(value)
  if (keys.length !== 6 || keys.some((key) => !sessionAllowedKeys.has(key))) {
    throw new InvalidResearchQaError()
  }
  const {
    conversationId,
    indexedPages,
    indexedLines,
    skippedReferences,
    messages,
    updatedAt,
  } = value

  if (
    (conversationId !== null && (!isSafeString(conversationId, 160) || conversationId.trim().length === 0))
    || !isNonNegativeInt(indexedPages, 2_000)
    || !isNonNegativeInt(indexedLines, 500_000)
    || typeof skippedReferences !== 'boolean'
    || !Array.isArray(messages) || messages.length > maximumMessagesPerSession
    || (updatedAt !== null && !isUtcTimestamp(updatedAt))
  ) {
    throw new InvalidResearchQaError()
  }

  return {
    conversationId: conversationId === null ? null : conversationId.trim(),
    indexedPages,
    indexedLines,
    skippedReferences,
    messages: messages.map(parseResearchQaTurn),
    updatedAt,
  }
}

export function parseAskResearchQuestionRequest(value: unknown): AskResearchQuestionRequest {
  if (!isRecord(value)) throw new InvalidResearchQaError()
  const keys = Object.keys(value)
  if (keys.some((key) => !askRequestAllowedKeys.has(key))) {
    throw new InvalidResearchQaError()
  }
  const {
    question,
    effort,
    model,
    documentText,
    indexedPages,
    indexedLines,
    skippedReferences,
    resetConversation,
  } = value

  if (
    !isSafeString(question, maximumQuestionLength) || question.trim().length === 0
    || (effort !== undefined && !isQaEffort(effort))
    || (model !== undefined && (typeof model !== 'string' || !modelIdPattern.test(model.trim())))
    || (documentText !== undefined && (!isSafeString(documentText, maximumDocumentTextLength) || documentText.trim().length === 0))
    || (indexedPages !== undefined && !isNonNegativeInt(indexedPages, 2_000))
    || (indexedLines !== undefined && !isNonNegativeInt(indexedLines, 500_000))
    || (skippedReferences !== undefined && typeof skippedReferences !== 'boolean')
    || (resetConversation !== undefined && typeof resetConversation !== 'boolean')
  ) {
    throw new InvalidResearchQaError()
  }

  return {
    question: question.trim(),
    ...(effort !== undefined ? { effort } : {}),
    ...(model !== undefined ? { model: model.trim() } : {}),
    ...(documentText !== undefined ? { documentText: documentText.trim() } : {}),
    ...(indexedPages !== undefined ? { indexedPages } : {}),
    ...(indexedLines !== undefined ? { indexedLines } : {}),
    ...(skippedReferences !== undefined ? { skippedReferences } : {}),
    ...(resetConversation !== undefined ? { resetConversation } : {}),
  }
}

function parseResearchQaModelOption(value: unknown): ResearchQaModelOption {
  if (!isRecord(value)) throw new InvalidResearchQaError()
  const keys = Object.keys(value)
  if (keys.length < 2 || keys.length > 3 || keys.some((key) => !modelOptionAllowedKeys.has(key))) {
    throw new InvalidResearchQaError()
  }
  const { id, label, variants } = value
  if (
    typeof id !== 'string' || !modelIdPattern.test(id.trim())
    || !isSafeString(label, 100) || label.trim().length === 0
  ) {
    throw new InvalidResearchQaError()
  }

  let parsedVariants: Partial<Record<QaEffort, string>> | undefined
  if (variants !== undefined) {
    if (!isRecord(variants)) throw new InvalidResearchQaError()
    parsedVariants = {}
    for (const [key, variantId] of Object.entries(variants)) {
      if (!isQaEffort(key) || typeof variantId !== 'string' || !modelIdPattern.test(variantId.trim())) {
        throw new InvalidResearchQaError()
      }
      parsedVariants[key] = variantId.trim()
    }
  }

  return {
    id: id.trim(),
    label: label.trim(),
    ...(parsedVariants && Object.keys(parsedVariants).length > 0 ? { variants: parsedVariants } : {}),
  }
}

export function parseResearchQaModelsResponse(value: unknown): ResearchQaModelsResponse {
  if (!isRecord(value)) throw new InvalidResearchQaError()
  const keys = Object.keys(value)
  if (keys.length !== 3 || keys.some((key) => !modelsResponseAllowedKeys.has(key))) {
    throw new InvalidResearchQaError()
  }
  const { defaultModelId, defaultModelLabel, models } = value
  if (
    (defaultModelId !== null && (typeof defaultModelId !== 'string' || !modelIdPattern.test(defaultModelId.trim())))
    || !isSafeString(defaultModelLabel, 120) || defaultModelLabel.trim().length === 0
    || !Array.isArray(models) || models.length > 100
  ) {
    throw new InvalidResearchQaError()
  }
  return {
    defaultModelId: defaultModelId === null ? null : defaultModelId.trim(),
    defaultModelLabel: defaultModelLabel.trim(),
    models: models.map(parseResearchQaModelOption),
  }
}

export function emptyResearchQaSession(): ResearchQaSession {
  return {
    conversationId: null,
    indexedPages: 0,
    indexedLines: 0,
    skippedReferences: false,
    messages: [],
    updatedAt: null,
  }
}
