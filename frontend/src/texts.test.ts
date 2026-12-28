import { describe, expect, test } from 'vitest'
import { TEXTS } from './texts.ts'

// TypeScript already refuses a build in which one language lacks a text. These tests look at
// what it cannot see: whether the texts say what they should.

/** Every text of a language with its name. A text with a gap is filled with an example. */
function all(texts: object, path = ''): Record<string, string> {
  return Object.fromEntries(
    Object.entries(texts).flatMap(([name, value]): [string, string][] => {
      const key = path + name
      if (typeof value === 'object') return Object.entries(all(value, `${key}.`))
      return [[key, typeof value === 'function' ? value('600', '600', '600', '600') : value]]
    }),
  )
}
const EN = all(TEXTS.en)
const VI = all(TEXTS.vi)

test('text1: no text is empty or was left in English', () => {
  expect(Object.keys(VI)).toEqual(Object.keys(EN))
  expect(Object.keys(EN).length).toBeGreaterThan(40)
  for (const [name, english] of Object.entries(EN)) {
    expect(english.trim(), name).not.toBe('')
    expect(VI[name]!.trim(), name).not.toBe('')
    if (name !== 'reason') expect(VI[name], name).not.toBe(english)
  }
})

test('text2: English texts are English', () => {
  for (const [name, english] of Object.entries(EN)) {
    expect(english, name).toMatch(/^[\x20-\x7e…·]*$/) // plain letters, no Vietnamese ones
  }
})

test('text3: the words of the trade have one Vietnamese name each, and only tick keeps its own', () => {
  for (const [word, name] of [['tick', 'tick'], ['replay', 'mô phỏng'], ['alert', 'cảnh báo']] as const) {
    for (const [key, english] of Object.entries(EN)) {
      // "Start again" needs no "replay" in English, but where English has the word, so has
      // Vietnamese.
      if (new RegExp(`\\b${word}`, 'i').test(english)) expect(VI[key]!.toLowerCase(), key).toContain(name)
    }
  }
  for (const [key, vietnamese] of Object.entries(VI)) {
    expect(vietnamese.replaceAll('logs/bot_alerts.jsonl', ''), key).not.toMatch(/replay|alert/i)
    // This word is for the messages of Telegram that are not sent.
    if (key !== 'delivery.MOCK') expect(vietnamese, key).not.toMatch(/giả lập/i)
  }
  expect(VI['delivery.MOCK']).toBe('Giả lập')
})

test('text4: both languages say that the data is simulated and that this is no advice', () => {
  expect(TEXTS.en.notice).toBe('Internal research · Simulated data · Not trading advice')
  expect(TEXTS.vi.notice).toBe('Nghiên cứu nội bộ · Dữ liệu mô phỏng · Không phải khuyến nghị giao dịch')
})

test('text5: no problem shows a code or the words of a program', () => {
  for (const { problems } of Object.values(TEXTS)) {
    for (const problem of Object.values(problems)) {
      expect(problem).not.toMatch(/\d{3}(?!\.)|error|detail|fetch|[{}[\]]/i)
    }
  }
})

test('title1: the name of the page', () => {
  expect(TEXTS.en.title).toBe('Taiwan Intraday Signal Replay')
  expect(TEXTS.vi.title).toBe('Mô phỏng tín hiệu trong ngày trên thị trường Đài Loan')
})

test('words1: a trade is opened and closed, and has a gross and a net return', () => {
  for (const [name, english] of Object.entries(EN)) {
    expect(english, name).not.toMatch(/\bsold\b|\bholding\b(?! period)|not bought|money|average (net|gross)(?! return)/i)
  }
  for (const [name, vietnamese] of Object.entries(VI)) {
    expect(vietnamese, name).not.toMatch(/đã bán|được bán|đang giữ|chờ mua|(net|gross) trung bình|gắn cờ/i)
  }
})

