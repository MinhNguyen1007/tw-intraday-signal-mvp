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
  params?: unknown // the settings it was raised with, see signalRulesOf
}

const SIGNAL_RULES = ['notional_threshold_twd', 'split_min_prints', 'split_window_sec', 'split_total_twd'] as const

/** What makes a signal, from config.json. */
export type SignalRules = Record<(typeof SIGNAL_RULES)[number], number>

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

/** Shares by side: at the ask or above, at the bid or below, or somewhere between. */
interface Volumes {
  volume: number // all three together
  buy_volume: number
  sell_volume: number
  unknown_volume: number
}

export interface Candle extends Volumes {
  time_tst: string // when it begins
  open: number
  high: number
  low: number
  close: number
}

export interface MarketSymbol extends Volumes {
  symbol: string
  prev_close: number
  last_price: number
  change_pct: number | null // null: there is no close of yesterday to compare with
  candles: Candle[] // oldest first. Without any trade there is no candle.
  minute_candles?: Candle[] // the same for every minute. Missing: this feed does not ask for them.
}

export interface News extends CitedNews {
  symbol: string
  body: string
}

/** What the market has done up to the session time. The server never tells more than that. */
export interface Market {
  session_time_tst: string | null // all three are null before the first replay
  session_open_tst: string | null
  session_close_tst: string | null
  candle_minutes: number
  symbols: MarketSymbol[] // by name
  news: News[] // oldest first
}

/** The alerts so far in a few numbers, see app/summary.py. The averages are in percent. */
export interface Summary {
  alerts: number
  buy_alerts: number
  sell_alerts: number
  unknown_alerts: number
  trades: number // simulated trades that are sold. The next three add up to it.
  gains: number
  losses: number
  even: number
  average_gross_pct: number | null // all three are null as long as nothing is sold
  average_net_pct: number | null
  average_cost_pct: number | null
  reports: number // finished ones
  verified_reports: number
  reports_without_llm: number // templates, because no LLM is set up
}

/** One message of /ws/alerts. The seq grows with every change on the server. The summary is only
 *  there for who asks for it. */
export type Message =
  | { seq: number; type: 'reset'; data: Replay; summary?: Summary } // a new replay, the old alerts are gone
  | { seq: number; type: 'replay'; data: Replay }
  | { seq: number; type: 'alert'; data: Alert; summary?: Summary } // one row, new or changed
  | { seq: number; type: 'market'; data: Market } // only the candles and news that have changed

/** The answer of GET /alerts: everything up to the change number `seq`. */
export interface List {
  seq: number
  replay: Replay
  alerts: Alert[]
  summary?: Summary
}

export function readMessage(text: unknown): Message | null {
  const message = parse(text)
  if (!isObject(message) || !isCount(message.seq)) return null
  if (message.summary !== undefined && !isSummary(message.summary)) return null
  switch (message.type) {
    case 'reset':
    case 'replay':
      return isReplay(message.data) ? (message as Message) : null
    case 'alert':
      return isAlert(message.data) ? (message as Message) : null
    case 'market':
      return isMarket(message.data) ? (message as Message) : null
    default:
      return null
  }
}

export function readList(list: unknown): List | null {
  if (!isObject(list) || !isCount(list.seq)) return null
  if (!isReplay(list.replay) || !Array.isArray(list.alerts)) return null
  const { seq, replay, summary } = list
  const alerts = list.alerts.filter(isAlert)
  return { seq, replay, alerts, ...(isSummary(summary) && { summary }) }
}

/** The answer of GET /market. */
export function readMarket(answer: unknown): { seq: number; market: Market } | null {
  if (!isObject(answer)) return null
  const { seq, ...market } = answer
  return isCount(seq) && isMarket(market) ? { seq, market } : null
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
  const news = Array.isArray(answer.news) ? answer.news.filter(isCitedNews) : []
  return { verification_status, fallback_reason, label, claims, news }
}

/** The rules that an alert was raised with, or null if it does not bring all of them. */
export function signalRulesOf({ params }: Alert): SignalRules | null {
  const isComplete = isObject(params) && SIGNAL_RULES.every((name) => isAmount(params[name]))
  return isComplete ? (params as SignalRules) : null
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

function isSummary(data: unknown): data is Summary {
  return (
    isObject(data) &&
    isCount(data.alerts) &&
    isCount(data.buy_alerts) &&
    isCount(data.sell_alerts) &&
    isCount(data.unknown_alerts) &&
    isCount(data.trades) &&
    isCount(data.gains) &&
    isCount(data.losses) &&
    isCount(data.even) &&
    isNumberOrNull(data.average_gross_pct) &&
    isNumberOrNull(data.average_net_pct) &&
    isNumberOrNull(data.average_cost_pct) &&
    isCount(data.reports) &&
    isCount(data.verified_reports) &&
    isCount(data.reports_without_llm)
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

function isMarket(data: unknown): data is Market {
  return (
    isObject(data) &&
    isTimeOrNull(data.session_time_tst) &&
    (data.session_time_tst === null
      ? data.session_open_tst === null && data.session_close_tst === null
      : isTime(data.session_open_tst) && isTime(data.session_close_tst)) &&
    isCount(data.candle_minutes) &&
    data.candle_minutes > 0 &&
    Array.isArray(data.symbols) &&
    data.symbols.every(isSymbol) &&
    Array.isArray(data.news) &&
    data.news.every(isNews)
  )
}

function isSymbol(data: unknown): data is MarketSymbol {
  return (
    isObject(data) &&
    typeof data.symbol === 'string' &&
    isAmount(data.prev_close) &&
    isAmount(data.last_price) &&
    isNumberOrNull(data.change_pct) &&
    hasVolumes(data) &&
    Array.isArray(data.candles) &&
    data.candles.every(isCandle) &&
    (data.minute_candles === undefined ||
      (Array.isArray(data.minute_candles) && data.minute_candles.every(isCandle)))
  )
}

function isCandle(data: unknown): data is Candle {
  return (
    isObject(data) &&
    isTime(data.time_tst) &&
    isAmount(data.open) &&
    isAmount(data.high) &&
    isAmount(data.low) &&
    isAmount(data.close) &&
    hasVolumes(data)
  )
}

function hasVolumes(data: Record<string, unknown>): boolean {
  return (
    isAmount(data.volume) &&
    isAmount(data.buy_volume) &&
    isAmount(data.sell_volume) &&
    isAmount(data.unknown_volume)
  )
}

function isNews(news: unknown): news is News {
  return isCitedNews(news) && 'symbol' in news && 'body' in news &&
    typeof news.symbol === 'string' && typeof news.body === 'string'
}

function isCitedNews(news: unknown): news is CitedNews {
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

function isAmount(value: unknown): value is number {
  return typeof value === 'number' && value >= 0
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
