import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Feed } from './feed.ts'
import { MARKET, candle, symbolWith } from './testData.ts'

// The candles of one minute, which come together with those of five. How the feed keeps the market
// up to date is tested in feed.market.test.ts.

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

const minute = (time: string, price: number) => candle(time, [price, price, price, price])
const loaded = { ...symbolWith('2330', [minute('09:15', 1055)]), minute_candles: [minute('09:16', 1060), minute('09:17', 1055)] }
let asked: string[]

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  asked = []
  vi.stubGlobal('location', { href: 'http://127.0.0.1:8000/' })
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url)
    const replay = {
      ...{ status: 'RUNNING', speed: 60, session_time_tst: MARKET.session_time_tst, error: null },
      ...{ clean_ticks: 1, dirty_ticks: 0, flagged_ticks: 0, suppressed_alerts: 0 },
    }
    const answer = url.startsWith('/market') ? { ...MARKET, symbols: [loaded] } : { replay, alerts: [] }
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
const send = (symbols: object[]) => {
  const message = { seq: 11, type: 'market', data: { ...MARKET, symbols, news: [] } }
  FakeSocket.last.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
}

test('minutes1: only who wants them asks for them', async () => {
  await openPage({ market: true, minuteCandles: true })
  expect(FakeSocket.last.url).toBe('ws://127.0.0.1:8000/ws/alerts?market=true&minute_candles=true')
  expect(asked).toEqual(['/alerts', '/market?minute_candles=true'])

  asked = []
  await openPage({ market: true })
  expect(FakeSocket.last.url).toBe('ws://127.0.0.1:8000/ws/alerts?market=true')
  expect(asked).toEqual(['/alerts', '/market'])
})

test('minutes2: a message replaces the minute that grows and adds the next one', async () => {
  const feed = await openPage({ market: true, minuteCandles: true })
  const [grown, next] = [minute('09:17', 1065), minute('09:18', 1070)]
  send([{ ...symbolWith('2330', [minute('09:15', 1070)]), minute_candles: [grown, next] }])
  const [symbol] = feed.getSnapshot().market!.symbols
  expect(symbol!.minute_candles).toEqual([minute('09:16', 1060), grown, next])
  expect(symbol!.candles).toEqual([minute('09:15', 1070)])
})

test('minutes3: a message with a broken minute is skipped', async () => {
  const feed = await openPage({ market: true, minuteCandles: true })
  const before = feed.getSnapshot()
  send([{ ...loaded, minute_candles: [{ ...minute('09:18', 1), close: null }] }])
  send([{ ...loaded, minute_candles: 'none' }])
  expect(feed.getSnapshot()).toBe(before)
  expect(console.warn).toHaveBeenCalledTimes(2)
})
