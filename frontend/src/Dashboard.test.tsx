import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Dashboard } from './Dashboard.tsx'
import type { View } from './feed.ts'
import type { Replay } from './messages.ts'
import { alertNamed, alertWith } from './testData.ts'
import type { Language } from './texts.ts'

afterEach(() => {
  vi.unstubAllEnvs()
})

const IDLE: Replay = {
  status: 'IDLE',
  speed: null,
  session_time_tst: null,
  clean_ticks: 0,
  dirty_ticks: 0,
  flagged_ticks: 0,
  suppressed_alerts: 0,
  error: null,
}
const RUNNING: Replay = {
  ...IDLE,
  status: 'RUNNING',
  speed: 600,
  session_time_tst: '2026-12-23T10:14:58+08:00',
  clean_ticks: 651,
  dirty_ticks: 3,
}
// The result of the real server for data/ticks.csv.
const FINISHED: Replay = {
  ...RUNNING,
  status: 'FINISHED',
  session_time_tst: '2026-12-23T13:30:00+08:00',
  clean_ticks: 2308,
  dirty_ticks: 8,
  flagged_ticks: 2,
  suppressed_alerts: 1,
}

function open(view: Partial<View>, Page = Dashboard, language: Language = 'en') {
  const html = renderToStaticMarkup(
    <Page
      view={{ connection: 'LIVE', replay: IDLE, alerts: [], ...view }}
      language={language}
      onLanguage={() => {}}
    />,
  )
  return {
    /** What a reader sees, one space between the pieces. */
    text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    button: /<button type="submit"[^>]*>/.exec(html)![0],
    speeds: /<fieldset[^>]*>/.exec(html)![0],
    checked: /<input[^>]*checked=""[^>]*>/.exec(html)?.[0],
    html,
  }
}

const alerts = (count: number) =>
  Array.from({ length: count }, (_, i) => alertNamed(`ALERT-${i}`))

test('page1: before the server has answered', () => {
  const page = open({ connection: 'CONNECTING', replay: null })
  expect(page.text).toContain('Connecting')
  expect(page.text).toContain('TST (UTC+8) --:--:--')
  expect(page.text).toContain('ICT (UTC+7) --:--:--')
  // Zero would be a claim about the data. Nothing is known yet.
  expect(page.text).toContain('Clean ticks –')
  expect(page.button).toContain('disabled')
})

test('page2: before the first replay', () => {
  const page = open({ replay: IDLE })
  expect(page.text).toContain('Connected')
  expect(page.text).toContain('READY')
  expect(page.text).toContain('--:--:--')
  expect(page.text).toContain('Clean ticks 0')
  expect(page.text).toContain('Start replay')
  expect(page.button).not.toContain('disabled')
})

describe.each(['Asia/Ho_Chi_Minh', 'America/New_York'])('on a computer in %s', (zone) => {
  test('page3: both session times and the trading day', async () => {
    vi.stubEnv('TZ', zone)
    vi.resetModules() // the page may look at the timezone while it is loaded
    const { Dashboard } = await import('./Dashboard.tsx')
    const { text } = open({ replay: RUNNING }, Dashboard)
    expect(text).toContain('TST (UTC+8) 10:14:58')
    expect(text).toContain('ICT (UTC+7) 09:14:58')
    expect(text).toContain('Wed, 23 Dec 2026')
  })
})

test('page8: the clock is never behind an alert that is already in the table', () => {
  // The server sends the time only now and then, but every alert at once. At 300x half a second
  // is 0.5 * 300 = 150 seconds of the session.
  const replay = { ...RUNNING, session_time_tst: '2026-12-23T11:03:44+08:00' }
  const alert = (timestamp_tst: string) => alertWith({ timestamp_tst })
  const early = alert('2026-12-23T09:15:10+08:00')
  const newest = alert('2026-12-23T11:05:18+08:00')

  const { text } = open({ replay, alerts: [early, newest] })
  expect(text).toContain('TST (UTC+8) 11:05:18')
  expect(text).toContain('ICT (UTC+7) 10:05:18')
  // The same for a trade: what is sold at 11:55:08 cannot be shown at 11:03:44.
  const sold = alertWith({}, { exit_time_tst: '2026-12-23T11:55:08+08:00' })
  expect(open({ replay, alerts: [sold, newest] }).text).toContain('TST (UTC+8) 11:55:08')
  // An alert of the past does not turn the clock back.
  expect(open({ replay, alerts: [early] }).text).toContain('TST (UTC+8) 11:03:44')
})

test('page4: the four counts of the sample day', () => {
  const { text } = open({ replay: FINISHED, alerts: alerts(7) })
  expect(text).toContain('Clean ticks 2,308')
  expect(text).toContain('Dirty ticks 8')
  expect(text).toContain('Flagged ticks 2')
  expect(text).toContain('Suppressed alerts 1')
})

test('page5: every status has its name, and a reason only if something went wrong', () => {
  const text = (changes: Partial<Replay>) => open({ replay: { ...RUNNING, ...changes } }).text

  // "Speed" is what stands next to the status.
  expect(open({ replay: IDLE }).text).toContain('READY Speed')
  expect(text({})).toContain('RUNNING Speed')
  expect(text({ status: 'FINISHED' })).toContain('FINISHED Speed')
  expect(text({ status: 'INTERRUPTED' })).toContain('INTERRUPTED Server stopped during the replay. Start again. Speed')
  expect(text({ status: 'FAILED', error: 'ticks.csv was not found' })).toContain(
    'FAILED ticks.csv was not found Speed',
  )
})

