// @vitest-environment happy-dom
import { act } from 'react'
import { type Root, createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { App } from './App.tsx'
import { Feed } from './feed.ts'

// The whole page in a simulated browser: it is clicked and typed into like a real one.
// The server is replaced: `sockets` are the WebSockets the page has opened, and `posts`
// the speeds it has sent.

class FakeSocket extends EventTarget {
  closed = false
  constructor() {
    super()
    sockets.push(this)
  }
  close() {
    this.closed = true
  }
}

const REPLAY = {
  status: 'IDLE',
  speed: null as number | null,
  session_time_tst: null as string | null,
  clean_ticks: 0,
  dirty_ticks: 0,
  flagged_ticks: 0,
  suppressed_alerts: 0,
  error: null as string | null,
}
const RUNNING = {
  ...REPLAY,
  status: 'RUNNING',
  speed: 60,
  session_time_tst: '2026-12-23T10:14:58+08:00',
  clean_ticks: 1651,
  dirty_ticks: 3,
}

let sockets: FakeSocket[]
let lists: number // how often GET /alerts was asked for
let posts: string[]
let postStatus: number
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WebSocket', FakeSocket)
  sockets = []
  lists = 0
  posts = []
  postStatus = 202
  localStorage.clear()
})

afterEach(async () => {
  await act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Open the page. Calling it again is what a reload does: nothing stays but the storage. */
async function open(replay: object = REPLAY, alerts: object[] = []) {
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (url === '/replay/start') {
      posts.push(options!.body as string)
      return new Response('{}', { status: postStatus })
    }
    lists += 1
    return new Response(JSON.stringify({ seq: 10, replay, alerts }))
  })
  document.documentElement.lang = 'en' // as in index.html
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root')!)
  await act(() => root.render(<App feed={new Feed()} />))
  await act(() => sockets.at(-1)!.dispatchEvent(new Event('open')))
}

const reload = async (replay?: object) => {
  await act(() => root.unmount())
  await open(replay)
}

const send = (message: object) =>
  act(() => sockets.at(-1)!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })))

/** What a reader sees, one space between the pieces. */
const text = () => {
  const pieces = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const words: string[] = []
  while (pieces.nextNode()) words.push(pieces.currentNode.textContent!)
  return words.join(' ').replace(/\s+/g, ' ').trim()
}

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const click = (selector: string) => act(() => find(selector).click())
const choose = (language: 'EN' | 'VI') => click(`button[lang="${language.toLowerCase()}"]`)
const field = () => find<HTMLInputElement>('input[type="text"]')
const checked = () => find<HTMLInputElement>('input:checked').value

const type = (value: string) =>
  act(() => {
    field().focus()
    // React watches the property itself, so it has to be set the way the browser does it.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })

const pressed = () =>
  [...document.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent)

// --- Two languages ----------------------------------------------------------

test('lang1: the page is in English until somebody chooses', async () => {
  await open()
  expect(text()).toContain('Taiwan Intraday Signal Replay')
  expect(pressed()).toEqual(['EN'])
  expect(document.documentElement.lang).toBe('en')
  expect(document.title).toBe('Taiwan Intraday Signal Replay')
})

test('lang2: there and back again', async () => {
  await open(RUNNING)
  const english = text()

  await choose('VI')
  expect(text()).toContain('Replay tín hiệu trong ngày, chứng khoán Đài Loan')
  expect(text()).toContain('Đang chạy')
  expect(pressed()).toEqual(['VI'])
  expect(document.documentElement.lang).toBe('vi')
  expect(document.title).toBe('Replay tín hiệu trong ngày, chứng khoán Đài Loan')

  await choose('EN')
  expect(text()).toBe(english)
  expect(pressed()).toEqual(['EN'])
  expect(document.documentElement.lang).toBe('en')
  expect(document.title).toBe('Taiwan Intraday Signal Replay')
})

test('lang3: the choice is remembered when the page is loaded again', async () => {
  await open()
  await choose('VI')

  await reload()
  expect(pressed()).toEqual(['VI'])
  expect(text()).toContain('Chưa có alert nào.')
  expect(document.documentElement.lang).toBe('vi')

  await choose('EN')
  await reload()
  expect(pressed()).toEqual(['EN'])
  expect(text()).toContain('No alerts yet.')
})

test('lang4: something else in the storage means English', async () => {
  await open()
  await choose('VI')
  const key = localStorage.key(0)!
  for (const value of ['fr', '', 'VI', 'null', 'toString']) {
    localStorage.setItem(key, value)
    await reload()
    expect(pressed(), value).toEqual(['EN'])
  }
})

const refuse = () => {
  throw new DOMException('The operation is insecure.', 'SecurityError')
}
describe.each([
  // Chrome with all cookies blocked: even looking at localStorage fails.
  ['the storage is forbidden', { get: refuse }],
  // Some browsers inside other apps have none.
  ['there is no storage', { value: null }],
  // The disk is full, or a private window.
  ['nothing can be saved', { value: { getItem: () => null, setItem: refuse } }],
  ['nothing can be read', { value: { getItem: refuse, setItem: () => {} } }],
])('%s', (_, storage) => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...storage })
  })
  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', real)
  })

  test('lang5: the page works, in English after every reload', async () => {
    await open(RUNNING)
    expect(text()).toContain('Clean ticks 1,651')

    await choose('VI') // still possible, only not remembered
    expect(text()).toContain('Tick sạch 1,651')

    await reload(RUNNING)
    expect(text()).toContain('Clean ticks 1,651')
  })
})

