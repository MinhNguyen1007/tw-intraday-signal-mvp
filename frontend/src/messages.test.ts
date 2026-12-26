import { expect, test } from 'vitest'
import { readList, readMessage, readReport } from './messages.ts'
import { FIRST, HOLDING, RAISED, answerFor } from './testData.ts'

// Copied from what the real server sends for data/ticks.csv.
const REPLAY = {
  status: 'RUNNING',
  speed: 600,
  session_time_tst: '2026-12-23T09:15:12+08:00',
  clean_ticks: 131,
  dirty_ticks: 2,
  flagged_ticks: 0,
  suppressed_alerts: 0,
  error: null,
}
const ALERT = RAISED

const read = (message: unknown) => readMessage(JSON.stringify(message))

test.each([
  { seq: 1, type: 'reset', data: REPLAY },
  { seq: 139, type: 'replay', data: REPLAY },
  { seq: 134, type: 'alert', data: ALERT },
])('read1: a $type message is read as it is', (message) => {
  expect(read(message)).toEqual(message)
})

test('read2: a replay that has not started has neither speed nor time', () => {
  const idle = { ...REPLAY, status: 'IDLE', speed: null, session_time_tst: null }
  expect(read({ seq: 5, type: 'replay', data: idle })?.data).toEqual(idle)
})

test('read3: a failed replay says why', () => {
  const failed = { ...REPLAY, status: 'FAILED', error: 'ticks.csv was not found' }
  expect(read({ seq: 5, type: 'replay', data: failed })?.data).toEqual(failed)
})

test('read4: a field that is new to this page does not matter', () => {
  const message = { seq: 5, type: 'replay', data: { ...REPLAY, weather: 'rain' } }
  expect(read(message)).toEqual(message)
})

test.each([
  ['no JSON', 'hello'],
  ['cut off', '{"seq": 5, "type": "rep'],
  ['empty', ''],
  ['null', 'null'],
  ['a number', '5'],
  ['a list', '[]'],
  ['something that is no text', new ArrayBuffer(2)],
])('read5: %s is not a message', (_, text) => {
  expect(readMessage(text)).toBeNull()
})

test.each([
  ['no seq', { type: 'replay', data: REPLAY }],
  ['a seq in quotes', { seq: '5', type: 'replay', data: REPLAY }],
  ['half a seq', { seq: 5.5, type: 'replay', data: REPLAY }],
  ['no type', { seq: 5, data: REPLAY }],
  ['an unknown type', { seq: 5, type: 'weather', data: REPLAY }],
  ['a type that every object has', { seq: 5, type: 'toString', data: REPLAY }],
  ['no data', { seq: 5, type: 'replay' }],
  ['data that is null', { seq: 5, type: 'reset', data: null }],
  ['an alert without an id', { seq: 5, type: 'alert', data: { symbol: '2330' } }],
  ['an alert with an empty id', { seq: 5, type: 'alert', data: { alert_id: '' } }],
  ['an alert with a number as id', { seq: 5, type: 'alert', data: { alert_id: 7 } }],
])('read6: %s is refused', (_, message) => {
  expect(read(message)).toBeNull()
})

test.each([
  ['status', 'PAUSED'],
  ['status', null],
  ['speed', '600'],
  ['session_time_tst', 'soon'],
  ['session_time_tst', 1766452510],
  // Without an offset the browser would take its own timezone and show a wrong time.
  ['session_time_tst', '2026-12-23T09:15:10'],
  ['session_time_tst', '2026-12-23T29:15:10+08:00'],
  ['clean_ticks', '131'],
  ['clean_ticks', -1],
  ['clean_ticks', 1.5],
  ['dirty_ticks', null],
  ['flagged_ticks', undefined], // JSON leaves the field out
  ['suppressed_alerts', {}],
  ['error', { code: 5 }],
])('read7: a replay with %s = %j is refused', (field, value) => {
  expect(read({ seq: 5, type: 'replay', data: { ...REPLAY, [field]: value } })).toBeNull()
})

test('list1: the answer of GET /alerts is read as it is', () => {
  const list = { seq: 139, replay: REPLAY, alerts: [ALERT] }
  expect(readList(list)).toEqual(list)
})

test('list2: a broken row is left out, the others stay', () => {
  const list = { seq: 139, replay: REPLAY, alerts: [null, ALERT, { symbol: '2317' }] }
  expect(readList(list)?.alerts).toEqual([ALERT])
})

