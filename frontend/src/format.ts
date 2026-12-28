// How things are written on the page. Nothing here calculates a result: every number comes
// from the server. Only the date depends on the language.

import type { Language, Texts } from './texts.ts'

const TIME_ZONES = {
  TST: 'Asia/Taipei', // UTC+8
  ICT: 'Asia/Ho_Chi_Minh', // UTC+7
}

export type Zone = keyof typeof TIME_ZONES

/** From when to when the shares are traded, see SESSION_OPEN and SESSION_CLOSE in app/engine.py. */
export const SESSION: Record<Zone, readonly [open: string, close: string]> = {
  TST: ['09:00', '13:30'],
  ICT: ['08:00', '12:30'],
}

function clockOf(zone: Zone) {
  // Always with an explicit timezone. Without one, the browser would use the timezone of the
  // computer it runs on.
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONES[zone],
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
}

const CLOCKS = { TST: clockOf('TST'), ICT: clockOf('ICT') }

const TRADING_DAY = {
  en: new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONES.TST,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }),
  vi: new Intl.DateTimeFormat('vi-VN', {
    timeZone: TIME_ZONES.TST,
    weekday: 'long',
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
  }),
}

const COUNT = new Intl.NumberFormat('en-US')
// Prices and returns are never rounded here: the page shows what the server sends.
const PRICE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 })
const PERCENT = new Intl.NumberFormat('en-US', {
  signDisplay: 'exceptZero',
  minimumFractionDigits: 4, // the server rounds to 4, so the points stand below each other
  maximumFractionDigits: 20,
})

const CHANGE = new Intl.NumberFormat('en-US', {
  signDisplay: 'exceptZero',
  minimumFractionDigits: 2,
  maximumFractionDigits: 20,
})

export function formatClock(time: string | null, zone: Zone): string {
  return time === null ? '--:--:--' : CLOCKS[zone].format(new Date(time))
}

/** The time that a candle covers, in TST: 09:15–09:20. */
export function formatPeriod(start: string, minutes: number): string {
  const end = new Date(Date.parse(start) + minutes * 60_000).toISOString()
  return [start, end].map((time) => formatClock(time, 'TST').slice(0, 5)).join('–')
}

export function formatDate(time: string | null, language: Language): string {
  return time === null ? '' : TRADING_DAY[language].format(new Date(time))
}

export function formatCount(count: number): string {
  return COUNT.format(count)
}

export function formatPrice(price: number): string {
  return PRICE.format(price)
}

/**
 * A sentence with commas in its whole numbers from five digits on: 1582500 becomes 1,582,500.
 * One of four digits can be a year or a code, so it gets a comma only in front of "shares" or "TWD".
 * Ids, times and decimals stay. keep: what only looks like a number, such as a stock code.
 */
export function groupThousands(text: string, keep: readonly string[]): string {
  return text.replace(/(?<![\w.,:/+-])[1-9](?:\d{4,}(?!\w|[.,:/-]\d)|\d{3}(?=\s(?:shares|TWD)\b))/g, (number) =>
    keep.includes(number) ? number : number.replace(/\B(?=(\d{3})+$)/g, ','),
  )
}

const RETURN = new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 20 })

/**
 * A sentence with its returns written as in the table: -0.463% and -0.463 percent become -0.4630%.
 * Only a number that is one of `returns` changes, so every other percentage stays as it is.
 */
export function showReturns(text: string, returns: readonly (number | null)[]): string {
  return text.replace(/(?<![\w.,:/+-])([+-]?)(\d+(?:\.\d+)?)(?:\s?%|\spercent\b)/g, (all, sign: string, digits: string) =>
    returns.includes(Number(sign + digits)) ? `${sign}${RETURN.format(Number(digits))}%` : all,
  )
}

/** A return that already is in percent, always with its sign. */
export function formatPercent(percent: number): string {
  return `${PERCENT.format(percent)}%`
}

/** How far a price is from the close of yesterday, in percent. */
export function formatChange(percent: number): string {
  return `${CHANGE.format(percent)}%`
}

/** How long a replay of the whole session takes. */
export function replaySeconds(speed: number): number {
  const [open, close] = SESSION.TST.map((time) => Date.parse(`2000-01-01T${time}Z`)) as [number, number]
  return (close - open) / 1000 / speed
}

/** 54 s, or from one minute on 4.5 min. */
export function formatDuration(seconds: number, t: Texts): string {
  const whole = Math.round(seconds)
  return whole < 60 ? t.seconds(formatCount(whole)) : t.minutes(formatCount(Math.round(seconds / 6) / 10))
}

/** The speed somebody typed, or null if it is not a plain number above 0. */
export function parseSpeed(text: string): number | null {
  const digits = /^(\d+\.?\d*|\.\d+)x?$/i.exec(text.trim())?.[1]
  // 1.000 is one in English and a thousand in Vietnamese: better ask than guess.
  if (digits && /^[1-9]\d{0,2}\.\d{3}$/.test(digits)) return null
  const speed = Number(digits)
  return Number.isFinite(speed) && speed > 0 ? speed : null
}
