import { expect, test } from 'vitest'
import { readList, readMessage } from './messages.ts'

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
const ALERT = {
  alert_id: '2330-20261223T091510-LARGE-BUY-133',
  symbol: '2330',
  report_status: 'WAITING_TRADE',
  verification_status: null,
}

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
