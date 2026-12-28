// Keeps the page in step with the server.
//
// For every connection:
//   1. Open the WebSocket and keep its messages aside.
//   2. Load GET /alerts. Its `seq` says up to which change the list is complete. A page with a
//      chart loads GET /market in the same way. The two may be from different moments.
//   3. Show them, then apply to each only the messages with a higher seq than its own.
// Loading the list first would miss whatever happens before the WebSocket is open.
// A lost connection starts again at 1.

import {
  type Alert,
  type Candle,
  type Market,
  type Message,
  type Replay,
  type Summary,
  readList,
  readMarket,
  readMessage,
} from './messages.ts'

export interface View {
  connection: 'CONNECTING' | 'LIVE' | 'RECONNECTING'
  replay: Replay | null // null: nothing has been loaded yet
  alerts: readonly Alert[] // in the order in which they were raised
  market?: Market | null // null: not loaded yet. Missing: this feed does not ask for it.
  summary?: Summary // missing: not loaded yet, or this feed does not ask for it
}

const NO_MARKET = {
  session_time_tst: null,
  session_open_tst: null,
  session_close_tst: null,
  symbols: [],
  news: [],
}

const FIRST_WAIT_MS = 500
const LONGEST_WAIT_MS = 5_000
const LOADING_LIMIT_MS = 10_000

export class Feed {
  #view: View = { connection: 'CONNECTING', replay: null, alerts: [] }
  #listeners = new Set<() => void>()
  #failures = 0 // in a row
  #disconnect = () => {}
  #query: string | null // of everything about the market. null: this feed does not ask for it.
  #summary: boolean

  /** minuteCandles: with the market also its candles of one minute. summary: of the alerts. */
  constructor({ market = false, minuteCandles = false, summary = false } = {}) {
    this.#summary = summary
    this.#query = market ? (minuteCandles ? 'minute_candles=true' : '') : null
    if (market) this.#view = { ...this.#view, market: null }
  }

  // Both are given to useSyncExternalStore, which calls them without the object.
  getSnapshot = (): View => this.#view

  /** The first listener opens the connection, and it closes when the last one leaves. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    if (this.#listeners.size === 1) this.#connect()
    return () => {
      this.#listeners.delete(listener)
      if (this.#listeners.size === 0) this.#disconnect()
    }
  }

  #show(view: View): void {
    if (view === this.#view) return
    this.#view = view
    for (const listener of this.#listeners) listener()
  }

  #connect(): void {
    const ended = new AbortController() // stops everything that belongs to this connection
    const { signal } = ended
    const socket = new WebSocket(socketUrl(this.#query, this.#summary))
    let early: Message[] | null = [] // null once everything is loaded
    const seq = { alerts: 0, market: 0 } // up to which change each of the two is complete

    const end = () => {
      ended.abort()
      clearTimeout(limit)
      socket.close()
    }
    const lost = () => {
      if (signal.aborted) return
      end()
      const wait = Math.min(FIRST_WAIT_MS * 2 ** this.#failures, LONGEST_WAIT_MS)
      this.#failures += 1
      const timer = setTimeout(() => this.#connect(), wait)
      this.#disconnect = () => clearTimeout(timer)
      this.#show({ ...this.#view, connection: 'RECONNECTING' })
    }
    const limit = setTimeout(lost, LOADING_LIMIT_MS)
    this.#disconnect = end

    const applyNew = (view: View, message: Message): View => {
      if (message.type !== 'market' && message.seq > seq.alerts) {
        seq.alerts = message.seq
        view = applyToAlerts(view, message)
      }
      if (view.market && message.seq > seq.market) {
        seq.market = message.seq
        if (message.type === 'reset') {
          view = { ...view, market: { ...view.market, ...NO_MARKET } }
        } else if (message.type === 'market') {
          view = { ...view, market: merge(view.market, message.data) }
        }
      }
      return view
    }

    const load = async () => {
      const [list, chart] = await Promise.all([
        loadJson(this.#summary ? '/alerts?summary=true' : '/alerts', signal).then(readList),
        this.#query === null
          ? undefined
          : loadJson(this.#query ? `/market?${this.#query}` : '/market', signal).then(readMarket),
      ])
      if (signal.aborted) return
      if (!list || chart === null) return lost()

      clearTimeout(limit)
      this.#failures = 0
      seq.alerts = list.seq
      const { seq: _, ...shown } = list
      let loaded: View = { connection: 'LIVE', ...shown }
      if (chart) {
        seq.market = chart.seq
        loaded = { ...loaded, market: chart.market }
      }
      const view = (early ?? []).reduce(applyNew, loaded)
      early = null
      this.#show(view)
    }

    const receive = (event: MessageEvent) => {
      const message = readMessage(event.data)
      if (!message) {
        console.warn('Skipped a message from the server that makes no sense.')
      } else if (early) {
        early.push(message)
      } else {
        this.#show(applyNew(this.#view, message))
      }
    }

    socket.addEventListener('open', load, { signal })
    socket.addEventListener('message', receive, { signal })
    socket.addEventListener('close', lost, { signal })
  }
}

function applyToAlerts(view: View, message: Exclude<Message, { type: 'market' }>): View {
  // It belongs to the alerts after this very message.
  if ('summary' in message) view = { ...view, summary: message.summary }
  switch (message.type) {
    case 'reset':
      return { ...view, replay: message.data, alerts: [] }
    case 'replay':
      return { ...view, replay: message.data }
    case 'alert':
      return { ...view, alerts: withAlert(view.alerts, message.data) }
  }
}

/** The alert replaces the row with the same id, or becomes the last row. */
function withAlert(alerts: readonly Alert[], alert: Alert): Alert[] {
  const known = alerts.some((row) => row.alert_id === alert.alert_id)
  return known
    ? alerts.map((row) => (row.alert_id === alert.alert_id ? alert : row))
    : [...alerts, alert]
}

/** Candles and news that the page has already are replaced, new ones are added. */
function merge(old: Market, changes: Market): Market {
  const symbols = changes.symbols.map((symbol) => {
    const known = old.symbols.find((each) => each.symbol === symbol.symbol)
    const start = (candle: Candle) => candle.time_tst
    const next = { ...symbol, candles: merged(known?.candles ?? [], symbol.candles, start) }
    if (symbol.minute_candles) {
      next.minute_candles = merged(known?.minute_candles ?? [], symbol.minute_candles, start)
    }
    return next
  })
  return {
    ...changes,
    // By name, as in GET /market: a symbol may trade for the first time after all others.
    symbols: merged(old.symbols, symbols, (symbol) => symbol.symbol).toSorted((a, b) =>
      a.symbol < b.symbol ? -1 : 1,
    ),
    news: merged(old.news, changes.news, (item) => item.id),
  }
}

/** Items with the same key are the same thing. The new one takes the place of the old one. */
function merged<T>(old: T[], changes: T[], key: (item: T) => string): T[] {
  if (changes.length === 0) return old
  const items = new Map([...old, ...changes].map((item) => [key(item), item]))
  return [...items.values()]
}

/** null: no connection, an answer that is no JSON, or an error of the server. */
async function loadJson(path: string, signal: AbortSignal): Promise<unknown> {
  try {
    const response = await fetch(path, { signal, cache: 'no-store' })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

function socketUrl(marketQuery: string | null, summary: boolean): string {
  const wishes = marketQuery === null ? [] : ['market=true', marketQuery]
  const query = [...wishes, summary && 'summary=true'].filter(Boolean).join('&')
  const url = new URL(`/ws/alerts${query && `?${query}`}`, location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}
