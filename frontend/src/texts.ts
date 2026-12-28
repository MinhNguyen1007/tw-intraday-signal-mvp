// Every word on the page, once for each language.
//
// The English texts are the pattern. TypeScript refuses to build if a Vietnamese one is
// missing, is left over, or takes something else.
//
// On the screen stand labels, numbers and states. What explains them is a hidden note, see
// Note.tsx. Only something that went wrong has its reason in sight, and what to do about it.
//
// The same in both languages: stock codes, BUY and SELL as values, VERIFIED and FALLBACK, alert ids
// and the way numbers are written. Vietnamese keeps the word tick, and Gross and Net above their
// columns. An alert is "cảnh báo" and a replay "mô phỏng", as the data is. "Giả lập" is only for the
// Telegram messages that are not sent.

import { formatCount } from './format.ts'
import { type Alert, signalRulesOf } from './messages.ts'

const en = {
  name: 'English',
  language: 'Language',
  title: 'Taiwan Intraday Signal Replay',
  notice: 'Internal research · Simulated data · Not trading advice',

  connection: { CONNECTING: 'Connecting…', LIVE: 'Connected', RECONNECTING: 'Reconnecting…' },
  lost: 'Connection lost. Time and figures may be out of date. Check the server.',
  unreachable: 'Server unreachable. Check that it is running.',

  cities: { TST: 'Taipei', ICT: 'Ho Chi Minh City' },
  tradingDay: 'Trading day',
  session: 'Session',

  status: {
    IDLE: 'READY',
    RUNNING: 'RUNNING',
    FINISHED: 'FINISHED',
    FAILED: 'FAILED',
    INTERRUPTED: 'INTERRUPTED',
  },
  interrupted: 'Server stopped during the replay. Start again.',
  noReason: 'No reason given',
  reason: (english: string) => english,

  speed: 'Speed',
  custom: 'Custom',
  customSpeed: 'Custom speed',
  example: 'e.g. 120',
  start: 'Start replay',
  startAgain: 'Start again',
  running: 'Running…',
  problems: {
    INVALID_SPEED: 'Enter a number above 0 without separators, e.g. 120.',
    ALREADY_RUNNING: 'A replay is already running. Wait until it has finished.',
    UNREACHABLE: 'Server unreachable. Check that it is running, then try again.',
    NOT_STARTED: 'The replay could not be started. See the server log.',
  },

  counts: {
    clean: 'Clean ticks',
    cleanNote: 'Used to detect signals',
    dirty: 'Dirty ticks',
    dirtyNote: 'Skipped: invalid values or outside the session',
    flagged: 'Flagged ticks',
    flaggedNote: 'Not used: price outside the daily price limit',
    suppressed: 'Suppressed alerts',
    suppressedNote: 'Same signal repeated within the cooldown period',
  },

  changeNote: (price: string) => `Change from the previous close, ${price}`,
  aggressiveBuy: 'Aggressive buy',
  aggressiveSell: 'Aggressive sell',
  buyNote: 'Shares traded at the ask price or higher',
  sellNote: 'Shares traded at the bid price or lower',
  unknownNote: 'Shares traded between bid and ask, side not known',

  all: 'All',
  newRows: (count: string) => `${count} new`,
  showMore: 'Show more',
  moreSymbols: 'More symbols',
  newAlertFor: (symbols: string) => `New alert: ${symbols}`,

  firstLook: {
    start: (button: string) => `Press ${button} to run one simulated trading day.`,
    what:
      'The system finds large and split orders, simulates a trade for each buy alert,' +
      ' and writes a report with verified numbers.',
  },
  seconds: (count: string) => `${count} s`,
  minutes: (count: string) => `${count} min`,

  chartOf: (symbol: string) => `Price and volume of ${symbol}`,
  view: 'Part of the session',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  wheel: 'Mouse wheel, with Ctrl if the page scrolls',
  fit: 'Fit',
  fitNote: 'Whole session',
  latest: 'Latest',
  noPrices: 'No prices yet',
  open: 'Open',
  high: 'High',
  low: 'Low',
  close: 'Close',
  volume: 'Volume',
  deselect: 'Deselect',
  buy: 'Buy',
  sell: 'Sell',
  unknown: 'Unknown',
  up: 'Up',
  down: 'Down',
  buyAlert: 'BUY alert',
  sellAlert: 'SELL alert',
  simulatedBuy: 'Simulated buy',
  simulatedBuyNote: 'At the ask price of the next tick, which can be above its candle',
  simulatedSell: 'Simulated sell',
  simulatedSellNote: 'At the bid price after the holding period, or before the session ends',

  summary: 'Summary',
  profitable: 'Profitable trades',
  averageNet: 'Average net return',
  averageNote: 'Simple average of closed trades, calculated before rounding',
  caution: 'Small sample of simulated data, not a measure of strategy performance',
  verifiedReports: 'VERIFIED reports',
  verifiedNote: 'All others use the template (FALLBACK)',
  netByTrade: 'Net return by trade',
  alertTime: 'alert time',
  averageGross: 'Average gross return',
  averageGrossNote: 'Price change only, before costs',
  costs: 'Average cost drag',
  costsNote:
    'Net return minus gross return: the effect of commission, tax and slippage.' +
    ' Calculated before rounding',

  news: 'News',
  newsAbout: 'News about',
  noNews: 'No news yet',
  citedHere: 'Cited in the selected report',

  alerts: 'Alerts',
  alertsAbout: 'Alerts about',
  noAlerts: 'No alerts yet',
  columns: {
    symbol: 'Symbol',
    side: 'Side',
    signal: 'Signal',
    shares: 'Shares',
    trade: 'Position',
    entry: 'Entry',
    exit: 'Exit',
  },
  rules: { LARGE_PRINT: 'Large print', SPLIT_ORDER: 'Split order' },
  signalNote: (one: string, trades: string, seconds: string, together: string) =>
    `Large print: a single executed trade worth at least ${one} TWD.` +
    ` Split order: at least ${trades} executed trades on the same side within ${seconds} seconds,` +
    ` worth at least ${together} TWD in total.`,
  signalNoteWithoutNumbers: 'Large print: one large trade. Split order: several quick trades, same side.',
  trade: {
    PENDING_ENTRY: 'Waiting for entry',
    OPEN: 'Open',
    CLOSED: 'Closed',
    NO_ENTRY: 'No entry',
  },
  longOnly: 'Long-only simulation',
  noTrade: 'No trade: long-only simulation',
  gross: 'Gross return',
  grossNote: 'Gross return: price change only, before costs',
  net: 'Net return',
  netNote: 'Net return: after commission, tax and slippage',

  report: 'Report',
  reportOf: (alert: string) => `Report of ${alert}`,
  reportStatus: {
    WAITING_TRADE: 'Waiting for exit',
    WAITING_REPORT: 'Queued',
    GENERATING: 'Writing',
    DONE: 'Finished',
    FAILED: 'Failed',
    NO_REPORT: 'No report',
  },
  reportProblems: {
    FAILED: 'See the server log, then start again',
    NO_REPORT: 'Replay stopped before the trade was closed',
  },
  chooseAlert: 'Select an alert',
  loading: 'Loading the report…',
  loadingFailed: 'The report could not be loaded.',
  tryAgain: 'Try again',

  verified: 'Figures checked against source data',
  fallback: 'Template report',
  fallbackReasons: {
    NO_PROVIDER: 'AI not configured',
    NO_API_KEY: 'AI API key missing',
    NO_MODEL: 'AI model not set',
    LLM_TIMEOUT: 'AI service timed out',
    LLM_ERROR: 'No valid AI response',
    VERIFICATION_FAILED: 'AI draft failed verification',
  },
  unknownReason: 'Unknown reason',

  delivery: { PENDING: 'Waiting', SENT: 'Sent', MOCK: 'Mock', FAILED: 'Failed' },
  deliveryNotes: {
    PENDING: 'Not confirmed by Telegram yet',
    MOCK: 'Not sent, saved to logs/bot_alerts.jsonl',
  },
  deliveryErrors: {
    WRONG_TOKEN:
      'Bot token rejected. Check TELEGRAM_BOT_TOKEN in .env, then restart the server.',
    CHAT_REFUSED:
      'Bot cannot write to this chat. Press Start in the bot chat, or correct' +
      ' TELEGRAM_CHAT_ID in .env and restart the server.',
    REJECTED: 'Message refused by Telegram. See the server log.',
    RATE_LIMITED: 'Too many messages for Telegram. Start again at a lower speed.',
    UNREACHABLE: 'No connection to Telegram, nothing sent. Check the network of the server.',
    UNCLEAR: 'Not confirmed by Telegram. Check the chat. Not sent again, to avoid a duplicate.',
    SERVER_STOPPED: 'Server stopped before Telegram confirmed. Check the chat. Not sent again.',
    NEVER_SENT: 'Alert from an older version without Telegram. Start again to send it.',
    LOG_NOT_WRITTEN: 'logs/bot_alerts.jsonl could not be written. See the server log.',
  },
  alertSource: 'Alert', // the short name of an alert below a sentence of its report
  source: 'Source',
  sources: 'Sources',
  noTitle: 'Title not available',
}

