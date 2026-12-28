// @vitest-environment happy-dom
import { act } from 'react'
import { type Root, createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { App } from './App.tsx'
import { Feed } from './feed.ts'
import {
  FIRST,
  HOLDING,
  RAISED,
  SAMPLE_DAY,
  SOLD,
  WRITING,
  alertNamed,
  alertWith,
  answerFor,
} from './testData.ts'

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

/** The page is waiting for a report. The test decides when the server answers, and what. */
class ReportRequest {
  readonly id: string
  readonly signal: AbortSignal
  #reply!: (response: Response | Promise<never>) => void
  readonly response = new Promise<Response>((resolve) => (this.#reply = resolve))

  constructor(url: string, options: RequestInit) {
    this.id = decodeURIComponent(url.split('/')[2]!)
    this.signal = options.signal!
  }
  // The signal is ignored on purpose: an answer can already be on its way when it is given.
  answer = (changes: object = {}, news?: object[]) =>
    this.reply(new Response(JSON.stringify(answerFor(this.id, changes, news))))
  /** An error, even if something that looks like a report comes with it. */
  fail = () => this.reply(new Response(JSON.stringify(answerFor(this.id)), { status: 500 }))
  unreachable = () => this.reply(Promise.reject(new TypeError('Failed to fetch')))
  reply = (response: Response | Promise<never>) => act(async () => this.#reply(response))
}

let sockets: FakeSocket[]
let lists: number // how often GET /alerts was asked for
let posts: string[]
let postStatus: number
let reports: ReportRequest[] // every report the page has asked for
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WebSocket', FakeSocket)
  sockets = []
  lists = 0
  posts = []
  postStatus = 202
  reports = []
  localStorage.clear()
  vi.spyOn(console, 'error')
})

afterEach(async () => {
  await act(() => root.unmount())
  // React reports its own problems here, such as two rows that it cannot tell apart.
  expect(console.error).not.toHaveBeenCalled()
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
    if (url.endsWith('/report')) {
      reports.push(new ReportRequest(url, options!))
      return reports.at(-1)!.response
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
  expect(text()).toContain('Mô phỏng tín hiệu trong ngày trên thị trường Đài Loan')
  expect(text()).toContain('Đang chạy')
  expect(pressed()).toEqual(['VI'])
  expect(document.documentElement.lang).toBe('vi')
  expect(document.title).toBe('Mô phỏng tín hiệu trong ngày trên thị trường Đài Loan')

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
  expect(text()).toContain('Chưa có cảnh báo nào')
  expect(document.documentElement.lang).toBe('vi')

  await choose('EN')
  await reload()
  expect(pressed()).toEqual(['EN'])
  expect(text()).toContain('No alerts yet')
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
  await open(RUNNING, [alertNamed('A'), alertNamed('B')])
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
  await send({ seq: 12, type: 'alert', data: alertNamed('C') })
  expect(text()).toContain('TST (UTC+8) 10:15:28')
  expect(text()).toContain('ICT (UTC+7) 09:15:28')
  expect(text()).toContain('Tick sạch 1,666')
  expect(text()).toContain('Cảnh báo 3')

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
    'A replay is already running. Wait until it has finished.',
  )

  await choose('VI')
  expect(find('.problem').textContent).toBe(
    'Đang có lượt mô phỏng khác chạy. Đợi chạy xong rồi thử lại.',
  )
})

test('lang10: a lost server is explained in Vietnamese', async () => {
  await open(RUNNING)
  await choose('VI')
  await act(() => sockets.at(-1)!.dispatchEvent(new Event('close')))
  expect(text()).toContain('Đang kết nối lại…')
  expect(find('.warning').textContent).toBe('Mất kết nối. Giờ và số liệu có thể đã cũ. Kiểm tra server.')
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
  expect(find('.problem').textContent).toBe('Enter a number above 0 without separators, e.g. 120.')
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

test('speed5: a page that is loaded again shows the speed of the last replay', async () => {
  await open({ ...RUNNING, status: 'FINISHED', speed: 600 })
  expect(checked()).toBe('600')

  await reload({ ...RUNNING, status: 'INTERRUPTED', speed: 1200 })
  expect(checked()).toBe('custom')
  expect(field().value).toBe('1200')
  await click('button[type="submit"]')
  expect(posts).toEqual(['{"speed":1200}'])

  await reload(REPLAY) // there was no replay yet, so it is the speed of the server
  expect(checked()).toBe('60')
})

test('speed6: a replay of another tab does not change what is chosen here', async () => {
  await open()
  await click('input[value="300"]')
  await send({ seq: 11, type: 'reset', data: { ...RUNNING, speed: 1200 } })
  expect(checked()).toBe('custom') // while it runs, every tab shows the true speed
  await send({ seq: 12, type: 'replay', data: { ...RUNNING, speed: 1200, status: 'FINISHED' } })
  expect(checked()).toBe('300')
})

test('speed7: what was typed is shown the same way during and after the replay', async () => {
  await open()
  await type('600x') // there is a button for this speed
  await click('button[type="submit"]')
  expect(posts).toEqual(['{"speed":600}'])
  const shown = () => [checked(), field().value]
  await send({ seq: 11, type: 'reset', data: { ...RUNNING, speed: 600 } })
  expect(shown()).toEqual(['600', ''])
  await send({ seq: 12, type: 'replay', data: { ...RUNNING, speed: 600, status: 'FINISHED' } })
  expect(shown()).toEqual(['600', ''])

  // What was typed but then not used does not come back either.
  await type('777')
  await click('input[value="300"]')
  await click('button[type="submit"]')
  await send({ seq: 13, type: 'reset', data: { ...RUNNING, speed: 300 } })
  await send({ seq: 14, type: 'replay', data: { ...RUNNING, speed: 300, status: 'FINISHED' } })
  expect(shown()).toEqual(['300', ''])
})

test('focus1: starting a replay does not send the keyboard back to the top of the page', async () => {
  await open()
  const button = find<HTMLButtonElement>('button[type="submit"]')
  await act(() => button.focus())
  await click('button[type="submit"]')
  await send({ seq: 11, type: 'reset', data: RUNNING })
  // The button is locked now, and a locked button cannot keep the focus.
  expect(button.disabled).toBe(true)
  expect(document.activeElement).toBe(find('.status'))
  expect(document.activeElement!.textContent).toBe('RUNNING')
  expect(find('.status').tabIndex).toBe(-1) // not a stop of its own
})

// --- The table of alerts ----------------------------------------------------

const FINISHED = { ...RUNNING, status: 'FINISHED' }

let seq = 100
const sendAlert = (alert: object) => send({ seq: (seq += 1), type: 'alert', data: alert })
const sendReset = () => send({ seq: (seq += 1), type: 'reset', data: { ...RUNNING, clean_ticks: 0 } })

/** From top to bottom, so the newest alert is row 0. */
const rows = () => [...document.querySelectorAll<HTMLElement>('tbody tr')]
const cells = (row: number) => [...rows()[row]!.children].map((cell) => cell.textContent)
const clickRow = (row: number) => act(() => rows()[row]!.click())
const pressReport = (row: number) => act(() => rows()[row]!.querySelector('button')!.click())
/** The rows that are marked as open. */
const openRows = () => rows().flatMap((row, i) => (row.querySelector('[aria-pressed="true"]') ? [i] : []))
const panel = () => find('.report').textContent!

test('live1: an alert appears at once and changes in its own row', async () => {
  await open(RUNNING, [alertNamed('OLDER')])
  expect(rows()).toHaveLength(1)

  // Trade, entry, exit, gross, net, report, Telegram
  await sendAlert(RAISED)
  expect(cells(0).slice(5)).toEqual(['Waiting for entry', '–', '–', '–', '–', 'Waiting for exit', 'Mock'])
  await sendAlert(HOLDING)
  expect(cells(0).slice(5)).toEqual(['Open', '1,060', '–', '–', '–', 'Waiting for exit', 'Mock'])
  await sendAlert(SOLD)
  const sold = ['Closed', '1,060', '1,050', '-0.9434%', '-1.5081%']
  expect(cells(0).slice(5)).toEqual([...sold, 'Queued', 'Mock'])
  await sendAlert(WRITING)
  expect(cells(0).slice(5)).toEqual([...sold, 'Writing', 'Mock'])
  await sendAlert(FIRST)
  expect(cells(0).slice(5)).toEqual([...sold, 'FALLBACK', 'Mock'])

  expect(rows()).toHaveLength(2) // the older one is still below it
  expect(lists).toBe(1) // nothing was loaded again
})

test('order1: the newest alert is on top', async () => {
  await open(RUNNING, SAMPLE_DAY.slice(0, 5))
  const times = () => rows().map((_, i) => cells(i)[0]!.slice(0, 8))
  expect(times()).toEqual(['11:40:00', '11:05:18', '10:20:00', '09:45:07', '09:15:10'])
  await sendAlert(SAMPLE_DAY[5]!)
  expect(times()).toEqual(['12:30:09', '11:40:00', '11:05:18', '10:20:00', '09:45:07', '09:15:10'])
  // Only its own row changes when a trade or a report goes on. No row changes its place.
  await sendAlert({ ...SAMPLE_DAY[1]!, delivery_status: 'SENT' })
  expect(times()[4]).toBe('09:45:07')
  expect(cells(4).at(-1)).toBe('Sent')
})

test('live2: the message to Telegram has its own way, in the same row', async () => {
  await open(RUNNING)
  await sendAlert({ ...RAISED, delivery_status: 'PENDING' })
  expect(cells(0).slice(-2)).toEqual(['Waiting for exit', 'Waiting'])
  await sendAlert({ ...RAISED, delivery_status: 'SENT' })
  expect(cells(0).slice(-2)).toEqual(['Waiting for exit', 'Sent'])
  await sendAlert({ ...FIRST, delivery_status: 'SENT' })
  expect(cells(0).slice(-2)).toEqual(['FALLBACK', 'Sent'])
  expect(rows()).toHaveLength(1)
})

test('empty1: without alerts the page says so in three words', async () => {
  await open()
  const empty = () => find('.results .empty').textContent
  expect(empty()).toBe('No alerts yet')
  expect(document.querySelector('table')).toBeNull()
  await choose('VI')
  expect(empty()).toBe('Chưa có cảnh báo nào')

  await choose('EN')
  await sendReset()
  expect(empty()).toBe('No alerts yet')
})

// --- The report panel -------------------------------------------------------

test('open1: a click anywhere on a row opens its report', async () => {
  await open(FINISHED, SAMPLE_DAY)
  expect(panel()).toContain('Select an alert')
  expect(reports).toHaveLength(0)

  await clickRow(5) // the second alert of seven, counted from below
  expect(reports.map((r) => r.id)).toEqual(['2317-20261223T094507-SPLIT-BUY-391'])
  expect(openRows()).toEqual([5])
  expect(panel()).toContain('Loading the report')

  await reports[0]!.answer()
  expect(panel()).toContain('2317 BUY')
  expect(panel()).toContain('09:45:07 TST')
  expect(panel()).toContain('08:45:07 ICT')
  expect(panel()).toContain('VERIFIED')
})

test('open2: the button in a row does the same, once', async () => {
  // A browser presses a real button for Enter and for the space bar.
  await open(FINISHED, SAMPLE_DAY)
  const button = rows()[2]!.querySelector('button')!
  expect(button.type).toBe('button')
  expect(button.tabIndex).toBe(0)
  await pressReport(2)
  expect(openRows()).toEqual([2])
  expect(reports).toHaveLength(1)
})

test('open3: new and changed rows do not close the open report', async () => {
  await open(RUNNING, SAMPLE_DAY.slice(0, 2))
  await clickRow(1) // the first alert
  await reports[0]!.answer()
  const before = panel()

  await sendAlert(SAMPLE_DAY[2]!)
  await sendAlert({ ...SAMPLE_DAY[1]!, report_status: 'FAILED', verification_status: null })
  expect(rows()).toHaveLength(3)
  expect(openRows()).toEqual([2]) // the same alert, one row further down
  expect(panel()).toBe(before)
  expect(reports).toHaveLength(1)
})

test('open4: switching the language keeps the open report and all numbers', async () => {
  await open(FINISHED, SAMPLE_DAY)
  await clickRow(0)
  await reports[0]!.answer()
  const numbers = () => rows().map((_, i) => [0, 1, 2, 4, 6, 7, 8, 9].map((column) => cells(i)[column]))
  const before = numbers()

  await choose('VI')
  expect(numbers()).toEqual(before)
  expect(openRows()).toEqual([0])
  expect(panel()).toContain('A desk noted steady early bids.')
  expect(reports).toHaveLength(1)
})

test('sources1: every sentence stands with its sources, and cited news can be read', async () => {
  await open(FINISHED, [FIRST])
  await clickRow(0)
  await reports[0]!.answer()

  const claims = [...document.querySelectorAll('.claims li')].map((claim) => ({
    text: claim.querySelector('p')!.textContent,
    sources: [...claim.querySelectorAll('.sources button')].map((source) => source.textContent),
  }))
  expect(claims).toEqual([
    { text: 'The simulated trade entered at 1,060 TWD at 09:15:12 TST.', sources: ['Alert'] },
    { text: 'A desk noted steady early bids.', sources: ['N02'] },
  ])
  expect(find('.source-list').textContent).toContain(FIRST.alert_id) // the full name of "Alert"
  const news = find('.news').textContent
  expect(news).toContain('N02')
  expect(news).toContain('[Mock] Institutional desk notes steady early bids in foundry bellwether')
  expect(news).toContain('09:10:00 TST')
  expect(news).toContain('08:10:00 ICT') // one hour behind
  expect(news).toContain('Wed, 23 Dec 2026')
  expect(panel()).toContain('Internal simulated research note, not trading advice.')
})

test('sources4: every piece of news has its own title and time', async () => {
  await open(FINISHED, [FIRST])
  await clickRow(0)
  const news = (id: string, time: string) => ({
    id,
    timestamp_tst: `2026-12-23T${time}+08:00`,
    headline: `title of ${id}`,
  })
  await reports[0]!.answer({ claims: [{ text: 'Two notes.', citations: ['N02', 'N01'] }] }, [
    news('N01', '08:45:00'),
    news('N02', '09:10:00'),
  ])
  const shown = [...document.querySelectorAll('.news dd')].map((item) => item.textContent)
  expect(shown).toEqual([
    'title of N0209:10:00 TST (08:10:00 ICT), Wed, 23 Dec 2026',
    'title of N0108:45:00 TST (07:45:00 ICT), Wed, 23 Dec 2026',
  ])
})

test('sources2: cited news whose title is missing is still named', async () => {
  await open(FINISHED, [FIRST])
  await clickRow(0)
  await reports[0]!.answer({}, [])
  expect(find('.news').textContent).toContain('N02')
  expect(find('.news').textContent).toContain('Title not available')
})

test('sources3: a report that cites no news has no list of news', async () => {
  await open(FINISHED, [FIRST])
  await clickRow(0)
  await reports[0]!.answer({ claims: [{ text: 'It was a print.', citations: [FIRST.alert_id] }] }, [])
  expect(document.querySelector('.news')).toBeNull()
})

/** What a hidden note says that stands somewhere inside of this element. */
const noteIn = (selector: string) =>
  find(selector).querySelector('[aria-description]')?.getAttribute('aria-description')

test('verdict1: VERIFIED stands alone, and its hidden note promises no more than was checked', async () => {
  await open(FINISHED, [FIRST])
  await clickRow(0)
  await reports[0]!.answer()
  expect(find('.verdict').textContent).toBe('VERIFIED')
  expect(noteIn('.verdict')).toBe('Figures checked against source data')
  await choose('VI')
  expect(find('.verdict').textContent).toBe('VERIFIED')
  expect(noteIn('.verdict')).toBe('Số liệu đã được đối chiếu với dữ liệu gốc')
})

test.each([
  ['NO_PROVIDER', 'AI not configured', 'Chưa cấu hình AI'],
  ['NO_API_KEY', 'AI API key missing', 'Thiếu API key của AI'],
  ['NO_MODEL', 'AI model not set', 'Chưa chọn model AI'],
  ['LLM_TIMEOUT', 'AI service timed out', 'AI không trả lời kịp'],
  ['LLM_ERROR', 'No valid AI response', 'AI không trả lời hợp lệ'],
  ['VERIFICATION_FAILED', 'AI draft failed verification', 'Bản nháp AI không qua kiểm tra'],
  // A reason that a later server may add, and one that every object has.
  ['BAD_WEATHER', 'Unknown reason', 'Không rõ lý do'],
  ['toString', 'Unknown reason', 'Không rõ lý do'],
  [null, 'Unknown reason', 'Không rõ lý do'],
])('verdict2: FALLBACK because of %s', async (fallback_reason, english, vietnamese) => {
  await open(FINISHED, [FIRST])
  await clickRow(0)
  await reports[0]!.answer({ verification_status: 'FALLBACK', fallback_reason })
  expect(find('.verdict').textContent).toBe(`FALLBACK Template report · ${english}`)
  await choose('VI')
  expect(find('.verdict').textContent).toBe(`FALLBACK Báo cáo theo mẫu · ${vietnamese}`)
})

// Every status of app/bot.py. Only a failed message needs more than its status.
test.each([
  ['PENDING', 'Waiting', 'Đang chờ', 'Not confirmed by Telegram yet'],
  ['SENT', 'Sent', 'Đã gửi', undefined],
  ['MOCK', 'Mock', 'Giả lập', 'Not sent, saved to logs/bot_alerts.jsonl'],
])('telegram3: %s is shown as a status only', async (delivery_status, english, vietnamese, note) => {
  await open(FINISHED, [alertWith({ delivery_status })])
  await clickRow(0)
  expect(find('.delivery').textContent).toBe(`Telegram: ${english}`)
  expect(noteIn('.delivery')).toBe(note)
  await choose('VI')
  expect(find('.delivery').textContent).toBe(`Telegram: ${vietnamese}`)
})

// Every reason why a message failed.
test.each([
  ['WRONG_TOKEN', 'Bot token rejected.', 'Sai token của bot.'],
  ['CHAT_REFUSED', 'Bot cannot write to this chat.', 'Bot không gửi được vào chat này.'],
  ['REJECTED', 'Message refused by Telegram.', 'Telegram từ chối tin.'],
  ['RATE_LIMITED', 'Too many messages for Telegram.', 'Gửi quá nhiều tin.'],
  ['UNREACHABLE', 'No connection to Telegram, nothing sent.', 'Không kết nối được Telegram, tin chưa được gửi.'],
  ['UNCLEAR', 'Not confirmed by Telegram.', 'Telegram chưa xác nhận.'],
  ['SERVER_STOPPED', 'Server stopped before Telegram confirmed.', 'Server tắt trước khi Telegram xác nhận.'],
  ['NEVER_SENT', 'Alert from an older version without Telegram.', 'Cảnh báo từ phiên bản cũ, chưa có Telegram.'],
  ['LOG_NOT_WRITTEN', 'logs/bot_alerts.jsonl could not be written.', 'Không ghi được logs/bot_alerts.jsonl.'],
  // A reason that a later server may add, and one that every object has.
  ['BAD_WEATHER', 'Unknown reason', 'Không rõ lý do'],
  ['toString', 'Unknown reason', 'Không rõ lý do'],
])('telegram1: FAILED because of %s is explained when the row is open', async (...row) => {
  const [delivery_error, english, vietnamese] = row
  await open(FINISHED, [alertWith({ delivery_status: 'FAILED', delivery_error })])
  await clickRow(0)
  expect(find('.delivery').textContent).toContain(`Telegram: Failed · ${english}`)
  await choose('VI')
  expect(find('.delivery').textContent).toContain(`Telegram: Gửi lỗi · ${vietnamese}`)
})

test('telegram2: the explanation follows the message, without a click', async () => {
  await open(RUNNING, [{ ...RAISED, delivery_status: 'PENDING' }])
  await clickRow(0)
  await sendAlert({ ...RAISED, delivery_status: 'FAILED', delivery_error: 'UNCLEAR' })
  expect(find('.delivery').textContent).toContain('Not confirmed by Telegram.')
  expect(openRows()).toEqual([0])
})

test('english1: a report stays English on the Vietnamese page', async () => {
  await open(FINISHED, [FIRST])
  await clickRow(0)
  await reports[0]!.answer()

  await choose('VI')
  expect(panel()).toContain('Internal simulated research note, not trading advice.')
  expect(panel()).not.toContain('tiếng Anh') // everybody can see that
  // A screen reader has to pronounce the sentences of the report in English.
  for (const part of ['.claims', '.label']) {
    expect(find(part).closest('[lang]')!.getAttribute('lang')).toBe('en')
  }
})

test('label1: that this is no advice stands below the title, whatever else is shown', async () => {
  const label = 'Internal simulated research note, not trading advice.'
  const second = () => find('.report h2').nextElementSibling!.textContent
  await open(FINISHED, SAMPLE_DAY)
  expect(second()).toBe(label)
  await clickRow(0) // the report is being loaded
  expect(second()).toBe(label)
  await reports[0]!.answer()
  expect(second()).toBe(label)
  expect(panel().split(label)).toHaveLength(2) // only once
})

test('state1: a report that is not there yet says why, and then appears by itself', async () => {
  await open(RUNNING, [HOLDING])
  await clickRow(0)
  expect(panel()).toContain('Waiting for exit')
  await sendAlert(SOLD)
  expect(panel()).toContain('Queued')
  await sendAlert(WRITING)
  expect(panel()).toContain('Writing')
  expect(reports).toHaveLength(0) // there is nothing to load yet

  await sendAlert(FIRST)
  await reports[0]!.answer()
  expect(panel()).toContain('A desk noted steady early bids.')
  expect(openRows()).toEqual([0])
})

test.each([
  ['WAITING_TRADE', 'Waiting for exit', 'Chờ đóng vị thế'],
  ['WAITING_REPORT', 'Queued', 'Chờ đến lượt'],
  ['GENERATING', 'Writing', 'Đang viết'],
  ['FAILED', 'Failed · See the server log', 'Bị lỗi · Xem log của server'],
  ['NO_REPORT', 'No report · Replay stopped before', 'Không có báo cáo · Lượt mô phỏng dừng trước khi'],
])('state2: %s is named, and explained only if something went wrong', async (report_status, english, vietnamese) => {
  await open(FINISHED, [alertWith({ report_status, verification_status: null })])
  await clickRow(0)
  expect(panel()).toContain(english)
  await choose('VI')
  expect(panel()).toContain(vietnamese)
  expect(reports).toHaveLength(0)
})

test('race0: the report of A leaves at once when B is opened', async () => {
  await open(FINISHED, SAMPLE_DAY)
  await clickRow(0)
  await reports[0]!.answer({ claims: [{ text: 'This is about A.', citations: ['A'] }] })
  expect(panel()).toContain('This is about A.')

  await clickRow(1) // and the server has not answered for B yet
  expect(panel()).not.toContain('This is about A.')
  expect(panel()).toContain('Loading the report')
})

test('race1: a late answer for A is not shown below B', async () => {
  await open(FINISHED, SAMPLE_DAY)
  await clickRow(0) // A
  await clickRow(1) // B
  const [a, b] = reports
  expect(a!.signal.aborted).toBe(true)

  await b!.answer({ claims: [{ text: 'This is about B.', citations: [b!.id] }] })
  await a!.answer({ claims: [{ text: 'This is about A.', citations: [a!.id] }] })
  expect(panel()).toContain('This is about B.')
  expect(panel()).not.toContain('This is about A.')
})

test('race2: A answers first although B is open already', async () => {
  await open(FINISHED, SAMPLE_DAY)
  await clickRow(0)
  await clickRow(1)
  await reports[0]!.answer({ claims: [{ text: 'This is about A.', citations: ['A'] }] })
  expect(panel()).not.toContain('This is about A.')
  expect(panel()).toContain('Loading the report')
})

test('race3: a late failure of A does not hide the report of B', async () => {
  await open(FINISHED, SAMPLE_DAY)
  await clickRow(0)
  await clickRow(1)
  await reports[1]!.answer()
  await reports[0]!.fail()
  expect(panel()).toContain('A desk noted steady early bids.')
})

test('again1: a new replay empties the table and closes the report', async () => {
  await open(FINISHED, SAMPLE_DAY)
  await clickRow(6) // the first alert, which is raised again below
  await reports[0]!.answer()

  await sendReset()
  expect(document.querySelector('table')).toBeNull()
  expect(panel()).not.toContain('A desk noted steady early bids.')

  // The same day raises the same alert ids. The old report must not come back with them.
  await sendAlert(FIRST)
  expect(openRows()).toEqual([])
  await clickRow(0)
  expect(panel()).not.toContain('A desk noted steady early bids.')
  expect(reports).toHaveLength(2)
})

test('again2: a report of the old replay that arrives late is not shown', async () => {
  await open(FINISHED, SAMPLE_DAY)
  await clickRow(6) // the first alert, which is raised again below
  await sendReset()
  await sendAlert(FIRST)
  await clickRow(0)
  await reports[0]!.answer({ claims: [{ text: 'This is old.', citations: ['A'] }] })
  expect(panel()).not.toContain('This is old.')
  expect(panel()).toContain('Loading the report')
})

test('back1: after a lost connection the open report is loaded again', async () => {
  vi.useFakeTimers()
  try {
    await open(FINISHED, SAMPLE_DAY)
    await clickRow(0)
    await reports[0]!.answer()

    await act(() => sockets.at(-1)!.dispatchEvent(new Event('close')))
    expect(panel()).toContain('A desk noted steady early bids.') // still there, as the numbers are
    await act(() => vi.advanceTimersByTime(500))
    await act(() => sockets.at(-1)!.dispatchEvent(new Event('open')))

    // Another replay may have run in the meantime, with another report for the same alert.
    expect(reports).toHaveLength(2)
    await reports[1]!.answer({ claims: [{ text: 'This is new.', citations: [FIRST.alert_id] }] })
    expect(panel()).toContain('This is new.')
    expect(panel()).not.toContain('A desk noted steady early bids.')
  } finally {
    vi.useRealTimers()
  }
})

test('back2: a connection that is lost while a report loads is not its failure', async () => {
  vi.useFakeTimers()
  try {
    await open(FINISHED, SAMPLE_DAY)
    await clickRow(0)
    await act(() => sockets.at(-1)!.dispatchEvent(new Event('close')))
    await reports[0]!.unreachable()
    expect(panel()).toContain('Loading the report')

    await act(() => vi.advanceTimersByTime(500))
    await act(() => sockets.at(-1)!.dispatchEvent(new Event('open')))
    await reports[1]!.answer()
    expect(panel()).toContain('A desk noted steady early bids.')
  } finally {
    vi.useRealTimers()
  }
})

test.each(['fail', 'unreachable'] as const)(
  'failed1: a report that cannot be loaded can be asked for again (%s)',
  async (problem) => {
    await open(FINISHED, SAMPLE_DAY)
    await clickRow(0)
    await reports[0]![problem]()
    expect(panel()).toContain('The report could not be loaded.')
    expect(panel()).not.toMatch(/500|fetch/)

    await click('.report button')
    expect(panel()).toContain('Loading the report')
    await reports[1]!.answer()
    expect(panel()).toContain('A desk noted steady early bids.')
  },
)

test('html1: whatever the AI and the news contain is shown as plain text', async () => {
  const evil = '<img src=x onerror="window.hacked = true"><script>window.hacked = true</script>'
  await open(FINISHED, [FIRST])
  await clickRow(0)
  const time = '2026-12-23T09:10:00+08:00'
  await reports[0]!.answer(
    {
      label: `label ${evil}`,
      claims: [
        { text: `claim ${evil}`, citations: [`source ${evil}`] },
        { text: '[click](javascript:alert(1)) **bold**', citations: ['N02'] },
      ],
    },
    [{ id: 'N02', timestamp_tst: time, headline: `news ${evil}` }],
  )
  for (const place of ['label', 'claim', 'source', 'news']) {
    expect(panel()).toContain(`${place} ${evil}`)
  }
  expect(panel()).toContain('[click](javascript:alert(1)) **bold**')
  expect(find('.report').querySelector('img, script, a')).toBeNull()
  expect(find('.claims').querySelector('strong')).toBeNull()
  expect(window).not.toHaveProperty('hacked')
})
