import { expect, test } from 'vitest'
import {
  type Day,
  type View,
  followed,
  hasNewest,
  latest,
  minuteAt,
  moved,
  rangeOf,
  showing,
  stepped,
  whole,
  zoomed,
} from './view.ts'

// Which part of the session the chart shows. All in minutes after 09:00, so the session goes from
// 0 to 270, and 09:15:10 is 15 + 10 / 60 = 15.1667.

const view = (from: number, to: number): View => ({ from, to })
/** A day whose newest candle begins at this minute. */
const day = (newest: number, length = 5): Day => ({ length: 270, newest: view(newest, newest + length) })
const OVER = day(265) // the replay has finished

test('zoom1: the minute under the pointer stays where it is', () => {
  // 90 is a third of the way through 0 to 270. Twice as large: 135 minutes, and 90 still a third of
  // the way through them: 90 - 135 / 3 = 45, 45 + 135 = 180.
  expect(zoomed(view(0, 270), 2, 90, OVER)).toEqual(view(45, 180))
  // And back: 135 * 2 = 270.
  expect(zoomed(view(45, 180), 1 / 2, 90, OVER)).toEqual(view(0, 270))
})

test('zoom2: never less than 30 minutes and never more than the session', () => {
  // 90 is a third of the way: 90 - 30 / 3 = 80
  expect(zoomed(view(0, 270), 1000, 90, OVER)).toEqual(view(80, 110))
  expect(zoomed(view(80, 110), 2, 90, OVER)).toEqual(view(80, 110))
  expect(zoomed(view(80, 110), 1 / 1000, 90, OVER)).toEqual(view(0, 270))
})

test('zoom3: at the edges of the session it is the edge that stays', () => {
  // 50 is 5/6 of the way through 0 to 60. 120 minutes around it would begin at 50 - 100 = -50.
  expect(zoomed(view(0, 60), 1 / 2, 50, OVER)).toEqual(view(0, 120))
  // 220 is a sixth of the way through 210 to 270. 120 minutes: 220 - 20 = 200, up to 320.
  expect(zoomed(view(210, 270), 1 / 2, 220, OVER)).toEqual(view(150, 270))
})

test('move1: not before 09:00 and not after 13:30', () => {
  expect(moved(view(60, 120), 25, OVER)).toEqual(view(85, 145))
  expect(moved(view(60, 120), -90, OVER)).toEqual(view(0, 60))
  expect(moved(view(60, 120), 500, OVER)).toEqual(view(210, 270))
  expect(moved(view(0, 270), 40, OVER)).toEqual(view(0, 270)) // there is nothing to move
})

test('move2: not to where nothing has happened yet', () => {
  // It is 09:20. The newest candle can go to the left edge, but not out of sight.
  expect(moved(view(0, 60), 100, day(20))).toEqual(view(20, 80))
  // Neither does zooming into the empty part: 200 is 20/27 of the way, 200 - 30 * 20/27 = 177.8.
  expect(zoomed(view(0, 270), 9, 200, day(20))).toEqual(view(20, 50))
})

test('move3: any number of moves and zooms stays inside of the session', () => {
  let part = whole(OVER)
  for (let i = 0; i < 3000; i++) {
    const [a, b] = [Math.sin(i * 12.9898), Math.cos(i * 78.233)] // the same ones in every run
    const now = day(Math.floor(i / 60) * 5)
    part = i % 2 ? moved(part, a * 200, now) : zoomed(part, 2 ** (2 * a), part.from + ((b + 1) / 2) * (part.to - part.from), now)
    expect(part.from).toBeGreaterThanOrEqual(0)
    expect(part.to).toBeLessThanOrEqual(270 + 1e-9)
    expect(part.to - part.from).toBeGreaterThanOrEqual(30 - 1e-9)
    expect(part.from).toBeLessThanOrEqual(now.newest.from) // so at least one candle is in sight
  }
})

test('follow1: who sees the newest candle goes on seeing it', () => {
  // The candle from 60 to 65 would lie outside of 0 to 60. A tenth of the 60 minutes stays free
  // to its right: 65 + 6 = 71.
  expect(followed(view(0, 60), day(55), day(60))).toEqual(view(11, 71))
  // It does not move for every candle, only when there is no room left.
  expect(followed(view(11, 71), day(60), day(65))).toEqual(view(11, 71))
  // At the end of the day there is no room to leave free: 265 + 5 = 270.
  expect(followed(view(204, 264), day(255), OVER)).toEqual(view(210, 270))
})

