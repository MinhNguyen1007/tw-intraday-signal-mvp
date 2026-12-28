import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Feed } from './feed.ts'
import { MARKET, NO_SUMMARY, RAISED, SUMMARY } from './testData.ts'

// The summary comes with GET /alerts and with every message about an alert, for who asks for it.

class FakeSocket extends EventTarget {
  static last: FakeSocket
  url: string
  constructor(url: string) {
    super()
    this.url = url
    FakeSocket.last = this
  }
  close() {}
}

const REPLAY = {
  ...{ status: 'RUNNING', speed: 60, session_time_tst: MARKET.session_time_tst, error: null },
  ...{ clean_ticks: 1, dirty_ticks: 0, flagged_ticks: 0, suppressed_alerts: 0 },
}
const RAISED_ONE = { ...NO_SUMMARY, alerts: 1, buy_alerts: 1 }
let asked: string[]

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  asked = []
  vi.stubGlobal('location', { href: 'http://127.0.0.1:8000/' })
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url)
    const answer = url.startsWith('/market') ? MARKET : { replay: REPLAY, alerts: [], summary: SUMMARY }
    return new Response(JSON.stringify({ seq: 10, ...answer }))
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function openPage(options: object) {
  const feed = new Feed(options)
  feed.subscribe(() => {})
  FakeSocket.last.dispatchEvent(new Event('open'))
  await vi.waitFor(() => expect(feed.getSnapshot().connection).toBe('LIVE'))
  return feed
}
const send = (seq: number, type: string, data: object, more: object = {}) =>
  FakeSocket.last.dispatchEvent(
    new MessageEvent('message', { data: JSON.stringify({ seq, type, data, ...more }) }),
  )

test('sum1: only who wants the summary asks for it', async () => {
  await openPage({ market: true, minuteCandles: true, summary: true })
  expect(FakeSocket.last.url).toBe(
    'ws://127.0.0.1:8000/ws/alerts?market=true&minute_candles=true&summary=true',
  )
  expect(asked).toEqual(['/alerts?summary=true', '/market?minute_candles=true'])

  asked = []
  await openPage({ summary: true })
  expect(FakeSocket.last.url).toBe('ws://127.0.0.1:8000/ws/alerts?summary=true')
  expect(asked).toEqual(['/alerts?summary=true'])

  asked = []
  await openPage({})
  expect(FakeSocket.last.url).toBe('ws://127.0.0.1:8000/ws/alerts')
  expect(asked).toEqual(['/alerts'])
})

test('sum2: it changes together with the alert, and only by newer messages', async () => {
  const feed = await openPage({ summary: true })
  expect(feed.getSnapshot().summary).toEqual(SUMMARY)

  send(10, 'alert', RAISED, { summary: RAISED_ONE }) // the list that was loaded has it already
  expect(feed.getSnapshot().summary).toEqual(SUMMARY)
  send(11, 'reset', REPLAY, { summary: NO_SUMMARY })
  expect(feed.getSnapshot()).toMatchObject({ alerts: [], summary: NO_SUMMARY })
  send(12, 'alert', RAISED, { summary: RAISED_ONE })
  expect(feed.getSnapshot().alerts).toHaveLength(1)
  expect(feed.getSnapshot().summary).toEqual(RAISED_ONE)
  send(13, 'replay', REPLAY) // the time goes on, the summary stays
  expect(feed.getSnapshot().summary).toEqual(RAISED_ONE)
})

test.each([
  ['a missing count', { ...SUMMARY, losses: undefined }],
  ['a count that is no number', { ...SUMMARY, trades: '5' }],
  ['an average that is no number', { ...SUMMARY, average_net_pct: '-1.2063' }],
  ['no summary at all', null],
])('sum3: a message with %s is skipped', async (_, summary) => {
  const feed = await openPage({ summary: true })
  const before = feed.getSnapshot()
  send(11, 'alert', RAISED, { summary })
  expect(feed.getSnapshot()).toBe(before)
  expect(console.warn).toHaveBeenCalledTimes(1)
})
