import { expect, test } from 'vitest'
import { conclude } from './conclusion.ts'

// The one sentence about the day. It is put together from counts of the server, without an LLM.

const day = (gains: number, losses: number, even = 0) => ({ trades: gains + losses + even, gains, losses, even })

test.each([
  // nothing sold
  [day(0, 0), 'No simulated trade was closed', 'Không có giao dịch mô phỏng nào được đóng'],
  // one
  [day(1, 0), 'The only simulated trade closed at a profit', 'Giao dịch mô phỏng duy nhất có lãi'],
  [day(0, 1), 'The only simulated trade closed at a loss', 'Giao dịch mô phỏng duy nhất bị lỗ'],
  [day(0, 0, 1), 'The only simulated trade broke even', 'Giao dịch mô phỏng duy nhất hòa vốn'],
  // all the same
  [day(0, 5), 'All 5 simulated trades closed at a loss', 'Cả 5 giao dịch mô phỏng đều lỗ'],
  [day(3, 0), 'All 3 simulated trades closed at a profit', 'Cả 3 giao dịch mô phỏng đều có lãi'],
  [day(0, 0, 4), 'All 4 simulated trades broke even', 'Cả 4 giao dịch mô phỏng đều hòa vốn'],
  [day(0, 2), 'Both simulated trades closed at a loss', 'Cả 2 giao dịch mô phỏng đều lỗ'],
  // some of each: 2 + 3 = 5, 2 + 2 + 1 = 5, 3 + 1 = 4
  [day(2, 3), '2 of 5 simulated trades closed at a profit, 3 at a loss', '2 trên 5 giao dịch mô phỏng có lãi, 3 lỗ'],
  [
    day(2, 2, 1),
    '2 of 5 simulated trades closed at a profit, 2 at a loss, 1 broke even',
    '2 trên 5 giao dịch mô phỏng có lãi, 2 lỗ, 1 hòa vốn',
  ],
  // Nobody made money, so the sentence does not begin with a zero.
  [day(0, 3, 1), '3 of 4 simulated trades closed at a loss, 1 broke even', '3 trên 4 giao dịch mô phỏng lỗ, 1 hòa vốn'],
  [day(0, 1200), 'All 1,200 simulated trades closed at a loss', 'Cả 1,200 giao dịch mô phỏng đều lỗ'],
])('conclude1: %o', (counts, english, vietnamese) => {
  expect(conclude(counts, 'FINISHED', 'en')).toBe(english)
  expect(conclude(counts, 'FINISHED', 'vi')).toBe(vietnamese)
})

test.each([
  [day(0, 0), 'No closed trades yet', 'Chưa có giao dịch nào đóng'],
  [day(0, 1), 'The only simulated trade so far closed at a loss', 'Giao dịch mô phỏng duy nhất tới lúc này bị lỗ'],
  [day(0, 3), 'All 3 simulated trades so far closed at a loss', 'Cả 3 giao dịch mô phỏng tới lúc này đều lỗ'],
  [
    day(1, 2),
    '1 of 3 simulated trades so far closed at a profit, 2 at a loss',
    '1 trên 3 giao dịch mô phỏng tới lúc này có lãi, 2 lỗ',
  ],
])('conclude2: while the replay runs, it does not sound like the end: %o', (counts, english, vietnamese) => {
  expect(conclude(counts, 'RUNNING', 'en')).toBe(english)
  expect(conclude(counts, 'RUNNING', 'vi')).toBe(vietnamese)
})

test('conclude3: before the first replay nothing is over yet', () => {
  expect(conclude(day(0, 0), 'IDLE', 'en')).toBe('No closed trades yet')
})
