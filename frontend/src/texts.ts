// Every word on the page, once for each language.
//
// The English texts are the pattern. TypeScript refuses to build if a Vietnamese one is
// missing, is left over, or takes something else.
//
// The same in both languages: stock codes, BUY and SELL, VERIFIED and FALLBACK, alert ids and
// the way numbers are written. Vietnamese keeps the words tick, replay, alert, gross and net.

const en = {
  name: 'English',
  language: 'Language',
  title: 'Taiwan Intraday Signal Replay',
  notice: 'Simulated data for internal research. Not trading advice.',

  connection: { CONNECTING: 'Connecting…', LIVE: 'Live', RECONNECTING: 'Reconnecting…' },
  lost:
    'The connection to the server was lost. This page keeps trying to reconnect.' +
    ' Until then, the time and the numbers may be out of date.',
  unreachable: 'The server cannot be reached. Check that it is running. This page keeps trying.',

  cities: { TST: 'Taipei', ICT: 'Ho Chi Minh City' },
  tradingDay: 'Trading day',
  session: 'Session',

  waiting: 'Waiting for the server.',
  status: {
    IDLE: 'IDLE',
    RUNNING: 'RUNNING',
    FINISHED: 'FINISHED',
    FAILED: 'FAILED',
    INTERRUPTED: 'INTERRUPTED',
  },
  meaning: {
    IDLE: 'No replay has been started yet.',
    RUNNING: (speed: string) => `Replaying the trading day at ${speed}x.`,
    FINISHED: 'The trading day is complete. Starting again clears this result.',
    FAILED: (reason: string) => `The replay stopped: ${reason}.`,
    INTERRUPTED: 'The server was stopped during this replay. Start again for a full result.',
  },
  noReason: 'the server gave no reason',
  reason: (english: string) => english,

  speed: 'Speed',
  custom: 'Custom',
  customSpeed: 'Custom speed',
  example: 'e.g. 120',
  start: 'Start replay',
  startAgain: 'Start again',
  running: 'Replay running',
  problems: {
    INVALID_SPEED: 'Enter a speed above 0, for example 120.',
    ALREADY_RUNNING:
      'A replay is already running. Wait until it has finished, then start a new one.',
    UNREACHABLE: 'The server cannot be reached. Check that it is running, then try again.',
    NOT_STARTED: 'The server could not start the replay. Its log says why.',
  },

  counts: {
    clean: 'Clean ticks',
    cleanMeaning: 'used to look for signals',
    dirty: 'Dirty ticks',
    dirtyMeaning: 'skipped: invalid values or outside the session',
    flagged: 'Flagged ticks',
    flaggedMeaning: 'set aside: beyond the daily price limit',
    suppressed: 'Suppressed alerts',
    suppressedMeaning: 'held back by the cooldown',
  },

  alerts: 'Alerts',
  noAlerts: 'No alerts yet.',
  alertsLater: 'The table of alerts will be shown here.',
  report: 'Report',
  reportLater: 'The report of an alert will be shown here.',
}

export type Texts = typeof en

