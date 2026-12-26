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

const SIDES = ['BUY_AGGRESSIVE', 'SELL_AGGRESSIVE', 'UNKNOWN'] as const
const RULES = ['LARGE_PRINT', 'SPLIT_ORDER'] as const
const TRADES = ['PENDING_ENTRY', 'OPEN', 'CLOSED', 'NO_ENTRY', 'NOT_SIMULATED'] as const
const REPORTS = [
  'WAITING_TRADE',
  'WAITING_REPORT',
  'GENERATING',
  'DONE',
  'FAILED',
  'NO_REPORT',
] as const
const VERDICTS = ['VERIFIED', 'FALLBACK'] as const
const DELIVERIES = ['PENDING', 'SENT', 'MOCK', 'FAILED'] as const

export type Verdict = (typeof VERDICTS)[number]

/** One row of the table. The server sends more than the page uses. */
export interface Alert {
  alert_id: string
  symbol: string
  side: (typeof SIDES)[number]
  rule_type: (typeof RULES)[number]
  timestamp_tst: string
  signal: { volume_shares: number }
  simulation: {
    status: (typeof TRADES)[number]
    entry_time_tst: string | null
    exit_time_tst: string | null
    entry_price: number | null
    exit_price: number | null
    gross_return_pct: number | null
    net_return_pct: number | null
  }
  report_status: (typeof REPORTS)[number]
  verification_status: Verdict | null // null unless the report is DONE
  delivery_status: (typeof DELIVERIES)[number] // of the message to Telegram
  delivery_error: string | null // null unless the message has FAILED
}

export interface CitedNews {
  id: string
  timestamp_tst: string
  headline: string
}

/** A finished report with the news that it cites. */
export interface Report {
  verification_status: Verdict
  fallback_reason: string | null
  label: string
  claims: { text: string; citations: string[] }[]
  news: CitedNews[]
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

/** The answer of GET /alerts/{alert_id}/report, or null if there is no usable report in it. */
export function readReport(answer: unknown, alertId: string): Report | null {
  if (!isObject(answer) || !isObject(answer.report)) return null
  const { alert_id, verification_status, fallback_reason, label, claims } = answer.report
  if (
    alert_id !== alertId ||
    !isOneOf(VERDICTS, verification_status) ||
    !(fallback_reason === null || typeof fallback_reason === 'string') ||
    typeof label !== 'string' ||
    !Array.isArray(claims) ||
    !claims.every(isClaim)
  ) {
    return null
  }
  // A title is only a help for the reader. The report is worth showing without it.
  const news = Array.isArray(answer.news) ? answer.news.filter(isNews) : []
  return { verification_status, fallback_reason, label, claims, news }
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
    isOneOf(STATUSES, data.status) &&
    (data.speed === null || typeof data.speed === 'number') &&
    isTimeOrNull(data.session_time_tst) &&
    isCount(data.clean_ticks) &&
    isCount(data.dirty_ticks) &&
    isCount(data.flagged_ticks) &&
    isCount(data.suppressed_alerts) &&
    (data.error === null || typeof data.error === 'string')
  )
}

function isAlert(data: unknown): data is Alert {
  return (
    isObject(data) &&
    typeof data.alert_id === 'string' &&
    data.alert_id !== '' &&
    typeof data.symbol === 'string' &&
    isOneOf(SIDES, data.side) &&
    isOneOf(RULES, data.rule_type) &&
    isTime(data.timestamp_tst) &&
    isObject(data.signal) &&
    typeof data.signal.volume_shares === 'number' &&
    isObject(data.simulation) &&
    isOneOf(TRADES, data.simulation.status) &&
    isTimeOrNull(data.simulation.entry_time_tst) &&
    isTimeOrNull(data.simulation.exit_time_tst) &&
    isNumberOrNull(data.simulation.entry_price) &&
    isNumberOrNull(data.simulation.exit_price) &&
    isNumberOrNull(data.simulation.gross_return_pct) &&
    isNumberOrNull(data.simulation.net_return_pct) &&
    isOneOf(REPORTS, data.report_status) &&
    (data.report_status === 'DONE'
      ? isOneOf(VERDICTS, data.verification_status)
      : data.verification_status === null) &&
    isOneOf(DELIVERIES, data.delivery_status) &&
    (data.delivery_status === 'FAILED'
      ? typeof data.delivery_error === 'string'
      : data.delivery_error === null)
  )
}

function isClaim(claim: unknown): claim is Report['claims'][number] {
  return (
    isObject(claim) &&
    typeof claim.text === 'string' &&
    Array.isArray(claim.citations) &&
    claim.citations.length > 0 &&
    claim.citations.every((source) => typeof source === 'string')
  )
}

function isNews(news: unknown): news is CitedNews {
  return (
    isObject(news) &&
    typeof news.id === 'string' &&
    typeof news.headline === 'string' &&
    isTime(news.timestamp_tst)
  )
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return values.includes(value as T)
}

function isNumberOrNull(value: unknown): value is number | null {
  return value === null || typeof value === 'number'
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

function isTimeOrNull(value: unknown): value is string | null {
  return value === null || isTime(value)
}

function isTime(value: unknown): value is string {
  // The offset is required. Without it the browser would assume its own timezone.
  return (
    typeof value === 'string' &&
    /T.*(Z|[+-]\d\d:\d\d)$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  )
}