test.each([
  ['nothing', null],
  ['a text', 'Internal Server Error'],
  ['no seq', { replay: REPLAY, alerts: [] }],
  ['no replay', { seq: 1, alerts: [] }],
  ['a broken replay', { seq: 1, replay: { status: 'RUNNING' }, alerts: [] }],
  ['no alerts', { seq: 1, replay: REPLAY }],
])('list3: %s is not a list', (_, list) => {
  expect(readList(list)).toBeNull()
})

// --- One row of the table ---

test('row1: an alert is read as it is in every step of its life', () => {
  for (const alert of [RAISED, HOLDING, FIRST]) {
    expect(read({ seq: 5, type: 'alert', data: alert })?.data).toEqual(alert)
  }
})

test.each([
  ['symbol', 2330],
  ['side', 'BUY'],
  ['rule_type', null],
  ['timestamp_tst', '2026-12-23T09:15:10'], // no offset, see read7
  ['signal', null],
  ['signal', { volume_shares: '1500' }],
  ['simulation', undefined],
  ['simulation', { ...FIRST.simulation, status: 'SLEEPING' }],
  ['simulation', { ...FIRST.simulation, entry_price: '1060' }],
  ['simulation', { ...FIRST.simulation, exit_price: undefined }],
  ['simulation', { ...FIRST.simulation, exit_time_tst: '2026-12-23T09:30:22' }],
  ['simulation', { ...FIRST.simulation, gross_return_pct: '-0.9434' }],
  ['simulation', { ...FIRST.simulation, net_return_pct: {} }],
  ['report_status', 'SLEEPING'],
  ['verification_status', 'TRUE'],
  ['verification_status', null], // DONE, but nobody says how the check went
  ['delivery_status', 'SLEEPING'],
  ['delivery_status', undefined], // a server from before the bot
  ['delivery_status', 'FAILED'], // without a reason
  ['delivery_error', 'WRONG_TOKEN'], // a reason, but nothing has failed
  ['delivery_error', 401],
])('row2: an alert with %s = %j is refused', (field, value) => {
  expect(read({ seq: 5, type: 'alert', data: { ...FIRST, [field]: value } })).toBeNull()
})

test('row3: a report that is not finished cannot be verified', () => {
  const alert = { ...FIRST, report_status: 'GENERATING', verification_status: 'VERIFIED' }
  expect(read({ seq: 5, type: 'alert', data: alert })).toBeNull()
})

test('row4: a message that failed has a reason, also one that is new to this page', () => {
  for (const delivery_error of ['WRONG_TOKEN', 'BAD_WEATHER']) {
    const alert = { ...FIRST, delivery_status: 'FAILED', delivery_error }
    expect(read({ seq: 5, type: 'alert', data: alert })?.data).toEqual(alert)
  }
})

// --- The answer of GET /alerts/{alert_id}/report ---

test('report1: a report is read as it is, together with the news it cites', () => {
  const answer = answerFor('A')
  expect(readReport(answer, 'A')).toMatchObject({
    verification_status: 'VERIFIED',
    fallback_reason: null,
    label: 'Internal simulated research note, not trading advice.',
    claims: answer.report.claims,
    news: answer.news,
  })
})

test('report2: broken news is left out, the report stays readable', () => {
  const good = answerFor('A').news[0]!
  const news = [null, { ...good, headline: 7 }, { ...good, timestamp_tst: 'soon' }, good]
  expect(readReport(answerFor('A', {}, news), 'A')?.news).toEqual([good])
  expect(readReport({ ...answerFor('A'), news: undefined }, 'A')?.news).toEqual([])
})

test.each([
  ['nothing', null],
  ['a report that is not finished', { alert_id: 'A', status: 'GENERATING', report: null, news: [] }],
  ['the report of another alert', answerFor('B')],
  ['an unknown verdict', answerFor('A', { verification_status: 'TRUE' })],
  ['a verdict that every object has', answerFor('A', { verification_status: 'toString' })],
  ['a reason that is no text', answerFor('A', { fallback_reason: 7 })],
  ['no label', answerFor('A', { label: undefined })],
  ['no claims', answerFor('A', { claims: null })],
  ['a claim without a text', answerFor('A', { claims: [{ citations: ['A'] }] })],
  ['a claim without a source', answerFor('A', { claims: [{ text: 'It rose.', citations: [] }] })],
  ['a source that is no text', answerFor('A', { claims: [{ text: 'It rose.', citations: [7] }] })],
])('report3: %s is refused', (_, answer) => {
  expect(readReport(answer, 'A')).toBeNull()
})