const vi: Texts = {
  name: 'Tiếng Việt',
  language: 'Ngôn ngữ',
  title: 'Replay tín hiệu trong ngày, chứng khoán Đài Loan',
  notice: 'Dữ liệu mô phỏng cho nghiên cứu nội bộ. Không phải lời khuyên giao dịch.',

  connection: {
    CONNECTING: 'Đang kết nối…',
    LIVE: 'Đã kết nối',
    RECONNECTING: 'Đang kết nối lại…',
  },
  lost:
    'Đã mất kết nối tới server. Trang đang tự kết nối lại.' +
    ' Trong lúc đó, giờ và các số liệu có thể đã cũ.',
  unreachable:
    'Không kết nối được tới server. Hãy kiểm tra xem server có đang chạy không.' +
    ' Trang vẫn đang tự thử lại.',

  cities: { TST: 'Đài Bắc', ICT: 'TP. Hồ Chí Minh' },
  tradingDay: 'Ngày giao dịch',
  session: 'Giờ giao dịch',

  waiting: 'Đang chờ server.',
  status: {
    IDLE: 'Chưa chạy',
    RUNNING: 'Đang chạy',
    FINISHED: 'Đã xong',
    FAILED: 'Bị lỗi',
    INTERRUPTED: 'Bị gián đoạn',
  },
  meaning: {
    IDLE: 'Chưa có replay nào được chạy.',
    RUNNING: (speed) => `Đang replay ngày giao dịch ở tốc độ ${speed}x.`,
    FINISHED: 'Đã chạy hết ngày giao dịch. Chạy lại sẽ xóa kết quả này.',
    FAILED: (reason) => `Replay đã dừng: ${reason}.`,
    INTERRUPTED: 'Server đã tắt khi replay đang chạy. Hãy chạy lại để có kết quả đầy đủ.',
  },
  noReason: 'server không cho biết lý do',
  reason: vietnameseReason,

  speed: 'Tốc độ',
  custom: 'Tự nhập',
  customSpeed: 'Tốc độ tự nhập',
  example: 'vd. 120',
  start: 'Chạy replay',
  startAgain: 'Chạy lại',
  running: 'Đang chạy replay',
  problems: {
    INVALID_SPEED: 'Hãy nhập tốc độ lớn hơn 0, ví dụ 120.',
    ALREADY_RUNNING: 'Đang có một replay chạy. Hãy đợi replay đó xong rồi mới chạy lại.',
    UNREACHABLE:
      'Không kết nối được tới server. Hãy kiểm tra xem server có đang chạy không, rồi thử lại.',
    NOT_STARTED: 'Server không chạy được replay. Xem lý do trong log của server.',
  },

  counts: {
    clean: 'Tick sạch',
    cleanMeaning: 'dùng để tìm tín hiệu',
    dirty: 'Tick lỗi',
    dirtyMeaning: 'đã bỏ: không hợp lệ hoặc ngoài giờ giao dịch',
    flagged: 'Tick gắn cờ',
    flaggedMeaning: 'để riêng: vượt biên độ giá trong ngày',
    suppressed: 'Alert bị chặn',
    suppressedMeaning: 'lặp lại khi chưa hết cooldown',
  },

  alerts: 'Alert',
  noAlerts: 'Chưa có alert nào.',
  alertsLater: 'Bảng alert sẽ hiện ở đây.',
  report: 'Báo cáo',
  reportLater: 'Báo cáo của alert sẽ hiện ở đây.',
}

/**
 * The server gives its reasons in English only, see BadDataFile in app/replay.py. One that is
 * not known here stays English: better than hiding it.
 */
function vietnameseReason(english: string): string {
  for (const [pattern, vietnamese] of REASONS) {
    if (pattern.test(english)) return english.replace(pattern, vietnamese)
  }
  return english
}

const REASONS: [RegExp, string][] = [
  [/^(\S+) was not found$/, 'không tìm thấy $1'],
  [/^(\S+) has no rows$/, '$1 không có dòng dữ liệu nào'],
  [/^(\S+) is missing the column (.+)$/, '$1 thiếu cột $2'],
  [/^(\S+) cannot be read \((.+)\)$/, 'không đọc được $1 ($2)'],
  [/^(\S+) has no row inside the session$/, '$1 không có dòng nào trong giờ giao dịch'],
  [/^(\S+) is not a list of news$/, '$1 không phải là một danh sách tin'],
  [/^(\S+): item (\d+) has no valid (\S+)$/, '$1: tin thứ $2 không có $3 hợp lệ'],
  [
    /^Unexpected error: (\S+)\. See the server log\.$/,
    'lỗi ngoài dự kiến ($1). Hãy xem log của server.',
  ],
]

export const TEXTS = { en, vi }

export type Language = keyof typeof TEXTS

export const LANGUAGES: readonly Language[] = ['en', 'vi']
