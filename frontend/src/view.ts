// Which part of the session the chart shows. Only numbers here: chart.ts draws the part.
//
// Everything is counted in minutes after the session has begun, not in candles. So the same part
// stays in sight when the candles change from five minutes to one.

/** From the left edge of the chart to its right edge. */
export interface View {
  from: number
  to: number
}

/** What there is to see: how long the session is, and its newest candle. */
export interface Day {
  length: number
  newest: View
}

export const SHORTEST = 30 // minutes: six candles of five minutes, or thirty of one
const EDGE = 8 // pixels after the last candle, or a sale at the end would be half hidden
const AIR = 0.1 // of the width stays free after the newest candle, so that it has room to go on

export const whole = ({ length }: Day): View => ({ from: 0, to: length })

/** Never before the session or after it, and never with all candles out of sight. */
function inside(from: number, size: number, { length, newest }: Day): View {
  const start = Math.max(Math.min(from, length - size, newest.from), 0)
  return { from: start, to: start + size }
}

/** factor: 2 shows half as much, twice as large. The minute `around` keeps its place. */
export function zoomed(view: View, factor: number, around: number, day: Day): View {
  const size = view.to - view.from
  const next = Math.max(Math.min(size / factor, day.length), SHORTEST)
  return inside(around - ((around - view.from) * next) / size, next, day)
}

export const moved = (view: View, minutes: number, day: Day): View =>
  inside(view.from + minutes, view.to - view.from, day)

export const hasNewest = (view: View, { newest }: Day): boolean =>
  newest.from < view.to && newest.to > view.from

/** Back to the newest candle, without zooming. */
export function latest(view: View, day: Day): View {
  const size = view.to - view.from
  return inside(day.newest.to + size * AIR - size, size, day)
}

/** The view after a new candle has come. Only who was looking at the newest one is taken along. */
export function followed(view: View, before: Day, now: Day): View {
  // The same moment in candles of another length is nothing new.
  if (lengthOf(before.newest) !== lengthOf(now.newest)) return view
  if (view.from > now.newest.from) return moved(view, 0, now)
  return hasNewest(view, before) && now.newest.to > view.to ? latest(view, now) : view
}

/**
 * Brings a moment into sight, for example an alert. If it is there already, nothing moves.
 * end: when its trade was over. Both are shown if they fit.
 */
export function showing(view: View, moment: number, end: number | null, day: Day): View {
  return contains(view, moment) ? view : centered(view.to - view.from, moment, end, day)
}

/** For the buttons, which have no pointer to zoom around. chosen: the open alert. */
export function stepped(
  view: View,
  factor: number,
  chosen: { moment: number; end: number | null } | null,
  day: Day,
): View {
  const next = zoomed(view, factor, (view.from + view.to) / 2, day)
  if (chosen && contains(view, chosen.moment)) {
    return centered(next.to - next.from, chosen.moment, chosen.end, day)
  }
  return hasNewest(view, day) ? latest(next, day) : next
}

function centered(size: number, moment: number, end: number | null, day: Day): View {
  const middle = end !== null && end - moment <= size ? (moment + end) / 2 : moment
  return inside(middle - size / 2, size, day)
}

const contains = (view: View, moment: number) => view.from <= moment && moment <= view.to
const lengthOf = ({ from, to }: View) => to - from

/** The view for the library, which counts in candles: 0 is the first one of the session. */
export function rangeOf(view: View, candleMinutes: number, width: number): View | null {
  if (width <= EDGE) return null // not on the screen yet
  const candles = lengthOf(view) / candleMinutes
  const from = view.from / candleMinutes
  return { from, to: from + candles - 1 + (EDGE * candles) / (width - EDGE) }
}

/** The minute that is drawn so many pixels from the left edge. */
export function minuteAt(x: number, view: View, width: number): number {
  const share = Math.max(Math.min(x / (width - EDGE), 1), 0)
  return view.from + share * lengthOf(view)
}

/** How many minutes so many pixels are. */
export const minutesOf = (pixels: number, view: View, width: number): number =>
  (pixels / (width - EDGE)) * lengthOf(view)
