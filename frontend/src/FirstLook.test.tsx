// @vitest-environment happy-dom
import { act } from 'react'
import { type Root, createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App.tsx'
import { Feed } from './feed.ts'
import { formatDuration, replaySeconds } from './format.ts'
import { MARKET, NO_MARKET, NO_SUMMARY, SAMPLE_DAY, SUMMARY } from './testData.ts'
import { TEXTS } from './texts.ts'

// What somebody sees who opens the page for the first time: what it does, what to press and how
// long it takes. It stands where the chart will be, and only until a replay has begun.

vi.mock('./chart.ts', () => ({ createPriceChart: () => ({ show: () => {}, remove: () => {} }) }))

let socket: EventTarget
let root: Root

const IDLE = {
  status: 'IDLE',
  speed: null,
  session_time_tst: null,
  clean_ticks: 0,
  dirty_ticks: 0,
  flagged_ticks: 0,
  suppressed_alerts: 0,
  error: null,
}
const RUNNING = { ...IDLE, status: 'RUNNING', speed: 60 }
const FINISHED = { ...RUNNING, status: 'FINISHED', session_time_tst: '2026-12-23T13:30:00+08:00' }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'WebSocket',
    class extends EventTarget {
      constructor() {
        super()
        socket = this
      }
      close() {}
    },
  )
  localStorage.clear()
  vi.spyOn(console, 'error')
})
afterEach(async () => {
  await act(() => root.unmount())
  expect(console.error).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** The page before the server has answered. The function that comes back lets it answer. */
async function openPage(replay: object = IDLE, market: object = NO_MARKET, alerts: object[] = [], summary: object = NO_SUMMARY) {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/replay/start') return new Response('{}', { status: 202 })
    const answer = url.startsWith('/market') ? { seq: 10, ...market } : { seq: 10, replay, alerts, summary }
    return new Response(JSON.stringify(answer))
  })
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root')!)
  await act(() => root.render(<App feed={new Feed({ market: true, summary: true })} />))
  return () => act(async () => socket.dispatchEvent(new Event('open')))
}
const open = async (...answers: Parameters<typeof openPage>) => (await openPage(...answers))()
let seq = 10
const send = (type: string, data: object) =>
  act(() => {
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ seq: ++seq, type, data }) }))
  })

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const lines = () => [...find('.chart').querySelectorAll('h2, p')].map((line) => line.textContent)
const page = () => document.body.textContent!
const click = (selector: string) => act(async () => find(selector).click())

const GUIDE = [
  'Press Start replay to run one simulated trading day.',
  'The system finds large and split orders, simulates a trade for each buy alert, and writes a report with verified numbers.',
  '60x: 4.5 min · 300x: 54 s · 600x: 27 s',
]

test('first1: before the first replay the place of the chart says what to press, what it does and how long it takes', async () => {
  await open()
  expect(lines()).toEqual(GUIDE)
  expect(page()).not.toContain('No prices yet')
  await click('button[lang="vi"]')
  expect(lines()).toEqual([
    'Bấm “Chạy replay” để chạy thử một ngày giao dịch mô phỏng.',
    'Hệ thống tìm lệnh lớn và lệnh chia nhỏ, mô phỏng giao dịch cho từng alert mua, rồi viết báo cáo đã đối chiếu số liệu.',
    '60x: 4.5 phút · 300x: 54 giây · 600x: 27 giây',
  ])
})

test('first2: it names the button as the button names itself', async () => {
  await open()
  for (const language of ['en', 'vi'] as const) {
    await click(`button[lang="${language}"]`)
    expect(find('button[type="submit"]').textContent).toBe(TEXTS[language].start)
    expect(lines()[0]).toContain(TEXTS[language].start)
  }
})

test('first3: the times come from the length of the session and the speed', () => {
  // From 09:00 to 13:30 are 4.5 hours: 4.5 * 60 * 60 = 16,200 seconds.
  expect(replaySeconds(1)).toBe(16_200)
  expect(replaySeconds(60)).toBe(270) // 16,200 / 60
  expect(replaySeconds(300)).toBe(54) // 16,200 / 300
  expect(replaySeconds(600)).toBe(27) // 16,200 / 600
})

test.each([
  [270, '4.5 min', '4.5 phút'], // 270 / 60 = 4.5
  [54, '54 s', '54 giây'],
  [27, '27 s', '27 giây'],
  [60, '1 min', '1 phút'],
  [16_200, '270 min', '270 phút'], // 16,200 / 60 = 270
  [100, '1.7 min', '1.7 phút'], // 100 / 60 = 1.666…
  [16.2, '16 s', '16 giây'], // at 1000x: 16,200 / 1,000
  [59.8, '1 min', '1 phút'], // never "60 s"
])('first4: %d seconds are written %s', (seconds, english, vietnamese) => {
  expect(formatDuration(seconds, TEXTS.en)).toBe(english)
  expect(formatDuration(seconds, TEXTS.vi)).toBe(vietnamese)
})

test('first5: it is gone as soon as the replay starts, before the first price', async () => {
  await open()
  await click('button[type="submit"]')
  await send('reset', RUNNING)
  expect(lines()).toEqual(['No prices yet'])
  await send('market', { ...MARKET, news: [] })
  expect(page()).not.toContain(GUIDE[0])
  expect(document.querySelector('.plot')).not.toBeNull()
})

test('first6: a page that is loaded again with a result never shows it, not even while it loads', async () => {
  const answer = await openPage(FINISHED, MARKET, SAMPLE_DAY, SUMMARY)
  expect(page()).not.toContain(GUIDE[0])
  await answer()
  expect(page()).not.toContain(GUIDE[0])
  expect(document.querySelector('.plot')).not.toBeNull()
})

test.each([
  ['a server that was started again keeps the alerts, but no prices', FINISHED, SAMPLE_DAY],
  ['a replay that has failed before the first price', { ...RUNNING, status: 'FAILED', error: 'ticks.csv was not found' }, []],
  ['a replay that was interrupted', { ...RUNNING, status: 'INTERRUPTED' }, []],
])('first7: it is only for who has never started one: %s', async (_, replay, alerts) => {
  await open(replay, NO_MARKET, alerts)
  expect(lines()).toEqual(['No prices yet'])
})

test('first8: no other part repeats it, they keep their own few words', async () => {
  await open()
  expect(page().split(GUIDE[0]!)).toHaveLength(2) // once
  expect(find('.table').textContent).toContain('No alerts yet')
  expect(find('#summary').textContent).toContain('No closed trades yet')
  expect(find('#news').textContent).toContain('No news yet')
  expect(find('#report').textContent).toContain('Select an alert')
  for (const part of ['.table', '.side']) expect(find(part).textContent).not.toMatch(/Start replay|simulated trading day/)
})

test('first9: 60x stays the speed that is chosen at first, also in this order', async () => {
  await open()
  expect(find<HTMLInputElement>('input[name="speed"]:checked').value).toBe('60')
  expect(lines()[2]).toMatch(/^60x/)
})
