// Every word on the page, once for each language.
//
// The English texts are the pattern. TypeScript refuses to build if a Vietnamese one is
// missing, is left over, or takes something else.
//
// The same in both languages: stock codes, BUY and SELL, VERIFIED and FALLBACK, alert ids and
// the way numbers are written. Vietnamese keeps the words tick, replay, alert, gross and net.

import type { Alert } from './messages.ts'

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
  noAlerts: {
    start: 'No alerts yet. Choose a speed and start the replay.',
    wait: 'No alerts yet. A new alert appears here by itself.',
    none: 'No alerts were raised in this replay.',
  },
  columns: {
    symbol: 'Symbol',
    side: 'Side',
    signal: 'Signal',
    shares: 'Shares',
    trade: 'Trade',
    entry: 'Entry',
    exit: 'Exit',
  },
  rules: { LARGE_PRINT: 'Large print', SPLIT_ORDER: 'Split order' },
  trade: {
    PENDING_ENTRY: 'Waiting to buy',
    OPEN: 'Holding',
    CLOSED: 'Sold',
    NO_ENTRY: 'Not bought',
    NOT_SIMULATED: 'Not simulated',
  },
  returns:
    'All trades are simulated, and only for BUY alerts. Gross: the change of the price alone.' +
    ' Net: what is left after commission, tax and slippage.',

  report: 'Report',
  reportOf: (alert: string) => `Report of ${alert}`,
  reportStatus: {
    WAITING_TRADE: 'Waiting for trade',
    WAITING_REPORT: 'In the queue',
    GENERATING: 'Being written',
    DONE: 'Finished',
    FAILED: 'Failed',
    NO_REPORT: 'No report',
  },
  reportMeaning: {
    WAITING_TRADE:
      'The simulated trade is not finished yet. The report is written as soon as it is.',
    WAITING_REPORT:
      'The report is waiting for its turn. Reports are written one after the other.',
    GENERATING: 'The report is being written. It appears here by itself.',
    FAILED:
      'The report could not be written. The log of the server says why.' +
      ' A new replay writes it again.',
    NO_REPORT:
      'There is no report for this alert. The replay stopped before the trade was finished.',
  },
  chooseAlert: 'Choose an alert in the table to read its report.',
  loading: 'Loading the report…',
  loadingFailed: 'The report could not be loaded.',
  tryAgain: 'Try again',

  verified:
    'Every number in this report was compared with the data. This does not mean that the' +
    ' assessment is right or that the stock is worth buying.',
  fallback: 'This report was filled in from a fixed template, not written by AI.',
  fallbackReasons: {
    NO_PROVIDER: 'No AI service is chosen in the settings.',
    NO_API_KEY: 'The API key of the AI service is missing.',
    NO_MODEL: 'No AI model is chosen in the settings.',
    LLM_TIMEOUT: 'The AI did not answer in time.',
    LLM_ERROR: 'The request to the AI failed, or its answer could not be used.',
    VERIFICATION_FAILED: 'The text of the AI failed the check twice, so it was not used.',
  },
  unknownReason: 'The reason is not known to this page.',

  delivery: { PENDING: 'Waiting', SENT: 'Sent', MOCK: 'Mock', FAILED: 'Failed' },
  deliveryMeaning: {
    PENDING: 'The message is waiting for its turn, or for the answer of Telegram.',
    SENT: 'Telegram has accepted the message.',
    MOCK: 'Nothing was sent. The message was written to logs/bot_alerts.jsonl on the server.',
  },
  deliveryErrors: {
    WRONG_TOKEN:
      'Telegram does not know this bot. Check TELEGRAM_BOT_TOKEN in the file .env, then' +
      ' restart the server.',
    CHAT_REFUSED:
      'The bot may not write to this chat. Press Start in the chat with the bot, and check' +
      ' TELEGRAM_CHAT_ID in the file .env.',
    REJECTED: 'Telegram refused the message. The log of the server has the error number.',
    RATE_LIMITED: 'Telegram had too many messages to accept this one, even at the last attempt.',
    UNREACHABLE:
      'Telegram could not be reached, so nothing was sent. Check the internet connection of the' +
      ' server.',
    UNCLEAR:
      'It is not clear whether the message arrived. It was not sent again, so that it cannot' +
      ' arrive twice.',
    SERVER_STOPPED:
      'The server stopped before Telegram had confirmed the message. It was not sent again.',
    NEVER_SENT: 'This alert is from an older version of the server, which sent no messages.',
    LOG_NOT_WRITTEN:
      'The message could not be written to logs/bot_alerts.jsonl. The log of the server says why.',
  },
  onlyEnglish: 'The report is in English only.', // shown on the other pages, not on this one
  source: 'Source',
  citedNews: 'Cited news',
  noTitle: 'The title is not available.',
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
  noAlerts: {
    start: 'Chưa có alert nào. Hãy chọn tốc độ rồi chạy replay.',
    wait: 'Chưa có alert nào. Khi có alert mới, trang sẽ tự hiện ở đây.',
    none: 'Replay này không có alert nào.',
  },
  columns: {
    symbol: 'Mã',
    side: 'Chiều',
    signal: 'Tín hiệu',
    shares: 'Khối lượng',
    trade: 'Lệnh',
    entry: 'Giá vào',
    exit: 'Giá ra',
  },
  rules: { LARGE_PRINT: 'Lệnh lớn', SPLIT_ORDER: 'Chia nhỏ' },
  trade: {
    PENDING_ENTRY: 'Chờ mua',
    OPEN: 'Đang giữ',
    CLOSED: 'Đã bán',
    NO_ENTRY: 'Không mua được',
    NOT_SIMULATED: 'Không mô phỏng',
  },
  returns:
    'Mọi lệnh đều là mô phỏng, và chỉ mô phỏng alert BUY. Gross: chỉ tính chênh lệch giá.' +
    ' Net: phần còn lại sau phí giao dịch, thuế và trượt giá.',

  report: 'Báo cáo',
  reportOf: (alert) => `Báo cáo của ${alert}`,
  reportStatus: {
    WAITING_TRADE: 'Chờ lệnh xong',
    WAITING_REPORT: 'Chờ đến lượt',
    GENERATING: 'Đang viết',
    DONE: 'Đã xong',
    FAILED: 'Bị lỗi',
    NO_REPORT: 'Không có',
  },
  reportMeaning: {
    WAITING_TRADE: 'Lệnh mô phỏng chưa kết thúc. Khi lệnh kết thúc, báo cáo sẽ được viết.',
    WAITING_REPORT: 'Báo cáo đang chờ đến lượt. Các báo cáo được viết lần lượt từng cái.',
    GENERATING: 'Báo cáo đang được viết. Viết xong, báo cáo sẽ tự hiện ở đây.',
    FAILED:
      'Không viết được báo cáo. Xem lý do trong log của server.' +
      ' Chạy lại replay thì báo cáo sẽ được viết lại.',
    NO_REPORT: 'Alert này không có báo cáo. Replay đã dừng trước khi lệnh kết thúc.',
  },
  chooseAlert: 'Hãy chọn một alert trong bảng để đọc báo cáo.',
  loading: 'Đang tải báo cáo…',
  loadingFailed: 'Không tải được báo cáo.',
  tryAgain: 'Thử lại',

  verified:
    'Mọi con số trong báo cáo đã được đối chiếu với dữ liệu. Điều này không có nghĩa là nhận' +
    ' định đúng hay cổ phiếu đáng mua.',
  fallback: 'Báo cáo này điền theo mẫu có sẵn, không phải do AI viết.',
  fallbackReasons: {
    NO_PROVIDER: 'Chưa chọn dịch vụ AI nào trong phần cài đặt.',
    NO_API_KEY: 'Thiếu API key của dịch vụ AI.',
    NO_MODEL: 'Chưa chọn model AI trong phần cài đặt.',
    LLM_TIMEOUT: 'AI không trả lời kịp thời gian cho phép.',
    LLM_ERROR: 'Gọi AI bị lỗi, hoặc câu trả lời của AI không dùng được.',
    VERIFICATION_FAILED:
      'Bản do AI viết không qua được bước kiểm tra cả hai lần, nên không được dùng.',
  },
  unknownReason: 'Trang này chưa biết lý do.',

  delivery: { PENDING: 'Đang chờ', SENT: 'Đã gửi', MOCK: 'Giả lập', FAILED: 'Gửi hỏng' },
  deliveryMeaning: {
    PENDING: 'Tin đang chờ đến lượt gửi, hoặc đang chờ Telegram trả lời.',
    SENT: 'Telegram đã nhận tin.',
    MOCK: 'Không gửi gì cả. Nội dung tin được ghi vào logs/bot_alerts.jsonl trên server.',
  },
  deliveryErrors: {
    WRONG_TOKEN:
      'Telegram không nhận ra bot này. Hãy kiểm tra TELEGRAM_BOT_TOKEN trong file .env, rồi mở' +
      ' lại server.',
    CHAT_REFUSED:
      'Bot không được phép gửi tin vào chat này. Hãy bấm Start trong chat với bot, và kiểm tra' +
      ' TELEGRAM_CHAT_ID trong file .env.',
    REJECTED: 'Telegram từ chối tin này. Xem mã lỗi trong log của server.',
    RATE_LIMITED: 'Telegram báo đang nhận quá nhiều tin, kể cả ở lần thử cuối.',
    UNREACHABLE:
      'Không kết nối được tới Telegram nên chưa gửi gì. Hãy kiểm tra mạng của máy chạy server.',
    UNCLEAR: 'Không rõ tin đã tới hay chưa. Tin không được gửi lại, để tránh bị trùng.',
    SERVER_STOPPED:
      'Server đã tắt trước khi Telegram xác nhận đã nhận tin. Tin không được gửi lại.',
    NEVER_SENT: 'Alert này có từ phiên bản cũ của server, lúc chưa có phần gửi tin.',
    LOG_NOT_WRITTEN: 'Không ghi được tin vào logs/bot_alerts.jsonl. Xem lý do trong log của server.',
  },
  onlyEnglish: 'Nội dung báo cáo chỉ có tiếng Anh.',
  source: 'Nguồn',
  citedNews: 'Tin được trích dẫn',
  noTitle: 'Không có tiêu đề của tin này.',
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

/** The sentence for a reason of the server. A newer server may have one that is not here. */
export function explainReason(reasons: Record<string, string>, reason: string | null, t: Texts): string {
  const known = Object.entries(reasons).find(([code]) => code === reason)
  return known ? known[1] : t.unknownReason
}

/** What the status of a Telegram message means, or why the message has failed. */
export function explainDelivery(alert: Alert, t: Texts): string {
  if (alert.delivery_status !== 'FAILED') return t.deliveryMeaning[alert.delivery_status]
  return explainReason(t.deliveryErrors, alert.delivery_error, t)
}

export const TEXTS = { en, vi }

export type Language = keyof typeof TEXTS

export const LANGUAGES: readonly Language[] = ['en', 'vi']
