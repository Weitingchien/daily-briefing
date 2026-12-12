export const highlightColors = ['yellow', 'green', 'pink', 'blue'] as const
export type HighlightColor = typeof highlightColors[number]

export interface NormalizedRect {
  x: number
  y: number
  width: number
  height: number
}

export interface TranslatedPhrase {
  phrase: string
  meaning: string
  note?: string
}

export interface HighlightTranslation {
  targetLanguage: string
  translatedText: string
  phrases: TranslatedPhrase[]
  translatedAt: string
}

export interface PdfHighlight {
  id: string
  page: number
  color: HighlightColor
  quote: string
  comment: string
  rects: NormalizedRect[]
  translation?: HighlightTranslation
}

export interface TranslateResearchQuoteRequest {
  quote: string
  contextBefore?: string
  contextAfter?: string
  targetLanguage?: string
}

export interface SynthesizeResearchSpeechRequest {
  text: string
  voice?: string
  speed?: number
}

export interface PdfPageNote {
  id: string
  page: number
  x: number
  y: number
  text: string
}

export interface ResearchAnnotationsInput {
  notes: string
  highlights: PdfHighlight[]
  pageNotes: PdfPageNote[]
}

export interface ResearchAnnotations extends ResearchAnnotationsInput {
  updatedAt: string | null
}

export class InvalidResearchAnnotationsError extends Error {
  constructor() {
    super('The research annotations do not match the API contract.')
    this.name = 'InvalidResearchAnnotationsError'
  }
}

const maximumNotesLength = 100_000
const maximumTextLength = 4_000
const maximumItemsPerKind = 300
const maximumRectsPerHighlight = 60
const maximumPhrasesPerTranslation = 20
const maximumContextLength = 3_000
const maximumSpeechTextLength = 4_000
const maximumPageNumber = 2_000
const highlightColorSet = new Set<string>(highlightColors)
const highlightAllowedKeys = new Set(['id', 'page', 'color', 'quote', 'comment', 'rects', 'translation'])
const translationAllowedKeys = new Set(['targetLanguage', 'translatedText', 'phrases', 'translatedAt'])
const phraseAllowedKeys = new Set(['phrase', 'meaning', 'note'])
const translateRequestAllowedKeys = new Set(['quote', 'contextBefore', 'contextAfter', 'targetLanguage'])
const speechRequestAllowedKeys = new Set(['text', 'voice', 'speed'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string'
    && value.length <= maxLength
    && !value.includes('\0')
    && !/\p{Surrogate}/u.test(value)
}

function isValidId(value: unknown): value is string {
  return isSafeString(value, 80) && value.trim().length > 0
}

function isValidPage(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maximumPageNumber
}

function isUnitNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
}

function parseRect(value: unknown): NormalizedRect {
  if (!isRecord(value) || Object.keys(value).length !== 4) {
    throw new InvalidResearchAnnotationsError()
  }
  const { x, y, width, height } = value
  if (
    !isUnitNumber(x)
    || !isUnitNumber(y)
    || typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || width > 1
    || typeof height !== 'number' || !Number.isFinite(height) || height <= 0 || height > 1
    || x + width > 1.01
    || y + height > 1.01
  ) {
    throw new InvalidResearchAnnotationsError()
  }
  return {
    x,
    y,
    width: Math.min(width, 1 - x),
    height: Math.min(height, 1 - y),
  }
}

function parseTranslatedPhrase(value: unknown): TranslatedPhrase {
  if (!isRecord(value)) {
    throw new InvalidResearchAnnotationsError()
  }
  const keys = Object.keys(value)
  if (keys.length < 2 || keys.length > 3 || keys.some((key) => !phraseAllowedKeys.has(key))) {
    throw new InvalidResearchAnnotationsError()
  }
  const { phrase, meaning, note } = value
  if (
    !isSafeString(phrase, 300) || phrase.trim().length === 0
    || !isSafeString(meaning, 600) || meaning.trim().length === 0
    || (note !== undefined && !isSafeString(note, 1_000))
  ) {
    throw new InvalidResearchAnnotationsError()
  }
  const trimmedNote = note?.trim()
  return trimmedNote
    ? { phrase: phrase.trim(), meaning: meaning.trim(), note: trimmedNote }
    : { phrase: phrase.trim(), meaning: meaning.trim() }
}

export function parseHighlightTranslation(value: unknown): HighlightTranslation {
  if (!isRecord(value)) {
    throw new InvalidResearchAnnotationsError()
  }
  const keys = Object.keys(value)
  if (keys.length !== 4 || keys.some((key) => !translationAllowedKeys.has(key))) {
    throw new InvalidResearchAnnotationsError()
  }
  const { targetLanguage, translatedText, phrases, translatedAt } = value
  if (
    !isSafeString(targetLanguage, 32) || targetLanguage.trim().length === 0
    || !isSafeString(translatedText, maximumTextLength) || translatedText.trim().length === 0
    || !Array.isArray(phrases) || phrases.length > maximumPhrasesPerTranslation
    || !isUtcTimestamp(translatedAt)
  ) {
    throw new InvalidResearchAnnotationsError()
  }
  return {
    targetLanguage: targetLanguage.trim(),
    translatedText: translatedText.trim(),
    phrases: phrases.map(parseTranslatedPhrase),
    translatedAt,
  }
}