test('follow2: who has gone back in time is left alone', () => {
  const part = view(0, 60)
  expect(hasNewest(part, day(100))).toBe(false)
  expect(followed(part, day(100), day(105))).toBe(part)
})

test('follow3: the whole session has room for every candle', () => {
  const part = whole(OVER)
  for (let i = 0; i < 53; i++) expect(followed(part, day(i * 5), day(i * 5 + 5))).toBe(part)
})

test('follow4: a day that begins again does not leave the chart empty', () => {
  // The connection was lost, and by now another replay is at 09:05.
  expect(followed(view(200, 260), day(255), day(5))).toEqual(view(5, 65))
})

test('latest1: back to the newest candle, at the same size', () => {
  // 100 + 5 + 6 of air = 111, and 111 - 60 = 51
  expect(latest(view(0, 60), day(100))).toEqual(view(51, 111))
  expect(hasNewest(latest(view(0, 60), day(100)), day(100))).toBe(true)
})

test('show1: a moment outside of the view comes to its middle', () => {
  expect(showing(view(0, 60), 150, null, OVER)).toEqual(view(120, 180))
  // An alert at 150 that was sold at 165: the middle of the trade is 157.5.
  expect(showing(view(0, 60), 150, 165, OVER)).toEqual(view(127.5, 187.5))
  // The trade does not fit into 30 minutes, so only the alert counts.
  expect(showing(view(0, 30), 100, 140, OVER)).toEqual(view(85, 115))
  // 09:15:10 cannot be in the middle: 15.17 - 30 is before the session.
  expect(showing(view(120, 180), 15 + 10 / 60, null, OVER)).toEqual(view(0, 60))
})

test('show2: a moment that is in sight moves nothing', () => {
  const part = view(120, 180)
  for (const moment of [120, 150, 180]) expect(showing(part, moment, 400, OVER)).toBe(part)
})

test('pixel1: the same moment has the same place for candles of 1 and of 5 minutes', () => {
  // 808 pixels, of which 8 stay free at the right edge. 40 minutes on 800 pixels: 20 for each.
  const part = view(10, 50)
  // Five minutes are 100 pixels. The first candle is number 10 / 5 = 2, the last one 50 / 5 - 1 = 9,
  // and 8 / 100 of a candle for the edge.
  expect(rangeOf(part, 5, 808)).toEqual({ from: 2, to: 9.08 })
  // One minute is 20 pixels: 10, 49, and 8 / 20.
  expect(rangeOf(part, 1, 808)).toEqual({ from: 10, to: 49.4 })
  expect(rangeOf(part, 5, 8)).toBeNull() // not on the screen yet

  expect(minuteAt(0, part, 808)).toBe(10)
  expect(minuteAt(400, part, 808)).toBe(30)
  expect(minuteAt(800, part, 808)).toBe(50)
  expect(minuteAt(9999, part, 808)).toBe(50) // over the prices
})

test('follow5: candles of another length change nothing', () => {
  // At 10:11 the candle of one minute ends at 71, that of five minutes at 75, after the edge.
  const part = view(11, 72)
  expect(followed(part, day(70, 1), day(70, 5))).toBe(part)
  expect(followed(part, day(70, 5), day(71, 1))).toBe(part)
})

test('step1: the buttons zoom around the open alert, which comes to the middle', () => {
  // 09:15 with its sale at 09:31. 270 / 2 = 135 minutes around 23 would begin at -44.5.
  const chosen = { moment: 15, end: 31 }
  expect(stepped(view(0, 270), 2, chosen, OVER)).toEqual(view(0, 135))
  // 80 / 2 = 40 minutes around the middle of the trade, 23: 23 - 20 = 3
  expect(stepped(view(0, 80), 2, chosen, OVER)).toEqual(view(3, 43))
  // An alert out of sight is not brought back by a zoom: 160 is the middle of 140 to 180.
  expect(stepped(view(120, 200), 2, chosen, OVER)).toEqual(view(140, 180))
})

test('step2: without an alert they keep the newest candle in sight', () => {
  // It is 10:00. 135 minutes with a tenth of air after 65 would begin at 65 + 13.5 - 135 < 0.
  expect(stepped(view(0, 270), 2, null, day(60))).toEqual(view(0, 135))
  // 80 / 2 = 40 minutes: 65 + 4 = 69 and 69 - 40 = 29
  expect(stepped(view(0, 80), 2, null, day(60))).toEqual(view(29, 69))
  // And if it is not in sight, the middle stays: 40 - 20 = 20
  expect(stepped(view(0, 80), 2, null, OVER)).toEqual(view(20, 60))
})