test('page6: a failure without a reason says so', () => {
  const { text } = open({ replay: { ...RUNNING, status: 'FAILED', error: null } })
  expect(text).toContain('FAILED No reason given Speed')
})

test('page7: text of the server is shown as text, never run as HTML', () => {
  const { html } = open({ replay: { ...RUNNING, status: 'FAILED', error: '<img src=x>' } })
  expect(html).not.toContain('<img')
  expect(html).toContain('&lt;img src=x&gt;')
})

test('lock1: nothing can be pressed while a replay is running', () => {
  const page = open({ replay: RUNNING })
  expect(page.button).toContain('disabled')
  expect(page.speeds).toContain('disabled')
})

test.each(['IDLE', 'FINISHED', 'FAILED', 'INTERRUPTED'] as const)(
  'lock2: a replay can be started after %s',
  (status) => {
    const page = open({ replay: { ...FINISHED, status } })
    expect(page.button).not.toContain('disabled')
    expect(page.speeds).not.toContain('disabled')
  },
)

test('lock3: nothing can be pressed while the server is gone', () => {
  const page = open({ connection: 'RECONNECTING', replay: FINISHED })
  expect(page.button).toContain('disabled')
})

test('speed3: 60x is chosen at first, as on the server', () => {
  expect(open({ replay: IDLE }).checked).toContain('value="60"')
})

test('speed4: while running, the speed of the running replay is shown', () => {
  // It may have been started in another tab, with another speed than the one chosen here.
  expect(open({ replay: { ...RUNNING, speed: 300 } }).checked).toContain('value="300"')

  const custom = open({ replay: { ...RUNNING, speed: 1200 } })
  expect(custom.checked).toContain('value="custom"')
  expect(custom.html).toContain('value="1200"')
})

test('lost1: a lost server is explained and the numbers are marked as old', () => {
  const page = open({ connection: 'RECONNECTING', replay: RUNNING })
  expect(page.text).toContain('Reconnecting')
  expect(page.text).toContain('Connection lost. Time and figures may be out of date. Check the server.')
  expect(page.text).toContain('10:14:58') // the last known time stays
})

test('lost2: a server that never answered', () => {
  const page = open({ connection: 'RECONNECTING', replay: null })
  expect(page.text).toContain('Server unreachable. Check that it is running.')
})

test('lost3: no warning while everything is fine', () => {
  for (const connection of ['CONNECTING', 'LIVE'] as const) {
    expect(open({ connection }).text).not.toMatch(/lost|unreachable/)
  }
})

test('note1: the page always says that the data is simulated and that this is no advice', () => {
  const views: Partial<View>[] = [
    { connection: 'CONNECTING', replay: null },
    { replay: RUNNING },
    { connection: 'RECONNECTING', replay: FINISHED },
  ]
  for (const view of views) {
    const { text } = open(view)
    expect(text).toContain('Internal research · Simulated data · Not trading advice')
    // Also while no report is open: the assignment wants it, so it is never hidden.
    expect(text).toContain('Report Internal simulated research note, not trading advice.')
  }
})

test('room1: there is a place for the alerts and for the report', () => {
  expect(open({}).text).toMatch(/Alerts 0 .*Report/)
  expect(open({ replay: FINISHED, alerts: alerts(7) }).text).toMatch(/Alerts 7 .*Report/)
})

// --- The same page in Vietnamese ---

const openInVietnamese = (view: Partial<View>) => open(view, Dashboard, 'vi')

test('viet1: the end of the sample day', () => {
  const { text } = openInVietnamese({ replay: FINISHED, alerts: alerts(7) })
  expect(text).toContain('Đài Bắc TST (UTC+8) 13:30:00')
  expect(text).toContain('TP. Hồ Chí Minh ICT (UTC+7) 12:30:00')
  expect(text).toContain('Ngày giao dịch Thứ Tư, 23/12/2026')
  expect(text).toContain('Tick sạch 2,308') // not 2.308: numbers are written one way only
  expect(text).toContain('Tick lỗi 8')
  expect(text).toContain('Tick bất thường 2')
  expect(text).toContain('Cảnh báo bị chặn 1')
  expect(text).toContain('Cảnh báo 7')
  expect(text).toContain('Nghiên cứu nội bộ · Dữ liệu mô phỏng · Không phải khuyến nghị giao dịch')
})

test('viet2: every status has its name, and a reason only if something went wrong', () => {
  const text = (changes: Partial<Replay>) =>
    openInVietnamese({ replay: { ...RUNNING, ...changes } }).text

  expect(openInVietnamese({ replay: IDLE }).text).toContain('Sẵn sàng Tốc độ')
  expect(text({})).toContain('Đang chạy Tốc độ')
  expect(text({ status: 'FINISHED' })).toContain('Đã xong Tốc độ')
  expect(text({ status: 'INTERRUPTED' })).toContain('Bị gián đoạn Server tắt khi đang chạy mô phỏng. Hãy chạy lại. Tốc độ')
  expect(text({ status: 'FAILED', error: 'ticks.csv was not found' })).toContain(
    'Bị lỗi Không tìm thấy ticks.csv Tốc độ',
  )
  expect(text({ status: 'FAILED', error: null })).toContain('Bị lỗi Không rõ lý do Tốc độ')
})

test('viet3: a server that never answered', () => {
  const { text } = openInVietnamese({ connection: 'RECONNECTING', replay: null })
  expect(text).toContain('Không kết nối được server. Kiểm tra server đã chạy chưa.')
  expect(text).toContain('Đang kết nối lại…')
})
