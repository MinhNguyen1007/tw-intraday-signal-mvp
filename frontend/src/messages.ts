// What the server sends, see app/replay.py. Everything is checked before it is used: the page
// skips a broken message instead of breaking itself.

const STATUSES = ['IDLE', 'RUNNING', 'FINISHED', 'FAILED', 'INTERRUPTED'] as const

export type Status = (typeof STATUSES)[number]

export interface Replay {
  status: Status
  speed: number | null
  session_time_tst: string | null
  clean_ticks: number
  dirty_ticks: number
  flagged_ticks: number
  suppressed_alerts: number
  error: string | null
}

export interface Alert {
  alert_id: string
}

/** One message of /ws/alerts. The seq grows with every change on the server. */
export type Message =
  | { seq: number; type: 'reset'; data: Replay } // a new replay, the old alerts are gone
  | { seq: number; type: 'replay'; data: Replay }
  | { seq: number; type: 'alert'; data: Alert } // one row, new or changed

/** The answer of GET /alerts: everything up to the change number `seq`. */
export interface List {
  seq: number
  replay: Replay
  alerts: Alert[]
}

export function readMessage(text: unknown): Message | null {
  const message = parse(text)
  if (!isObject(message) || !isCount(message.seq)) return null
  switch (message.type) {
    case 'reset':
    case 'replay':
      return isReplay(message.data) ? (message as Message) : null
    case 'alert':
      return isAlert(message.data) ? (message as Message) : null
    default:
      return null
  }
}

export function readList(list: unknown): List | null {
  if (!isObject(list) || !isCount(list.seq)) return null
  if (!isReplay(list.replay) || !Array.isArray(list.alerts)) return null
  return { seq: list.seq, replay: list.replay, alerts: list.alerts.filter(isAlert) }
}

function parse(text: unknown): unknown {
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function isReplay(data: unknown): data is Replay {
  return (
    isObject(data) &&
    STATUSES.includes(data.status as Status) &&
    (data.speed === null || typeof data.speed === 'number') &&
    (data.session_time_tst === null || isTime(data.session_time_tst)) &&
    isCount(data.clean_ticks) &&
    isCount(data.dirty_ticks) &&
    isCount(data.flagged_ticks) &&
    isCount(data.suppressed_alerts) &&
    (data.error === null || typeof data.error === 'string')
  )
}

function isAlert(data: unknown): data is Alert {
  return isObject(data) && typeof data.alert_id === 'string' && data.alert_id !== ''
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

function isTime(value: unknown): value is string {
  // The offset is required. Without it the browser would assume its own timezone.
  return (
    typeof value === 'string' &&
    /T.*(Z|[+-]\d\d:\d\d)$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  )
}
