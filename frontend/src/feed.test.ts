import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Feed } from './feed.ts'

// A server that does nothing by itself. Each test decides what it answers, and when.
class FakeSocket extends EventTarget {
  static all: FakeSocket[] = []
  closed = false
  url: string

  constructor(url: string) {
    super()
    this.url = url
    FakeSocket.all.push(this)
  }
  close() {
    this.closed = true
  }
  accept() {
    this.dispatchEvent(new Event('open'))
  }
  send(message: unknown) {
    const data = typeof message === 'string' ? message : JSON.stringify(message)
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
  breakOff() {
    this.dispatchEvent(new Event('close'))
  }
}

interface Request {
  url: string
  answer: (body: unknown, status?: number) => Promise<void>
  fail: () => Promise<void>
}
let requests: Request[]

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  FakeSocket.all = []
  requests = []
  vi.stubGlobal('location', { href: 'http://127.0.0.1:8000/' })
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('fetch', (url: string) => {
    // Fake timers do not hold up promises: a few turns, and the page has read the answer.
    const settle = () => vi.advanceTimersByTimeAsync(0).then(() => {})
    return new Promise<Response>((resolve, reject) => {
      requests.push({
        url,
        answer: (body, status = 200) => {
          resolve(new Response(JSON.stringify(body), { status }))
          return settle()
        },
        fail: () => {
          reject(new TypeError('Failed to fetch'))
          return settle()
        },
      })
    })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const replay = (changes = {}) => ({
  status: 'RUNNING',
  speed: 60,
  session_time_tst: '2026-12-23T09:15:10+08:00',
  clean_ticks: 100,
  dirty_ticks: 1,
  flagged_ticks: 0,
  suppressed_alerts: 0,
  error: null,
  ...changes,
})
const alert = (id: string, report_status = 'WAITING_TRADE') => ({ alert_id: id, report_status })
const list = (seq: number, alerts: unknown[] = [], changes = {}) => ({
  seq,
  replay: replay(changes),
  alerts,
})

/** Open the page: what it shows can be read with view(). */
function openPage() {
  const feed = new Feed()
  const close = feed.subscribe(() => {})
  return { view: feed.getSnapshot, close, feed }
}

const newest = <T>(items: T[]) => items.at(-1)!
const socket = () => newest(FakeSocket.all)
const ids = (page: { view: Feed['getSnapshot'] }) => page.view().alerts.map((a) => a.alert_id)

/** Open the page and let it load this list. */
async function openLivePage(first = list(10)) {
  const page = openPage()
  socket().accept()
  await newest(requests).answer(first)
  expect(page.view().connection).toBe('LIVE')
  return page
}

// --- Loading the list and following the changes ----------------------------

test('sync1: the WebSocket is open before the list is asked for', async () => {
  const page = openPage()
  expect(FakeSocket.all.map((s) => s.url)).toEqual(['ws://127.0.0.1:8000/ws/alerts'])
  expect(requests).toEqual([])
  expect(page.view()).toEqual({ connection: 'CONNECTING', replay: null, alerts: [] })

  socket().accept()
  expect(requests.map((r) => r.url)).toEqual(['/alerts'])
  expect(page.view().connection).toBe('CONNECTING')

  await requests[0]!.answer(list(10, [alert('A')]))
  expect(page.view()).toEqual({ connection: 'LIVE', replay: replay(), alerts: [alert('A')] })
})

test('sync2: a page opened over https uses a secure WebSocket', () => {
  vi.stubGlobal('location', { href: 'https://example.test/' })
  openPage()
  expect(socket().url).toBe('wss://example.test/ws/alerts')
})

test('sync3: what arrives while the list is loading is not lost', async () => {
  const page = openPage()
  socket().accept()
  // The server made the list at 42. Alert C was raised right after, before the list arrived.
  socket().send({ seq: 43, type: 'alert', data: alert('C') })
  expect(ids(page)).toEqual([])

  await requests[0]!.answer(list(42, [alert('A'), alert('B')]))

  expect(ids(page)).toEqual(['A', 'B', 'C'])
})

test('sync4: what the list already contains is not applied again', async () => {
  const page = openPage()
  socket().accept()
  // 41 and 42 happened before the list was made, 43 after. The list knows that the report
  // of B is done; message 41 is from the time before.
  socket().send({ seq: 41, type: 'alert', data: alert('B', 'GENERATING') })
  socket().send({ seq: 42, type: 'replay', data: replay({ clean_ticks: 90 }) })
  socket().send({ seq: 43, type: 'replay', data: replay({ clean_ticks: 101 }) })

  await requests[0]!.answer(list(42, [alert('A', 'DONE'), alert('B', 'DONE')]))

  expect(page.view().alerts).toEqual([alert('A', 'DONE'), alert('B', 'DONE')])
  expect(page.view().replay).toEqual(replay({ clean_ticks: 101 }))
})

test('sync5: a message that comes late or twice changes nothing', async () => {
  const page = await openLivePage(list(10))
  socket().send({ seq: 15, type: 'replay', data: replay({ clean_ticks: 150 }) })
  const before = page.view()

  socket().send({ seq: 15, type: 'replay', data: replay({ clean_ticks: 150 }) })
  socket().send({ seq: 12, type: 'replay', data: replay({ clean_ticks: 120 }) })
  socket().send({ seq: 14, type: 'reset', data: replay({ clean_ticks: 0 }) })

  expect(page.view()).toBe(before) // the very same object, so React has nothing to do
  expect(before.replay).toEqual(replay({ clean_ticks: 150 }))
})

test('sync6: seq may skip numbers', async () => {
  // The server counts every tick, but reports the progress only twice a second.
  const page = await openLivePage(list(139))
  socket().send({ seq: 178, type: 'replay', data: replay({ clean_ticks: 170 }) })
  expect(page.view().replay?.clean_ticks).toBe(170)
})

test('sync7: a changed alert replaces its row and keeps its place', async () => {
  const page = await openLivePage(list(10, [alert('A'), alert('B')]))

  socket().send({ seq: 11, type: 'alert', data: alert('A', 'DONE') })
  socket().send({ seq: 12, type: 'alert', data: alert('C') })

  expect(page.view().alerts).toEqual([alert('A', 'DONE'), alert('B'), alert('C')])
})

test('sync8: the page is told about every change', async () => {
  const page = await openLivePage()
  const told = vi.fn()
  page.feed.subscribe(told)

  socket().send({ seq: 11, type: 'replay', data: replay({ clean_ticks: 101 }) })
  socket().send({ seq: 12, type: 'alert', data: alert('A') })
  socket().send({ seq: 12, type: 'alert', data: alert('A') }) // the same again

  expect(told).toHaveBeenCalledTimes(2)
})

// --- A second replay --------------------------------------------------------

test('reset1: a new replay removes the old alerts in every open tab', async () => {
  const old = list(200, [alert('A', 'DONE'), alert('B', 'DONE')], { status: 'FINISHED' })
  const tabs = [await openLivePage(old), await openLivePage(old)]
  expect(tabs.map(ids)).toEqual([['A', 'B'], ['A', 'B']])

  // Somebody presses the button in one tab. The server tells both.
  const fresh = replay({ clean_ticks: 0, dirty_ticks: 0, session_time_tst: null })
  for (const each of FakeSocket.all) each.send({ seq: 201, type: 'reset', data: fresh })

  for (const tab of tabs) {
    expect(tab.view()).toEqual({ connection: 'LIVE', replay: fresh, alerts: [] })
  }
})

test('reset2: the new replay raises the same alert ids again', async () => {
  const page = await openLivePage(list(200, [alert('A', 'DONE'), alert('B', 'DONE')]))
  socket().send({ seq: 201, type: 'reset', data: replay() })
  socket().send({ seq: 230, type: 'alert', data: alert('A') })
  expect(page.view().alerts).toEqual([alert('A')])
})

test('reset3: a new replay that starts while the old list is loading', async () => {
  const page = openPage()
  socket().accept()
  socket().send({ seq: 201, type: 'reset', data: replay({ clean_ticks: 0 }) })
  socket().send({ seq: 230, type: 'alert', data: alert('A') })

  await requests[0]!.answer(list(200, [alert('A', 'DONE'), alert('B', 'DONE')]))

  expect(page.view().alerts).toEqual([alert('A')])
  expect(page.view().replay?.clean_ticks).toBe(0)
})

// --- A lost connection ------------------------------------------------------

test('retry1: a lost connection is made again and the list is loaded again', async () => {
  const page = await openLivePage(list(10, [alert('A')]))

  socket().breakOff()
  // The last known numbers stay on the page, marked as not up to date.
  expect(page.view()).toEqual({
    connection: 'RECONNECTING',
    replay: replay(),
    alerts: [alert('A')],
  })
  expect(FakeSocket.all).toHaveLength(1)

  await vi.advanceTimersByTimeAsync(500)
  expect(FakeSocket.all).toHaveLength(2)
  expect(page.view().connection).toBe('RECONNECTING')
  socket().accept()
  await newest(requests).answer(list(300, [alert('X')], { status: 'INTERRUPTED' }))

  expect(page.view()).toEqual({
    connection: 'LIVE',
    replay: replay({ status: 'INTERRUPTED' }),
    alerts: [alert('X')], // replaced as a whole: A is gone
  })
})

test('retry2: each attempt waits longer than the one before, up to 5 seconds', async () => {
  openPage()
  // 0.5 s, then twice as long each time: 1, 2, 4. The next would be 8, but 5 is the limit.
  for (const seconds of [0.5, 1, 2, 4, 5, 5]) {
    const attempts = FakeSocket.all.length
    socket().breakOff()
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1)
    expect(FakeSocket.all).toHaveLength(attempts)
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeSocket.all).toHaveLength(attempts + 1)
  }
})

test('retry3: after a success the waiting starts from the beginning', async () => {
  openPage()
  for (const milliseconds of [500, 1000, 2000]) {
    socket().breakOff()
    await vi.advanceTimersByTimeAsync(milliseconds)
  }
  socket().accept()
  await newest(requests).answer(list(10))
  const attempts = FakeSocket.all.length

  socket().breakOff()
  await vi.advanceTimersByTimeAsync(500)

  expect(FakeSocket.all).toHaveLength(attempts + 1)
})

test.each([
  ['the server is gone', (request: Request) => request.fail()],
  ['the server has an error', (request: Request) => request.answer({ detail: 'x' }, 500)],
  ['a proxy answers', (request: Request) => request.answer(list(10), 502)],
  ['the answer is no list', (request: Request) => request.answer({ hello: 'world' })],
])('retry4: no list because %s: try again later', async (_, respond) => {
  const page = openPage()
  socket().accept()
  await respond(newest(requests))

  expect(page.view()).toEqual({ connection: 'RECONNECTING', replay: null, alerts: [] })
  expect(socket().closed).toBe(true)
  expect(FakeSocket.all).toHaveLength(1)

  await vi.advanceTimersByTimeAsync(500)
  expect(FakeSocket.all).toHaveLength(2)
  socket().accept()
  await newest(requests).answer(list(10))
  expect(page.view().connection).toBe('LIVE')
})

test('retry5: a server that accepts but never answers is given up after 10 seconds', async () => {
  const page = openPage()
  socket().accept()
  await vi.advanceTimersByTimeAsync(9_999)
  expect(page.view().connection).toBe('CONNECTING')
  await vi.advanceTimersByTimeAsync(1)
  expect(page.view().connection).toBe('RECONNECTING')
  expect(socket().closed).toBe(true)
})

test('retry6: a loaded page is never given up for being quiet', async () => {
  // Nothing is sent when no replay is running, for hours if need be.
  const page = await openLivePage(list(10, [], { status: 'FINISHED' }))
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(page.view().connection).toBe('LIVE')
  expect(FakeSocket.all).toHaveLength(1)
})

test('retry7: a late answer to the lost connection is ignored', async () => {
  const page = openPage()
  socket().accept()
  socket().breakOff()
  await vi.advanceTimersByTimeAsync(500)
  socket().accept()
  await requests[1]!.answer(list(20, [alert('NEW')]))

  await requests[0]!.answer(list(10, [alert('OLD')]))

  expect(ids(page)).toEqual(['NEW'])
  expect(page.view().connection).toBe('LIVE')
})

test('retry8: a late message of the lost connection is ignored', async () => {
  const page = await openLivePage()
  const lost = socket()
  lost.breakOff()
  await vi.advanceTimersByTimeAsync(500)
  socket().accept()
  await newest(requests).answer(list(20))

  lost.send({ seq: 21, type: 'alert', data: alert('OLD') })
  lost.breakOff()

  expect(ids(page)).toEqual([])
  expect(page.view().connection).toBe('LIVE')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(FakeSocket.all).toHaveLength(2)
})

test('retry9: a restarted server may count from a lower seq', async () => {
  // A killed server only remembers the seq of its last write to the disk.
  const page = await openLivePage(list(500))
  socket().breakOff()
  await vi.advanceTimersByTimeAsync(500)
  socket().accept()
  await newest(requests).answer(list(137, [], { status: 'INTERRUPTED' }))

  socket().send({ seq: 138, type: 'reset', data: replay({ clean_ticks: 0 }) })

  expect(page.view().replay).toEqual(replay({ clean_ticks: 0 }))
})

test('retry10: a closed page stops trying', async () => {
  const connected = await openLivePage()
  connected.close()
  expect(socket().closed).toBe(true)

  const waiting = openPage()
  socket().breakOff()
  waiting.close()

  await vi.advanceTimersByTimeAsync(60_000)
  expect(FakeSocket.all).toHaveLength(2)
})

test('retry11: closed and opened again at once, as React does while developing', async () => {
  const page = openPage()
  page.close()
  page.feed.subscribe(() => {})
  expect(FakeSocket.all).toHaveLength(2)

  socket().accept()
  await newest(requests).answer(list(10, [alert('A')]))

  expect(ids(page)).toEqual(['A'])
  expect(page.view().connection).toBe('LIVE')
})

// --- Messages that make no sense --------------------------------------------

const NONSENSE = [
  'hello',
  '',
  'null',
  '{"seq": 11, "type": "rep',
  { seq: 11 },
  { seq: 11, type: 'weather', data: {} },
  { seq: 11, type: 'reset', data: null },
  { seq: 11, type: 'replay', data: { status: 'RUNNING' } },
  { seq: 11, type: 'replay', data: replay({ session_time_tst: 'soon' }) },
  { seq: 11, type: 'alert', data: {} },
]

test('bad1: a broken message is skipped and the next good one still counts', async () => {
  const page = await openLivePage(list(10, [alert('A')]))
  const before = page.view()

  for (const message of NONSENSE) socket().send(message)
  expect(page.view()).toBe(before)
  expect(console.warn).toHaveBeenCalledTimes(NONSENSE.length)

  socket().send({ seq: 11, type: 'alert', data: alert('B') })
  expect(ids(page)).toEqual(['A', 'B'])
})

test('bad2: a broken message while the list is loading does no harm either', async () => {
  const page = openPage()
  socket().accept()
  for (const message of NONSENSE) socket().send(message)
  socket().send({ seq: 11, type: 'alert', data: alert('B') })

  await requests[0]!.answer(list(10, [alert('A')]))

  expect(ids(page)).toEqual(['A', 'B'])
})