test('lang6: switching while a replay runs changes no number and no connection', async () => {
  await open(RUNNING, [{ alert_id: 'A' }, { alert_id: 'B' }])
  // The digits of the page in their order: clocks, session hours, speeds, counts, alerts.
  // The trading day is left out, because each language writes a date its own way.
  const numbers = () =>
    text().replace(/Wed, 23 Dec 2026|Thứ Tư, 23\/12\/2026/, '').match(/\d[\d,.:]*/g)
  const before = numbers()
  expect(before).toEqual(expect.arrayContaining(['10:14:58', '09:14:58', '1,651', '3', '2']))

  await choose('VI')
  expect(numbers()).toEqual(before)

  // The replay goes on, and the Vietnamese page follows it.
  const later = { ...RUNNING, session_time_tst: '2026-12-23T10:15:28+08:00', clean_ticks: 1666 }
  await send({ seq: 11, type: 'replay', data: later })
  await send({ seq: 12, type: 'alert', data: { alert_id: 'C' } })
  expect(text()).toContain('TST (UTC+8) 10:15:28')
  expect(text()).toContain('ICT (UTC+7) 09:15:28')
  expect(text()).toContain('Tick sạch 1,666')
  expect(text()).toContain('Alert 3')

  await choose('EN')
  expect(text()).toContain('Clean ticks 1,666')
  expect(text()).toContain('Alerts 3')

  // Still the first connection, and the list was loaded only once.
  expect(sockets).toHaveLength(1)
  expect(sockets[0]!.closed).toBe(false)
  expect(lists).toBe(1)
})

test('lang7: switching keeps what is being typed', async () => {
  await open()
  await type('120')
  const typed = field()

  await choose('VI')
  expect(field()).toBe(typed) // the same field, so the cursor stays where it is
  expect(field().value).toBe('120')
  expect(checked()).toBe('custom')

  await click('button[type="submit"]')
  expect(posts).toEqual(['{"speed":120}'])
})

test('lang8: switching keeps the chosen speed and starts nothing', async () => {
  await open()
  await click('input[value="300"]')
  await choose('VI')
  await choose('EN')
  expect(checked()).toBe('300')
  expect(posts).toEqual([])
})

test('lang9: a problem that is already shown changes its language too', async () => {
  await open()
  postStatus = 409
  await click('button[type="submit"]')
  expect(find('.problem').textContent).toBe(
    'A replay is already running. Wait until it has finished, then start a new one.',
  )

  await choose('VI')
  expect(find('.problem').textContent).toBe(
    'Đang có một replay chạy. Hãy đợi replay đó xong rồi mới chạy lại.',
  )
})

test('lang10: a lost server is explained in Vietnamese', async () => {
  await open(RUNNING)
  await choose('VI')
  await act(() => sockets.at(-1)!.dispatchEvent(new Event('close')))
  expect(text()).toContain('Đang kết nối lại…')
  expect(find('.warning').textContent).toBe(
    'Đã mất kết nối tới server. Trang đang tự kết nối lại. Trong lúc đó, giờ và các số liệu có thể đã cũ.',
  )
})

// --- The start button -------------------------------------------------------

test('click1: the chosen speed is sent', async () => {
  await open()
  await click('button[type="submit"]')
  await click('input[value="600"]')
  await click('button[type="submit"]')
  expect(posts).toEqual(['{"speed":60}', '{"speed":600}'])
})

test('click2: a speed that makes no sense is not sent', async () => {
  await open()
  await type('fast')
  await click('button[type="submit"]')
  expect(find('.problem').textContent).toBe('Enter a speed above 0, for example 120.')
  expect(posts).toEqual([])

  await type('1200') // the message goes as soon as the text changes
  expect(find('.problem').textContent).toBe('')
  await click('button[type="submit"]')
  expect(posts).toEqual(['{"speed":1200}'])
})

test('click3: a problem is gone when the situation is a new one', async () => {
  await open()
  postStatus = 409
  await click('button[type="submit"]')
  expect(find('.problem').textContent).not.toBe('')

  await send({ seq: 11, type: 'reset', data: RUNNING })
  expect(find('.problem').textContent).toBe('')
  expect(find<HTMLButtonElement>('button[type="submit"]').disabled).toBe(true)
})
