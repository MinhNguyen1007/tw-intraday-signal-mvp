import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Feed } from './feed.ts'
import {
  FIRST_CANDLE,
  MARKET,
  NO_MARKET,
  SECOND_CANDLE,
  alertNamed,
  candle,
  newsItem,
  symbolWith,
} from './testData.ts'

// The feed of a page with a chart. It has two lists to load, GET /alerts and GET /market, and
// one WebSocket for both. What concerns the alerts alone is tested in feed.test.ts.

class FakeSocket extends EventTarget {
  static all: FakeSocket[] = []
  url: string
  constructor(url: string) {
    super()
    this.url = url
    FakeSocket.all.push(this)
  }
  close() {}
  send(message: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
  }
}

let answers: Record<string, (body: unknown, status?: number) => Promise<void>>

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  FakeSocket.all = []
  answers = {}
  vi.stubGlobal('location', { href: 'http://127.0.0.1:8000/' })
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('fetch', (url: string) => {
    return new Promise<Response>((resolve) => {
      answers[url] = async (body, status = 200) => {
        resolve(new Response(JSON.stringify(body), { status }))
        await vi.advanceTimersByTimeAsync(0)
      }
    })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const replay = (clean_ticks: number) => ({
  status: 'RUNNING',
  speed: 60,
  session_time_tst: '2026-12-23T09:18:08+08:00',
  clean_ticks,
  dirty_ticks: 1,
  flagged_ticks: 0,
  suppressed_alerts: 0,
  error: null,
})
const list = (seq: number, alerts: unknown[] = []) => ({ seq, replay: replay(100), alerts })
const socket = () => FakeSocket.all.at(-1)!

function openPage() {
  const feed = new Feed({ market: true })
  feed.subscribe(() => {})
  socket().dispatchEvent(new Event('open'))
  return feed
}

async function openLivePage(market: object = MARKET, seq = 10) {
  const feed = openPage()
  await answers['/alerts']!(list(seq))
  await answers['/market']!({ seq, ...market })
  expect(feed.getSnapshot().connection).toBe('LIVE')
  return feed
}

test('market1: both lists are loaded, and the page is shown when both are there', async () => {
  const feed = openPage()
  expect(socket().url).toBe('ws://127.0.0.1:8000/ws/alerts?market=true')
  expect(Object.keys(answers)).toEqual(['/alerts', '/market'])
  expect(feed.getSnapshot().market).toBeNull()

  await answers['/alerts']!(list(10))
  expect(feed.getSnapshot().connection).toBe('CONNECTING')
  await answers['/market']!({ seq: 10, ...MARKET })
  expect(feed.getSnapshot()).toEqual({
    connection: 'LIVE',
    replay: replay(100),
    alerts: [],
    market: MARKET,
  })
})

test('market2: a message replaces the candle that grows and adds the next one', async () => {
  const feed = await openLivePage()
  const before = feed.getSnapshot().market!
  const grown = candle('09:15', [1055, 1065, 1045, 1065], [4000, 800, 100])
  const next = candle('09:20', [1065, 1065, 1065, 1065], [150, 0, 0])
  const now = symbolWith('2330', [grown, next])
  socket().send({
    seq: 12,
    type: 'market',
    data: { ...MARKET, session_time_tst: '2026-12-23T09:18:40+08:00', symbols: [now], news: [] },
  })

  const { market } = feed.getSnapshot()
  expect(market!.session_time_tst).toBe('2026-12-23T09:18:40+08:00')
  expect(market!.symbols.map((each) => each.symbol)).toEqual(['2317', '2330'])
  const others = MARKET.symbols[1]!.candles.slice(0, 3)
  expect(market!.symbols[1]).toEqual({ ...now, candles: [...others, grown, next] })
  // 2317 has not traded, so it is the very same object and its chart has nothing to do.
  expect(market!.symbols[0]).toBe(before.symbols[0])
  expect(market!.news).toEqual(MARKET.news)
})

test('market3: a symbol that trades for the first time gets its place in the order', async () => {
  const first = symbolWith('2330', [FIRST_CANDLE])
  const feed = await openLivePage({ ...MARKET, symbols: [first], news: [] })
  const other = symbolWith('2317', [candle('09:00', [185, 185, 185, 185])])
  socket().send({ seq: 11, type: 'market', data: { ...MARKET, symbols: [other], news: [] } })
  expect(feed.getSnapshot().market!.symbols).toEqual([other, first])
})

test('market4: news is added once, even if the page knows it already', async () => {
  const feed = await openLivePage()
  // The server had last told about N02. This page was loaded later and has N04 from the list.
  const news = [newsItem('N04', '09:18:00', '2330'), newsItem('N08', '09:40:00', '2317')]
  socket().send({ seq: 11, type: 'market', data: { ...MARKET, symbols: [], news } })
  expect(feed.getSnapshot().market!.news.map((item) => item.id)).toEqual([
    ...['N01', 'N07', 'N02', 'N04', 'N08'],
  ])
})

test('market5: the two lists may be from different moments', async () => {
  const feed = openPage()
  const early = symbolWith('2330', [candle('09:00', [1, 1, 1, 1])])
  // The alerts were read at 20, the market at 22, and all this happened in between and after.
  socket().send({ seq: 21, type: 'alert', data: alertNamed('A') })
  socket().send({ seq: 21, type: 'market', data: { ...MARKET, symbols: [early], news: [] } })
  socket().send({ seq: 23, type: 'alert', data: alertNamed('B') })
  await answers['/market']!({ seq: 22, ...MARKET })
  await answers['/alerts']!(list(20))

  expect(feed.getSnapshot().alerts.map((alert) => alert.alert_id)).toEqual(['A', 'B'])
  expect(feed.getSnapshot().market).toEqual(MARKET) // 21 is older than the list, so no 1
})

test('market6: a new replay empties the market in every open tab', async () => {
  const feed = await openLivePage()
  socket().send({ seq: 11, type: 'reset', data: replay(0) })
  expect(feed.getSnapshot().market).toEqual(NO_MARKET)

  const first = symbolWith('2330', [candle('09:00', [1050, 1050, 1050, 1050])])
  socket().send({ seq: 12, type: 'market', data: { ...MARKET, symbols: [first], news: [] } })
  expect(feed.getSnapshot().market!.symbols).toEqual([first]) // nothing of the old day
})

test('market7: a new replay that starts between the two lists', async () => {
  const feed = openPage()
  await answers['/market']!({ seq: 10, ...MARKET }) // still the old day
  socket().send({ seq: 11, type: 'reset', data: replay(0) })
  await answers['/alerts']!(list(12)) // already the new one
  expect(feed.getSnapshot().market).toEqual(NO_MARKET)
})

test('market8: a message that comes late or twice changes nothing', async () => {
  const feed = await openLivePage(MARKET, 10)
  const before = feed.getSnapshot()
  const old = symbolWith('2330', [candle('09:05', [1, 1, 1, 1])])
  socket().send({ seq: 10, type: 'market', data: { ...MARKET, symbols: [old] } })
  socket().send({ seq: 9, type: 'reset', data: replay(0) })
  expect(feed.getSnapshot()).toBe(before)
})

test('market9: without a usable market the page tries again instead of showing half of it', async () => {
  const feed = openPage()
  await answers['/alerts']!(list(10))
  await answers['/market']!({ seq: 10, ...MARKET }, 500)
  expect(feed.getSnapshot().connection).toBe('RECONNECTING')
  await vi.advanceTimersByTimeAsync(500)
  expect(FakeSocket.all).toHaveLength(2)
})

const broken = (changes: object) => symbolWith('2330', [SECOND_CANDLE], changes)

test.each([
  ['no list of symbols', { symbols: null }],
  ['a candle without a time', { symbols: [broken({ candles: [{ ...SECOND_CANDLE, time_tst: '' }] })] }],
  ['a price that is a text', { symbols: [broken({ last_price: '1055' })] }],
  ['a volume below zero', { symbols: [broken({ volume: -1 })] }],
  ['a time without a timezone', { news: [newsItem('N', '', '2330', { timestamp_tst: '2026-12-23T09:00:00' })] }],
  ['news without a body', { news: [newsItem('N', '09:00:00', '2330', { body: undefined })] }],
  ['candles of no length', { candle_minutes: 0 }],
  ['a session without an end', { session_close_tst: null }],
])('market10: a message with %s is skipped', async (_, changes) => {
  const feed = await openLivePage()
  const before = feed.getSnapshot()
  socket().send({ seq: 11, type: 'market', data: { ...MARKET, ...changes } })
  expect(feed.getSnapshot()).toBe(before)
  expect(console.warn).toHaveBeenCalledOnce()
})