test('words2: in Vietnamese the ask and the bid price are explained wherever they are named', () => {
  for (const [name, vietnamese] of Object.entries(VI)) {
    expect(vietnamese.replaceAll('giá chào bán (ask)', '').replaceAll('giá chào mua (bid)', ''), name).not.toMatch(
      /\b(ask|bid)\b/,
    )
  }
  expect(TEXTS.vi.unknownNote).toBe('Khối lượng khớp giữa giá chào mua và giá chào bán, không rõ chiều')
})

test('words3: the counts of the ticks and alerts', () => {
  const { flagged, flaggedNote, suppressedNote } = TEXTS.en.counts
  expect([flagged, flaggedNote, suppressedNote]).toEqual([
    'Flagged ticks',
    'Not used: price outside the daily price limit',
    'Same signal repeated within the cooldown period',
  ])
  const vi = TEXTS.vi.counts
  expect([vi.flagged, vi.flaggedNote, vi.suppressedNote]).toEqual([
    'Tick bất thường',
    'Không dùng: giá vượt biên độ dao động trong ngày',
    'Cùng tín hiệu lặp lại trong thời gian chờ (cooldown)',
  ])
})

// The only texts that may be longer than a label, each with its own limit.
const LONGER: Record<string, number> = {
  'firstLook.what': 121, // seen once, before the first replay
  signalNote: 172, // a hidden note that explains two rules with all their numbers
  signalNoteWithoutNumbers: 77,
  simulatedSellNote: 76, // a hidden note, as is the next one
  costsNote: 102,
}

test('text8: a text is a label or a short sentence, not a lesson', () => {
  // The longest ones say why a message failed and what to do about it.
  for (const texts of [EN, VI]) {
    for (const [name, text] of Object.entries(texts)) {
      const limit = LONGER[name] ?? (name.startsWith('deliveryErrors') ? 125 : 75)
      expect(text.length, `${name}: ${text}`).toBeLessThanOrEqual(limit)
    }
  }
})

test('text7: a failed message is explained without codes, and says what to do', () => {
  for (const { deliveryErrors } of Object.values(TEXTS)) {
    for (const reason of Object.values(deliveryErrors)) {
      expect(reason).not.toMatch(/\d{3}|HTTP|token is|[{}[\]]/)
    }
    // The two mistakes that everybody makes at first.
    expect(deliveryErrors.WRONG_TOKEN).toContain('TELEGRAM_BOT_TOKEN')
    expect(deliveryErrors.CHAT_REFUSED).toMatch(/Start.*TELEGRAM_CHAT_ID/)
  }
})

// Every reason app/replay.py can give for a failed replay. The server only speaks English.
describe('text6: why a replay failed', () => {
  test.each([
    ['ticks.csv was not found', 'Không tìm thấy ticks.csv'],
    ['ticks.csv has no rows', 'ticks.csv không có dòng dữ liệu nào'],
    ['ticks.csv is missing the column bid1, ask1', 'ticks.csv thiếu cột bid1, ask1'],
    ['news.json cannot be read (JSONDecodeError)', 'Không đọc được news.json (JSONDecodeError)'],
    ['ticks.csv has no row inside the session', 'ticks.csv không có dòng nào trong giờ giao dịch'],
    ['news.json is not a list of news', 'news.json không phải danh sách tin'],
    ['news.json: item 2 has no valid headline', 'news.json: tin thứ 2 không có headline hợp lệ'],
    [
      'Unexpected error: OSError. See the server log.',
      'Lỗi ngoài dự kiến (OSError). Xem log của server.',
    ],
  ])('%s', (english, vietnamese) => {
    expect(TEXTS.vi.reason(english)).toBe(vietnamese)
    expect(TEXTS.en.reason(english)).toBe(english)
  })

  test('a new kind of reason is shown in English rather than not at all', () => {
    expect(TEXTS.vi.reason('the moon is full')).toBe('the moon is full')
  })
})
