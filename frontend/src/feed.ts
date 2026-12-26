// Keeps the page in step with the server.
//
// For every connection:
//   1. Open the WebSocket and keep its messages aside.
//   2. Load GET /alerts. Its `seq` says up to which change the list is complete.
//   3. Show the list, then apply only messages with a higher seq.
// Loading the list first would miss whatever happens before the WebSocket is open.
// A lost connection starts again at 1.

import { type Alert, type List, type Message, type Replay, readList, readMessage } from './messages.ts'

export interface View {
  connection: 'CONNECTING' | 'LIVE' | 'RECONNECTING'
  replay: Replay | null // null: nothing has been loaded yet
  alerts: readonly Alert[] // in the order in which they were raised
}

const FIRST_WAIT_MS = 500
const LONGEST_WAIT_MS = 5_000
const LOADING_LIMIT_MS = 10_000

export class Feed {
  #view: View = { connection: 'CONNECTING', replay: null, alerts: [] }
  #listeners = new Set<() => void>()
  #failures = 0 // in a row
  #disconnect = () => {}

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
    const socket = new WebSocket(socketUrl())
    let early: Message[] | null = [] // null once the list is loaded
    let seq = 0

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
      if (message.seq <= seq) return view
      seq = message.seq
      return apply(view, message)
    }

    const load = async () => {
      const list = await loadList(signal).catch(() => null)
      if (signal.aborted) return
      if (!list) return lost()

      clearTimeout(limit)
      this.#failures = 0
      seq = list.seq
      const loaded: View = { connection: 'LIVE', replay: list.replay, alerts: list.alerts }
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

function apply(view: View, message: Message): View {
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

async function loadList(signal: AbortSignal): Promise<List | null> {
  const response = await fetch('/alerts', { signal, cache: 'no-store' })
  return response.ok ? readList(await response.json()) : null
}

function socketUrl(): string {
  const url = new URL('/ws/alerts', location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}
