# Taiwan Intraday Signal Replay

An internal research prototype. It replays one day of mock Taiwan stock ticks, raises an alert
for every large or split order, simulates buying after each buy alert, and writes a short
research report for each alert. An LLM may write the report, but Python checks its numbers and
sources before it is shown.

All data is made up. Nothing here is trading advice.

![The dashboard after a full replay: tick counts, seven alerts with gross and net returns, and an open report](assets/dashboard.png)

<details>
<summary>The open report in full</summary>

<img src="assets/report.png" width="390" alt="A VERIFIED report: every sentence names its source, and the cited news is listed below">

</details>

## Quick start

You need Git and Docker with Compose 2.24 or newer. An API key or a `.env` file is not needed.

```
git clone https://github.com/MinhNguyen1007/tw-intraday-signal-mvp.git
cd tw-intraday-signal-mvp
docker compose up --build
```

1. When the log says `Application startup complete`, open http://127.0.0.1:8000/.
2. Choose **600x** and press **Start replay**. It takes about half a minute, or 4.5 minutes at 60x.
3. Click an alert to read its report.

The result is the same every time:

| Clean ticks | Dirty ticks | Flagged ticks | Suppressed alerts | Alerts |
| ----------- | ----------- | ------------- | ----------------- | ------ |
| 2,308       | 8           | 2             | 1                 | 7      |

Without a `.env` file, every report is marked `FALLBACK`: a template that Python fills in. The
Telegram column says `Mock`: the messages are written to `logs/bot_alerts.jsonl`, not sent. The
picture above was taken with Gemini switched on.

Ctrl+C stops the server. The results stay in a Docker volume until you delete it:

```
docker compose down -v
```

This does not delete `logs/bot_alerts.jsonl`, which grows with every replay.

If port 8000 is taken, choose another one and open that port instead:

```powershell
# Windows (PowerShell), stays set until you close the window
$env:APP_PORT = "8080"; docker compose up --build
```

```bash
# Linux, Mac
APP_PORT=8080 docker compose up --build
```

## Configuration

Copy the example file, fill in only the parts you want, and start the server again.

```
cp .env.example .env
```

**Gemini.** Create a key at https://aistudio.google.com/apikey.

```
LLM_PROVIDER=gemini
GOOGLE_API_KEY=your-key
GEMINI_MODEL=gemini-3.5-flash-lite
```

**Ollama.** Install it on your computer, run `ollama pull granite4:3b`, and leave
`OLLAMA_BASE_URL` empty. On Linux with Docker, Ollama must also listen outside 127.0.0.1, for
example with `OLLAMA_HOST=0.0.0.0:11434`. That case has not been tried.

```
LLM_PROVIDER=ollama
OLLAMA_MODEL=granite4:3b
LLM_TIMEOUT_SEC=180
```

**Telegram.** Get a token from @BotFather, press Start in the chat with your bot, and write it a
message. Then `https://api.telegram.org/bot<token>/getUpdates` shows the id of the chat. Each
replay sends one message per alert.

```
TELEGRAM_BOT_TOKEN=your-token
TELEGRAM_CHAT_ID=your-chat-id
```

**Thresholds and costs** are in `config.json`. After a change, run `docker compose up --build`
again. Without Docker, restart the server. `split_window_sec`, `alert_cooldown_sec` and
`hold_minutes` must be written as whole numbers (`15`, not `15.0`), or the replay fails with a
`TypeError`.

### Run without Docker

You need Python 3.11 and Node 22.12 or newer.

```powershell
# Windows (PowerShell)
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
.venv\Scripts\python -m uvicorn app.api:app --timeout-graceful-shutdown 3
```

```bash
# Linux, Mac
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
.venv/bin/python -m uvicorn app.api:app --timeout-graceful-shutdown 3
```

Then open http://127.0.0.1:8000/. This version keeps its database in `var/app.db`. To start from
zero, stop the server and delete that file.

To try your LLM settings without a replay, run `.venv\Scripts\python -m app.try_llm` (Linux, Mac:
`.venv/bin/python -m app.try_llm`). It writes one report and prints it.

## How it works

```mermaid
flowchart LR
    ticks[data/ticks.csv] --> engine[Signal engine<br>Python only]
    engine --> alert[Alert as JSON]
    alert --> bot[Telegram<br>or log file]
    alert --> page[Dashboard]
    alert --> report[Report workflow<br>LLM writes, Python checks]
    news[data/news.json] --> report
    report --> page
```

- **Engine** (`app/engine.py`): skips dirty ticks, detects large and split orders, applies the
  cooldown and simulates the trades. It gets one tick at a time, so it cannot see the future.
- **Report** (`app/report.py`, LangGraph): keeps only news about the same stock that was
  published by the time of the alert, and lets the LLM write a draft.
- **Check** (`app/verifier.py`): compares the numbers in every sentence with the alert (±0.01) and
  every cited source with the allowed ones. A wrong draft is rewritten once. If that fails too, or
  the LLM does not answer, the report is a `FALLBACK` and says why.
