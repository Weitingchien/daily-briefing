export type BriefingUpdateEventType =
  | 'briefing-published'
  | 'article-deleted'
  | 'briefing-run-updated'

export interface BriefingUpdateEvent {
  id: number
  type: BriefingUpdateEventType
  date?: string
}

export interface BriefingUpdatePayload {
  type: BriefingUpdateEventType
  date?: string
}

export const briefingUpdateEventName = 'briefing-update'

export function parseBriefingUpdateEvent(raw: string): BriefingUpdateEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return null

    const record = parsed as Record<string, unknown>
    if (typeof record.id !== 'number' || !Number.isInteger(record.id) || record.id < 1) {
      return null
    }
    if (
      record.type !== 'briefing-published'
      && record.type !== 'article-deleted'
      && record.type !== 'briefing-run-updated'
    ) {
      return null
    }
    if (record.date !== undefined && typeof record.date !== 'string') {
      return null
    }

    return {
      id: record.id,
      type: record.type,
      ...(record.date !== undefined ? { date: record.date } : {}),
    }
  } catch {
    return null
  }
}
