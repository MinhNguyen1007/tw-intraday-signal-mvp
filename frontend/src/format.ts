// How things are written on the page. Nothing here calculates a result: every number comes
// from the server. Only the date depends on the language.

import type { Language } from './texts.ts'

const TIME_ZONES = {
  TST: 'Asia/Taipei', // UTC+8
  ICT: 'Asia/Ho_Chi_Minh', // UTC+7
}

export type Zone = keyof typeof TIME_ZONES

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

export function formatClock(time: string | null, zone: Zone): string {
  return time === null ? '--:--:--' : CLOCKS[zone].format(new Date(time))
}

export function formatDate(time: string | null, language: Language): string {
  return time === null ? '' : TRADING_DAY[language].format(new Date(time))
}

export function formatCount(count: number): string {
  return COUNT.format(count)
}

/** The speed somebody typed, or null if it is not a plain number above 0. */
export function parseSpeed(text: string): number | null {
  const digits = /^(\d+\.?\d*|\.\d+)x?$/i.exec(text.trim())?.[1]
  const speed = Number(digits)
  return Number.isFinite(speed) && speed > 0 ? speed : null
}