export function parseTranslateResearchQuoteRequest(value: unknown): TranslateResearchQuoteRequest {
  if (!isRecord(value)) {
    throw new InvalidResearchAnnotationsError()
  }
  const keys = Object.keys(value)
  if (keys.some((key) => !translateRequestAllowedKeys.has(key))) {
    throw new InvalidResearchAnnotationsError()
  }
  const { quote, contextBefore, contextAfter, targetLanguage } = value
  if (
    !isSafeString(quote, maximumTextLength) || quote.trim().length === 0
    || (contextBefore !== undefined && !isSafeString(contextBefore, maximumContextLength))
    || (contextAfter !== undefined && !isSafeString(contextAfter, maximumContextLength))
    || (targetLanguage !== undefined && (!isSafeString(targetLanguage, 32) || targetLanguage.trim().length === 0))
  ) {
    throw new InvalidResearchAnnotationsError()
  }
  return {
    quote: quote.trim(),
    ...(contextBefore?.trim() ? { contextBefore: contextBefore.trim() } : {}),
    ...(contextAfter?.trim() ? { contextAfter: contextAfter.trim() } : {}),
    ...(targetLanguage?.trim() ? { targetLanguage: targetLanguage.trim() } : {}),
  }
}

export function parseSynthesizeResearchSpeechRequest(value: unknown): SynthesizeResearchSpeechRequest {
  if (!isRecord(value)) {
    throw new InvalidResearchAnnotationsError()
  }
  const keys = Object.keys(value)
  if (keys.some((key) => !speechRequestAllowedKeys.has(key))) {
    throw new InvalidResearchAnnotationsError()
  }
  const { text, voice, speed } = value
  if (
    !isSafeString(text, maximumSpeechTextLength) || text.trim().length === 0
    || (voice !== undefined && (!isSafeString(voice, 40) || !/^[a-z0-9_]+$/.test(voice.trim())))
    || (speed !== undefined && (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.5 || speed > 2))
  ) {
    throw new InvalidResearchAnnotationsError()
  }
  return {
    text: text.trim(),
    ...(voice?.trim() ? { voice: voice.trim() } : {}),
    ...(speed !== undefined ? { speed } : {}),
  }
}

function parseHighlight(value: unknown): PdfHighlight {
  if (!isRecord(value)) {
    throw new InvalidResearchAnnotationsError()
  }
  const keys = Object.keys(value)
  if (keys.length < 6 || keys.length > 7 || keys.some((key) => !highlightAllowedKeys.has(key))) {
    throw new InvalidResearchAnnotationsError()
  }
  const { id, page, color, quote, comment, rects, translation } = value
  if (
    !isValidId(id)
    || !isValidPage(page)
    || typeof color !== 'string' || !highlightColorSet.has(color)
    || !isSafeString(quote, maximumTextLength)
    || !isSafeString(comment, maximumTextLength)
    || !Array.isArray(rects)
    || rects.length < 1
    || rects.length > maximumRectsPerHighlight
  ) {
    throw new InvalidResearchAnnotationsError()
  }

  return {
    id,
    page,
    color: color as HighlightColor,
    quote,
    comment,
    rects: rects.map(parseRect),
    ...(translation !== undefined ? { translation: parseHighlightTranslation(translation) } : {}),
  }
}

function parsePageNote(value: unknown): PdfPageNote {
  if (!isRecord(value) || Object.keys(value).length !== 5) {
    throw new InvalidResearchAnnotationsError()
  }
  const { id, page, x, y, text } = value
  if (
    !isValidId(id)
    || !isValidPage(page)
    || !isUnitNumber(x)
    || !isUnitNumber(y)
    || !isSafeString(text, maximumTextLength)
    || text.trim().length === 0
  ) {
    throw new InvalidResearchAnnotationsError()
  }

  return { id, page, x, y, text }
}

function hasUniqueIds(items: ReadonlyArray<{ id: string }>): boolean {
  return new Set(items.map((item) => item.id)).size === items.length
}

export function parseResearchAnnotationsInput(value: unknown): ResearchAnnotationsInput {
  if (!isRecord(value) || Object.keys(value).length !== 3) {
    throw new InvalidResearchAnnotationsError()
  }
  const { notes, highlights, pageNotes } = value
  if (
    !isSafeString(notes, maximumNotesLength)
    || !Array.isArray(highlights) || highlights.length > maximumItemsPerKind
    || !Array.isArray(pageNotes) || pageNotes.length > maximumItemsPerKind
  ) {
    throw new InvalidResearchAnnotationsError()
  }

  const parsedHighlights = highlights.map(parseHighlight)
  const parsedPageNotes = pageNotes.map(parsePageNote)
  if (!hasUniqueIds(parsedHighlights) || !hasUniqueIds(parsedPageNotes)) {
    throw new InvalidResearchAnnotationsError()
  }

  return {
    notes,
    highlights: parsedHighlights,
    pageNotes: parsedPageNotes,
  }
}

function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)) {
    return false
  }
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19)
}

export function parseResearchAnnotations(value: unknown): ResearchAnnotations {
  if (!isRecord(value) || Object.keys(value).length !== 4) {
    throw new InvalidResearchAnnotationsError()
  }
  const { updatedAt, ...rest } = value
  if (updatedAt !== null && !isUtcTimestamp(updatedAt)) {
    throw new InvalidResearchAnnotationsError()
  }
  const input = parseResearchAnnotationsInput(rest)
  return { ...input, updatedAt }
}

export function emptyResearchAnnotations(): ResearchAnnotations {
  return {
    notes: '',
    highlights: [],
    pageNotes: [],
    updatedAt: null,
  }
}