- **Replay** (`app/replay.py`): reports and Telegram messages wait in their own queues, so a slow
  LLM never holds up the replay.

### Example: the returns of one alert

At 09:15:10, 1,500 shares of 2330 are bought at 1,055. That is 1,582,500 TWD, above the threshold
of 1,000,000, so it is a large print.

- **Buy** at the ask of the next tick, 09:15:12: 1,060.
- **Sell** at the bid of the first tick at least 15 minutes later, 09:30:22: 1,050.
- **Costs** from `config.json`: slippage 5 bps = 0.0005, commission 0.001425 × 0.6 = 0.000855 on
  each side, sell tax 0.003.

```
gross    = sell / buy - 1
         = 1050 / 1060 - 1                          = -0.9434%

paid     = buy  × (1 + slippage) × (1 + commission)
         = 1060 × 1.0005 × 1.000855                 = 1061.4368
received = sell × (1 - slippage) × (1 - commission - tax)
         = 1050 × 0.9995 × 0.996145                 = 1045.4293
net      = received / paid - 1
         = 1045.4293 / 1061.4368 - 1                = -1.5081%
```

## API

| Endpoint                          | What it does                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| `POST /replay/start`            | Starts a replay. Body: `{"speed": 600}`, or nothing for 60x. Answers 409 while one is running |
| `GET /alerts`                   | State of the replay, tick counts and all alerts so far                                          |
| `GET /alerts/{alert_id}/report` | The report, its `verification_status` and the cited news                                      |
| `WS /ws/alerts`                 | Sends every new alert and every change of a trade, report or message                            |

```powershell
# Windows (PowerShell)
Invoke-RestMethod -Method Post http://127.0.0.1:8000/replay/start -ContentType "application/json" -Body '{"speed": 600}'
```

```bash
# Linux, Mac
curl -X POST http://127.0.0.1:8000/replay/start -H "Content-Type: application/json" -d '{"speed": 600}'
```

http://127.0.0.1:8000/docs lists the three HTTP endpoints and lets you try them. That
page needs an internet connection.

## Tests

The tests need the setup from [Run without Docker](#run-without-docker), but no key and no
running server.

```powershell
# Windows (PowerShell)
.venv\Scripts\python -m pytest
npm --prefix frontend test
```

```bash
# Linux, Mac
.venv/bin/python -m pytest
npm --prefix frontend test
```

There are 1,055 Python tests, which take one to two minutes, and 310 tests of the dashboard. The
five groups that the task asks for:

| Group                                                            | File                                                                    |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Dirty ticks and ticks outside the session                        | `tests/test_engine.py`, parts A and B                                 |
| Split orders in a sliding window, cooldown                       | `tests/test_engine.py`, parts H and I                                 |
| Buying at the next tick, gross and net against hand calculations | `tests/test_engine.py`, parts K and M                                 |
| Blocking news from the future                                    | `tests/test_report.py`, part news; `tests/test_verifier.py`, part W |
| Catching a changed number in an LLM draft                        | `tests/test_verifier.py`, part P; `tests/test_report.py`, part try  |

## Assumptions and limitations

**Signals and trades**

- A large print between bid and ask still raises an alert, with the side `UNKNOWN`.
- Large prints also count towards a split order.
- Only `BUY` alerts are simulated.
- Prices more than 10% away from the previous close are counted as flagged and not used.
- Every trade is sold before 13:30:00, so the one from 13:25:00 is held for less than 15 minutes.
  A tick at exactly 13:30:00 is valid but is not used to sell.
- `data/ticks.csv` must contain one trading day, sorted by time.

**Reports**

- The check compares numbers and sources. It does not understand the meaning of a sentence, so
  advice without a number can pass, although the prompt forbids it.
- It does not notice when a report leaves a number out.
- A bare `2330` in a report about 2330 is always read as the stock symbol, so the wrong price in
  "bought at 2330" is not caught.
- The LLM names the field behind each number. If it names the wrong field and copies that field's
  value, the mistake can pass, for example a selling price described as the purchase price.
- Gemini is sometimes overloaded, and the report is then a `FALLBACK`. In the last full run, 5 of 8
  requests failed with HTTP 503 and 2 of 7 reports were `VERIFIED`; in earlier runs it was 6 or 7.
- The small Ollama model `granite4:3b` does worse: 3 and 1 of 7 reports were `VERIFIED` in two runs.
- Reports are in English only.

**Running it**

- The titles of cited news come from the current `data/news.json`, not from the time of the report.
- The server does not check who connects, so the port is open on 127.0.0.1 only. Another website can
  still read `/ws/alerts` and start a replay if your browser lets it reach this computer.
- There is no button to stop a replay.
- If the server stops during a replay, open trades keep saying `Holding` until the next replay.
- If it is unclear whether a Telegram message arrived, it is marked `Failed` and not sent again.
- The dashboard shows losses in red. In Taiwan, red usually means that a price went up.
- Not tried on a Mac.