export type Texts = typeof en

const vi: Texts = {
  name: 'Tiếng Việt',
  language: 'Ngôn ngữ',
  title: 'Mô phỏng tín hiệu trong ngày trên thị trường Đài Loan',
  notice: 'Nghiên cứu nội bộ · Dữ liệu mô phỏng · Không phải khuyến nghị giao dịch',

  connection: {
    CONNECTING: 'Đang kết nối…',
    LIVE: 'Đã kết nối',
    RECONNECTING: 'Đang kết nối lại…',
  },
  lost: 'Mất kết nối. Giờ và số liệu có thể đã cũ. Kiểm tra server.',
  unreachable: 'Không kết nối được server. Kiểm tra server đã chạy chưa.',

  cities: { TST: 'Đài Bắc', ICT: 'TP. Hồ Chí Minh' },
  tradingDay: 'Ngày giao dịch',
  session: 'Giờ giao dịch',

  status: {
    IDLE: 'Sẵn sàng',
    RUNNING: 'Đang chạy',
    FINISHED: 'Đã xong',
    FAILED: 'Bị lỗi',
    INTERRUPTED: 'Bị gián đoạn',
  },
  interrupted: 'Server tắt khi đang chạy mô phỏng. Hãy chạy lại.',
  noReason: 'Không rõ lý do',
  reason: vietnameseReason,

  speed: 'Tốc độ',
  custom: 'Tự nhập',
  customSpeed: 'Tốc độ tự nhập',
  example: 'vd. 120',
  start: 'Chạy mô phỏng',
  startAgain: 'Chạy lại',
  running: 'Đang chạy…',
  problems: {
    INVALID_SPEED: 'Nhập số lớn hơn 0, không có dấu phân cách, ví dụ 120.',
    ALREADY_RUNNING: 'Đang có lượt mô phỏng khác chạy. Đợi chạy xong rồi thử lại.',
    UNREACHABLE: 'Không kết nối được server. Kiểm tra server đã chạy chưa, rồi thử lại.',
    NOT_STARTED: 'Không chạy được mô phỏng. Xem log của server.',
  },

  counts: {
    clean: 'Tick sạch',
    cleanNote: 'Dùng để tìm tín hiệu',
    dirty: 'Tick lỗi',
    dirtyNote: 'Đã loại: giá trị không hợp lệ hoặc ngoài giờ giao dịch',
    flagged: 'Tick bất thường',
    flaggedNote: 'Không dùng: giá vượt biên độ dao động trong ngày',
    suppressed: 'Cảnh báo bị chặn',
    suppressedNote: 'Cùng tín hiệu lặp lại trong thời gian chờ (cooldown)',
  },

  changeNote: (price) => `So với giá đóng cửa hôm trước, ${price}`,
  aggressiveBuy: 'Mua chủ động',
  aggressiveSell: 'Bán chủ động',
  buyNote: 'Khối lượng khớp ở giá chào bán (ask) hoặc cao hơn',
  sellNote: 'Khối lượng khớp ở giá chào mua (bid) hoặc thấp hơn',
  unknownNote: 'Khối lượng khớp giữa giá chào mua và giá chào bán, không rõ chiều',

  all: 'Tất cả',
  newRows: (count) => `${count} mới`,
  showMore: 'Xem thêm',
  moreSymbols: 'Mã khác',
  newAlertFor: (symbols) => `Cảnh báo mới: ${symbols}`,

  firstLook: {
    start: (button) => `Bấm “${button}” để tái hiện một ngày giao dịch.`,
    what:
      'Hệ thống tìm lệnh lớn và lệnh chia nhỏ, mô phỏng giao dịch cho từng cảnh báo mua,' +
      ' rồi viết báo cáo đã đối chiếu số liệu.',
  },
  seconds: (count) => `${count} giây`,
  minutes: (count) => `${count} phút`,

  chartOf: (symbol) => `Giá và khối lượng của ${symbol}`,
  view: 'Đoạn đang xem',
  zoomIn: 'Phóng to',
  zoomOut: 'Thu nhỏ',
  wheel: 'Lăn chuột, giữ thêm Ctrl nếu trang cuộn được',
  fit: 'Cả phiên',
  fitNote: 'Xem từ 09:00 đến 13:30',
  latest: 'Mới nhất',
  noPrices: 'Chưa có giá',
  open: 'Mở',
  high: 'Cao',
  low: 'Thấp',
  close: 'Đóng',
  volume: 'Khối lượng',
  deselect: 'Bỏ chọn',
  buy: 'Mua',
  sell: 'Bán',
  unknown: 'Không rõ',
  up: 'Tăng',
  down: 'Giảm',
  buyAlert: 'Cảnh báo mua',
  sellAlert: 'Cảnh báo bán',
  simulatedBuy: 'Mua mô phỏng',
  simulatedBuyNote: 'Theo giá chào bán (ask) của tick kế tiếp, có thể cao hơn cây nến',
  simulatedSell: 'Bán mô phỏng',
  simulatedSellNote: 'Theo giá chào mua (bid) khi hết thời gian giữ lệnh, hoặc trước khi hết phiên',

  summary: 'Tổng kết',
  profitable: 'Giao dịch có lãi',
  averageNet: 'Tỷ suất sinh lời ròng trung bình',
  averageNote: 'Trung bình cộng các giao dịch đã đóng, tính trước khi làm tròn',
  caution: 'Ít giao dịch, dữ liệu mô phỏng: không dùng để đánh giá chiến lược',
  verifiedReports: 'Báo cáo VERIFIED',
  verifiedNote: 'Còn lại là báo cáo theo mẫu (FALLBACK)',
  netByTrade: 'Tỷ suất sinh lời ròng từng giao dịch',
  alertTime: 'giờ cảnh báo',
  averageGross: 'Tỷ suất sinh lời gộp trung bình',
  averageGrossNote: 'Chỉ tính chênh lệch giá, chưa trừ chi phí',
  costs: 'Ảnh hưởng của chi phí (trung bình)',
  costsNote:
    'Tỷ suất ròng trừ tỷ suất gộp: phần mất đi vì phí giao dịch, thuế và trượt giá.' +
    ' Tính trước khi làm tròn',

  news: 'Tin tức',
  newsAbout: 'Tin về',
  noNews: 'Chưa có tin',
  citedHere: 'Báo cáo đang mở trích dẫn',

  alerts: 'Cảnh báo',
  alertsAbout: 'Cảnh báo về',
  noAlerts: 'Chưa có cảnh báo nào',
  columns: {
    symbol: 'Mã',
    side: 'Chiều',
    signal: 'Tín hiệu',
    shares: 'Khối lượng',
    trade: 'Vị thế',
    entry: 'Giá vào',
    exit: 'Giá ra',
  },
  rules: { LARGE_PRINT: 'Lệnh lớn', SPLIT_ORDER: 'Lệnh chia nhỏ' },
  signalNote: (one, trades, seconds, together) =>
    `Lệnh lớn: một lệnh khớp trị giá từ ${one} TWD. Lệnh chia nhỏ: ít nhất ${trades} lệnh khớp` +
    ` trong vòng ${seconds} giây, cùng chiều, tổng trị giá từ ${together} TWD.`,
  signalNoteWithoutNumbers: 'Lệnh lớn: một lệnh giá trị lớn. Lệnh chia nhỏ: vài lệnh sát nhau, cùng chiều.',
  trade: {
    PENDING_ENTRY: 'Chờ vào lệnh',
    OPEN: 'Đang mở',
    CLOSED: 'Đã đóng',
    NO_ENTRY: 'Không vào được lệnh',
  },
  longOnly: 'Chỉ mô phỏng lệnh mua',
  noTrade: 'Không giao dịch: chỉ mô phỏng lệnh mua',
  gross: 'Tỷ suất sinh lời gộp',
  grossNote: 'Tỷ suất sinh lời gộp: chỉ tính chênh lệch giá, chưa trừ chi phí',
  net: 'Tỷ suất sinh lời ròng',
  netNote: 'Tỷ suất sinh lời ròng: đã trừ phí giao dịch, thuế và trượt giá',

  report: 'Báo cáo',
  reportOf: (alert) => `Báo cáo của ${alert}`,
  reportStatus: {
    WAITING_TRADE: 'Chờ đóng vị thế',
    WAITING_REPORT: 'Chờ đến lượt',
    GENERATING: 'Đang viết',
    DONE: 'Đã xong',
    FAILED: 'Bị lỗi',
    NO_REPORT: 'Không có báo cáo',
  },
  reportProblems: {
    FAILED: 'Xem log của server, rồi chạy lại',
    NO_REPORT: 'Lượt mô phỏng dừng trước khi đóng vị thế',
  },
  chooseAlert: 'Chọn một cảnh báo',
  loading: 'Đang tải báo cáo…',
  loadingFailed: 'Không tải được báo cáo.',
  tryAgain: 'Thử lại',

  verified: 'Số liệu đã được đối chiếu với dữ liệu gốc',
  fallback: 'Báo cáo theo mẫu',
  fallbackReasons: {
    NO_PROVIDER: 'Chưa cấu hình AI',
    NO_API_KEY: 'Thiếu API key của AI',
    NO_MODEL: 'Chưa chọn model AI',
    LLM_TIMEOUT: 'AI không trả lời kịp',
    LLM_ERROR: 'AI không trả lời hợp lệ',
    VERIFICATION_FAILED: 'Bản nháp AI không qua kiểm tra',
  },
  unknownReason: 'Không rõ lý do',

  delivery: { PENDING: 'Đang chờ', SENT: 'Đã gửi', MOCK: 'Giả lập', FAILED: 'Gửi lỗi' },
  deliveryNotes: {
    PENDING: 'Telegram chưa xác nhận',
    MOCK: 'Không gửi, chỉ ghi vào logs/bot_alerts.jsonl',
  },
  deliveryErrors: {
    WRONG_TOKEN:
      'Sai token của bot. Kiểm tra TELEGRAM_BOT_TOKEN trong .env, rồi khởi động lại server.',
    CHAT_REFUSED:
      'Bot không gửi được vào chat này. Bấm Start trong chat với bot, hoặc sửa' +
      ' TELEGRAM_CHAT_ID trong .env rồi khởi động lại server.',
    REJECTED: 'Telegram từ chối tin. Xem log của server.',
    RATE_LIMITED: 'Gửi quá nhiều tin. Chạy lại ở tốc độ thấp hơn.',
    UNREACHABLE: 'Không kết nối được Telegram, tin chưa được gửi. Kiểm tra mạng của server.',
    UNCLEAR: 'Telegram chưa xác nhận. Kiểm tra trong chat. Không gửi lại, để tránh trùng.',
    SERVER_STOPPED: 'Server tắt trước khi Telegram xác nhận. Kiểm tra trong chat. Không gửi lại.',
    NEVER_SENT: 'Cảnh báo từ phiên bản cũ, chưa có Telegram. Chạy lại để gửi.',
    LOG_NOT_WRITTEN: 'Không ghi được logs/bot_alerts.jsonl. Xem log của server.',
  },
  alertSource: 'Cảnh báo',
  source: 'Nguồn',
  sources: 'Các nguồn',
  noTitle: 'Không có tiêu đề',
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
  [/^(\S+) was not found$/, 'Không tìm thấy $1'],
  [/^(\S+) has no rows$/, '$1 không có dòng dữ liệu nào'],
  [/^(\S+) is missing the column (.+)$/, '$1 thiếu cột $2'],
  [/^(\S+) cannot be read \((.+)\)$/, 'Không đọc được $1 ($2)'],
  [/^(\S+) has no row inside the session$/, '$1 không có dòng nào trong giờ giao dịch'],
  [/^(\S+) is not a list of news$/, '$1 không phải danh sách tin'],
  [/^(\S+): item (\d+) has no valid (\S+)$/, '$1: tin thứ $2 không có $3 hợp lệ'],
  [
    /^Unexpected error: (\S+)\. See the server log\.$/,
    'Lỗi ngoài dự kiến ($1). Xem log của server.',
  ],
]

/** The words for a reason of the server. A newer server may have one that is not here. */
export function explainReason(reasons: Record<string, string>, reason: string | null, t: Texts): string {
  const known = Object.entries(reasons).find(([code]) => code === reason)
  return known ? known[1] : t.unknownReason
}

/** What the two kinds of signals are, with the numbers that this alert was raised with. */
export function explainSignals(alert: Alert | undefined, t: Texts): string {
  const rules = alert && signalRulesOf(alert)
  if (!rules) return t.signalNoteWithoutNumbers
  return t.signalNote(
    formatCount(rules.notional_threshold_twd),
    formatCount(rules.split_min_prints),
    formatCount(rules.split_window_sec),
    formatCount(rules.split_total_twd),
  )
}

/** Why a message has failed and what to do, or null if it has not. */
export function explainFailure(alert: Alert, t: Texts): string | null {
  if (alert.delivery_status !== 'FAILED') return null
  return explainReason(t.deliveryErrors, alert.delivery_error, t)
}

export const TEXTS = { en, vi }

export type Language = keyof typeof TEXTS

export const LANGUAGES: readonly Language[] = ['en', 'vi']
