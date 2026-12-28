// The day in one sentence. It is put together here from the counts of the server, without an LLM.

import { formatCount } from './format.ts'
import type { Status, Summary } from './messages.ts'
import type { Language } from './texts.ts'

type Counts = Pick<Summary, 'trades' | 'gains' | 'losses' | 'even'>
type Group = [count: number, name: string] // how many trades ended like this

const SENTENCES: Record<Language, (counts: Counts, status: Status) => string> = {
  en({ trades, gains, losses, even }, status) {
    if (trades === 0) return isOver(status) ? 'No simulated trade was sold' : 'No simulated trade sold yet'
    const [first, ...rest] = groups([gains, 'made money'], [losses, 'lost money'], [even, 'broke even'])
    const name = `simulated trade${trades === 1 ? '' : 's'}${status === 'RUNNING' ? ' so far' : ''}`
    if (rest.length > 0) return `${formatCount(first![0])} of ${formatCount(trades)} ${name} ${first![1]}${listed(rest)}`
    const all = trades === 1 ? 'The only' : trades === 2 ? 'Both' : `All ${formatCount(trades)}`
    return `${all} ${name} ${first![1]}`
  },

  vi({ trades, gains, losses, even }, status) {
    const none = 'giao dịch mô phỏng nào được bán'
    if (trades === 0) return isOver(status) ? `Không có ${none}` : `Chưa có ${none}`
    const [first, ...rest] = groups([gains, 'có lãi'], [losses, 'lỗ'], [even, 'hòa vốn'])
    const soFar = status === 'RUNNING' ? ' tới lúc này' : ''
    if (trades === 1) return `Giao dịch mô phỏng duy nhất${soFar} ${losses ? 'bị lỗ' : first![1]}`
    const name = `giao dịch mô phỏng${soFar}`
    if (rest.length > 0) return `${formatCount(first![0])} trên ${formatCount(trades)} ${name} ${first![1]}${listed(rest)}`
    return `Cả ${formatCount(trades)} ${name} đều ${first![1]}`
  },
}

export const conclude = (counts: Counts, status: Status, language: Language): string =>
  SENTENCES[language](counts, status)

const isOver = (status: Status) => status !== 'IDLE' && status !== 'RUNNING'
const groups = (...all: Group[]) => all.filter(([count]) => count > 0)
const listed = (rest: Group[]) => rest.map(([count, name]) => `, ${formatCount(count)} ${name}`).join('')
