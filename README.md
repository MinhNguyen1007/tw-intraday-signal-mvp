# Taiwan Intraday Signal Replay

This project replays one day of made-up Taiwan stock trades, raises an alert for every large or split
order, and writes a short research report for each alert, with numbers that Python has checked.

![The dashboard after a full replay: the summary with all five simulated trades, the chart of 2317 and the seven alerts](assets/dashboard.png)

What came out of the sample day. All data is simulated, and nothing here is trading advice:

- **7 alerts:** 5 buy and 2 sell.
- **All 5 simulated trades lost money:** -1.2063% net on average, of which -0.6398% is the change of
  the price and -0.5664% the costs.
- **7 of 7 reports are `VERIFIED`** in the run of this picture, where Gemini wrote them. Some
  other runs [had fewer](#another-model).

## Quick start

You need Git and Docker with Compose 2.24 or newer. An API key or a `.env` file is not needed.

```
git clone https://github.com/MinhNguyen1007/tw-intraday-signal-mvp.git
cd tw-intraday-signal-mvp
docker compose up --build
```

When the log says `Open the dashboard`, open http://127.0.0.1:8000/.

1. Choose **600x** and press **Start replay**. It takes about half a minute, or 4.5 minutes at 60x.
   **Summary** is open from the beginning and says how the simulated trades have ended so far. The
   page goes to another tab only if you click one, an alert or a mark on the chart.
2. Click an alert to see it on the chart with its net return, and to read its report. The newest
   alert is on top. A bar in **Summary** opens its alert too. The small labels in a report, `Alert`
   or `N02`, lead to the source of a sentence. **Deselect**, above the chart, gives the alert up
   again. Click a headline to read the news and to see its moment on the chart. The line above the
   chart shows the candle of what you clicked last. News from before 09:00 has no candle, so its
   line has dashes.
3. Point at a candle for its prices, at a trade for its net return, and at an underlined word for
   its meaning.
4. Turn the mouse wheel on the chart to zoom, and drag it to see another part of the day. On a
   phone, use two fingers and one. **1m** and **5m** choose the length of a candle, **Fit** shows
   the whole session, and **Latest**, which is there when the newest candle is out of sight, goes
   back to it. If the page itself scrolls, because the window is small, hold Ctrl (Mac: Cmd) while
   you turn the wheel.

On a computer all of it fits into the window, however many rows there are: the lists scroll inside
their own frames. The dashboard is in English and Vietnamese, the reports are in English only.

<details>
<summary>A report in full</summary>

<img src="assets/report.png" width="560" alt="The VERIFIED report of the alert from 09:15:10: the trade in four figures, sentences with a label for their source, and the sources in full at the end">

</details>

Instead of `docker compose up --build` you can also double-click `start.cmd` on Windows, or run
`./start.sh` on Linux or Mac: it starts the server in the background, opens the dashboard by itself
and says how to stop the server.

The result is the same every time:

| Clean ticks | Dirty ticks | Flagged ticks | Suppressed alerts | Alerts |
| ----------- | ----------- | ------------- | ----------------- | ------ |
| 2,308       | 8           | 2             | 1                 | 7      |

Without a `.env` file, every report is marked `FALLBACK`: a template that Python fills in. The
summary then says `0 / 7` and `AI not configured`. The Telegram column says `Mock`: the messages are
written to `logs/bot_alerts.jsonl`, not sent.

Ctrl+C stops the server. The results stay in a Docker volume until you delete it:

```
docker compose down -v
```

This does not delete `logs/bot_alerts.jsonl`, which grows with every replay.

If port 8000 is taken, choose another one. The link in the log then names that port:

```powershell
# Windows (PowerShell), stays set until you close the window
$env:APP_PORT = "8080"; docker compose up --build
```

```bash
# Linux, Mac
APP_PORT=8080 docker compose up --build
```

## Configuration

All settings are optional. They are in a file called `.env`, which you create once in the project
folder (on Windows in PowerShell):

```
cp .env.example .env
```

Open `.env` in a text editor, fill in the parts you want and save it. The server reads it only when
it starts, so **start the server again** after every change: press Ctrl+C in its window, then run
`docker compose up --build`, or the last command of [Run without Docker](#run-without-docker).

### Choose who writes the reports

The line `LLM_PROVIDER=` in `.env` decides:

| Value    | You need                                                                                 | Internet              | Key       | Result                                                                            |
| -------- | ---------------------------------------------------------------------------------------- | --------------------- | --------- | --------------------------------------------------------------------------------- |
| `gemini` | A Google account                                                                         | Yes                   | Yes, free | Most reports are written by the AI. The alert and its news are sent to Google     |
| `ollama` | The free program Ollama and a model, 4 GB in all on Windows. Better with a graphics card | Only for the download | No        | A small AI on your own computer. It is slower, and most reports end as a template |
| empty    | Nothing                                                                                  | No                    | No        | Python fills in a template for every report, marked `FALLBACK`                    |

With any other value the server does not start.

#### Gemini

1. Open https://aistudio.google.com/apikey and sign in with a Google account. You must be 18 or older.
2. Accept the terms. Google then creates a first key for you. If there is none, press
   **Create API key**.
3. Copy the key into `.env`, after `GOOGLE_API_KEY=`, and fill in these lines:

   ```
   LLM_PROVIDER=gemini
   GOOGLE_API_KEY=your-key
   GEMINI_MODEL=gemini-3.5-flash-lite
   ```
4. Start the server again and [check that it works](#check-that-it-works).

Keep the key to yourself: do not commit it, share it or show it in a screenshot. Git ignores
`.env`.

This model is [free of charge](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite) in
the free tier. New accounts start there, and only setting up
[billing](https://aistudio.google.com/docs/billing) changes that. In return, Google may use what
you send to improve its products. The number of requests is
[limited](https://aistudio.google.com/docs/rate-limits) per minute and per day. Google does not
publish the limits for this model, but shows [yours](https://aistudio.google.com/rate-limit) after
you sign in. The day ends at midnight Pacific time. A replay sends 7 to 14 requests, and up to 42
while Gemini is overloaded.

#### Ollama

1. Install it. Windows (2.1 GB) and Mac: download it from https://ollama.com/download and open it.
   Linux:

   ```
   curl -fsSL https://ollama.com/install.sh | sh
   ```
2. Check that it is running: http://localhost:11434 must say `Ollama is running`. If it does not,
   open the Ollama app, or run `sudo systemctl start ollama` on Linux.
3. Download a model (2.1 GB) in a new terminal window. `ollama ls` then lists it:

   ```
   ollama pull granite4:3b
   ```
4. Only on Linux with Docker: also follow [the part below](#ollama-on-linux-with-docker).
5. Fill in these lines in `.env`:

   ```
   LLM_PROVIDER=ollama
   OLLAMA_MODEL=granite4:3b
   OLLAMA_BASE_URL=
   LLM_TIMEOUT_SEC=180
   ```
6. Start the server again and [check that it works](#check-that-it-works).

Leave `OLLAMA_BASE_URL` empty, above all with Docker: inside a container, `localhost` is the
container and not your computer. `LLM_TIMEOUT_SEC` is the time for one answer in seconds. Empty
means 60, which can be too short for a slow computer.

The reports are written one after the other and go on after the replay has ended. On a laptop with
a 4 GB graphics card all seven took 4 to 5 minutes. The first answer alone took 90 seconds, because
Ollama had to load the model first. The 60 seconds of an empty `LLM_TIMEOUT_SEC` are too short there.

##### Ollama on Linux with Docker

This has not been tried. Ollama listens on 127.0.0.1 only, where a container cannot reach it. The
change below opens it to every computer in your network, unless a firewall blocks port 11434. A
firewall can also block the container.

1. Run `sudo systemctl edit ollama.service`, write these two lines between the two comments at the
   top, and save:

   ```
   [Service]
   Environment="OLLAMA_HOST=0.0.0.0:11434"
   ```
2. Run `sudo systemctl daemon-reload` and then `sudo systemctl restart ollama`.

#### Another model

Write its name after `GEMINI_MODEL=` ([all names](https://aistudio.google.com/docs/models)) or, after
`ollama pull`, after `OLLAMA_MODEL=` ([all names](https://ollama.com/library)). Only the two models
below have been measured. Another one may give more `FALLBACK` reports.

| Model                   | `VERIFIED` reports out of 7, one number for each full run                                    |
| ----------------------- | -------------------------------------------------------------------------------------------- |
| `gemini-3.5-flash-lite` | 6, 7, 2, 5, 7, 7, 6, 7 and 7. In the run with 2, five of eight requests failed with HTTP 503 |
| `granite4:3b`           | 3, 1, 2 and 3                                                                                |

#### Switch between the two

Fill in both once. After that, change only `LLM_PROVIDER` and start the server again:

```
LLM_PROVIDER=gemini

GOOGLE_API_KEY=your-key
GEMINI_MODEL=gemini-3.5-flash-lite

OLLAMA_MODEL=granite4:3b
OLLAMA_BASE_URL=

LLM_TIMEOUT_SEC=180
```

If the chosen AI fails, the report is a `FALLBACK`. The server never asks the other one instead.

#### Check that it works

1. **At the start** the log names the AI, for example
   `Reports: written by gemini, model gemini-3.5-flash-lite`. `Reports: no AI` means that
   `LLM_PROVIDER` is empty, or that something else is missing, which the same line then names. The
   key is not tested yet.
2. **One report without a replay:** run this in a second window, in the project folder. It prints
   `status=VERIFIED` and the report, or `status=FALLBACK` and what went wrong, see the table below.
   Without Docker the command is at the end of [Run without Docker](#run-without-docker).

   ```
   docker compose run --rm app python -m app.try_llm
   ```
3. **In the dashboard**, start a new replay, because old reports stay as they are. `VERIFIED` means
   that the AI wrote the report, and that its numbers and sources match the alert. `FALLBACK` means
   that Python filled in the template. Click the alert to see the reason. The log says more:

| In the log                        | Problem                                                  | What to do                                                                                                                               |
| --------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `HTTP 400`, `401` or `403`        | The key is wrong                                         | Copy it again. A new key may need a minute                                                                                               |
| `HTTP 429`                        | Too many requests, or none left for today                | Wait a minute, or until midnight Pacific time                                                                                            |
| `HTTP 500`, `502`, `503` or `504` | The AI service is overloaded or broken                   | It was already asked three times. Try again later, or start Ollama again                                                                 |
| `HTTP 404`                        | The model name is wrong, or Ollama has not downloaded it | Check the name. Ollama: run `ollama pull` with this name                                                                                 |
| `ConnectError`                    | Ollama is not running, or there is no internet           | Check the connection. Ollama: open it, leave `OLLAMA_BASE_URL` empty, and on Linux with Docker see [above](#ollama-on-linux-with-docker) |
| `NodeTimeoutError`                | No answer within `LLM_TIMEOUT_SEC`                       | Write a higher number                                                                                                                    |
| `VERIFICATION_FAILED`             | The AI made a mistake with a number or a source, twice   | The settings are fine. Try again, or try another model                                                                                   |

### Telegram

Get a token from @BotFather, press Start in the chat with your bot, and write it a
message. Then `https://api.telegram.org/bot<token>/getUpdates` shows the id of the chat. Each
replay sends one message per alert.

```
TELEGRAM_BOT_TOKEN=your-token
TELEGRAM_CHAT_ID=your-chat-id
```

### Thresholds and costs

They are in `config.json`. Start the server again after a change. If a value is missing or makes no
sense, the server does not start, and the error names the setting.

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
    engine -- clean ticks --> market[Market so far<br>Python only]
    news --> market
    market --> page
```

- **Engine** (`app/engine.py`): skips dirty ticks, detects large and split orders, applies the
  cooldown and simulates the trades. It gets one tick at a time, so it cannot see the future.
- **Market** (`app/market.py`): builds the candles of five minutes and of one, the volumes and the
  change of the price from the clean ticks up to the session time, and lists the news published by
  then. The dashboard only draws what it gets.
- **Summary** (`app/summary.py`): counts the alerts, trades and reports so far and works out the
  averages. The sentence above them is a fixed pattern, not written by an LLM.
- **Report** (`app/report.py`, LangGraph): keeps only news about the same stock that was
  published by the time of the alert, and lets the LLM write a draft.
- **Check** (`app/verifier.py`): compares the numbers in every sentence with the alert (±0.01) and
  every cited source with the allowed ones. A wrong draft is rewritten once. If that fails too, or
  the LLM does not answer, the report is a `FALLBACK` and says why. If the AI service answers with
  HTTP 500, 502, 503 or 504, the same request is sent up to two more times, after about 5 and 10
  seconds.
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

| Endpoint                        | What it does                                                                                  |
| ------------------------------- | --------------------------------------------------------------------------------------------- |
| `POST /replay/start`            | Starts a replay. Body: `{"speed": 600}`, or nothing for 60x. Answers 409 while one is running |
| `GET /alerts`                   | State of the replay, tick counts and all alerts so far                                        |
| `GET /alerts/{alert_id}/report` | The report, its `verification_status` and the cited news                                      |
| `GET /market`                   | Candles, volumes, last prices and news, only up to the session time                           |
| `WS /ws/alerts`                 | Sends every new alert and every change of a trade, report or message                          |
| `WS /ws/alerts?market=true`     | Also sends what has changed in the market, at most twice a second                             |

`GET /market?minute_candles=true` and `WS /ws/alerts?market=true&minute_candles=true` add the
candles of one minute to every symbol, as `minute_candles`. `GET /alerts?summary=true` and
`WS /ws/alerts?summary=true` add a `summary`: the counts and averages of the alerts so far. Without
these options, all of them answer as before.

```powershell
# Windows (PowerShell)
Invoke-RestMethod -Method Post http://127.0.0.1:8000/replay/start -ContentType "application/json" -Body '{"speed": 600}'
```

```bash
# Linux, Mac
curl -X POST http://127.0.0.1:8000/replay/start -H "Content-Type: application/json" -d '{"speed": 600}'
```

http://127.0.0.1:8000/docs lists the four HTTP endpoints and lets you try them. That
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

There are 1,318 Python tests, which take one to two minutes, and 637 tests of the dashboard. The
five groups that the task asks for, and the same promise for the chart and the summary:

| Group                                                            | File                                                                |
| ---------------------------------------------------------------- | ------------------------------------------------------------------- |
| Dirty ticks and ticks outside the session                        | `tests/test_engine.py`, parts A and B                               |
| Split orders in a sliding window, cooldown                       | `tests/test_engine.py`, parts H and I                               |
| Buying at the next tick, gross and net against hand calculations | `tests/test_engine.py`, parts K and M                               |
| Blocking news from the future                                    | `tests/test_report.py`, part news; `tests/test_verifier.py`, part W |
| Catching a changed number in an LLM draft                        | `tests/test_verifier.py`, part P; `tests/test_report.py`, part try  |
| No price, candle or news from the future on the dashboard        | `tests/test_market.py` and `tests/test_minutes.py`, part future     |
| Averages by hand, and no trade from the future in the summary    | `tests/test_summary.py`, parts avg and future                       |

## Assumptions and limitations

**Signals and trades**

- A large print between bid and ask still raises an alert, with the side `UNKNOWN`. Large prints
  also count towards a split order.
- Only `BUY` alerts are simulated. Every trade is sold before 13:30:00, so the one from 13:25:00
  is held for less than 15 minutes. A tick at exactly 13:30:00 is valid but is not used to sell.
- Prices more than 10% away from the previous close are counted as flagged and not used.
- `data/ticks.csv` must contain one trading day, sorted by time.
- The averages in the summary give every trade the same weight, whatever its size, and are taken
  before rounding. So the last digit of the costs, -0.5664%, is not always net minus gross as shown,
  here -1.2063% and -0.6398%. A trade that is shown as 0.0000% counts as neither won nor lost.
- One day of made-up data with five trades says nothing about how good the rules are.

**Chart and news**

- Only clean ticks count. Dirty and flagged ticks are in no candle, volume or price.
- A candle covers five minutes and starts at a full one: 09:05:00 is the first second of the second
  candle. The one exception is a tick at exactly 13:30:00, which belongs to the candle from 13:25,
  so that a day has 54 candles. Five minutes without a tick leave a gap. The same goes for the
  candles of one minute: there are up to 270, and a tick at 13:30:00 belongs to the one from 13:29.
- The chart shows between 30 minutes and the whole session, never anything before 09:00 or after
  13:30. The scale of the prices fits the part in sight.
- The change in percent compares the last price with the previous close in `data/ticks.csv`.
- Buying and selling volume follow the rule of the alerts: at the ask or above is a buy, at the bid
  or below is a sell, and between the two is unknown.
- The candles are not red and green, because Taiwan and the West use these two colors the other way
  round. A hollow candle closed above its open, a dark one below. Blue is buying, orange is selling.
  For the same reason gains and losses have no color of their own, only a plus or a minus.
- News published before 09:00 is there from the start. News from after the session never appears.
- The times on the chart are always Taiwan time, whatever the clock of your computer says.
- After a restart of the server, the chart is built again from `data/ticks.csv`. If that file or
  `data/news.json` no longer fits the last replay, there is no chart until the next one.

**Reports**

- The check compares numbers and sources, not the meaning. Advice without a number can pass,
  although the prompt forbids it, and so can a report that leaves a number out. A sentence can also
  cite the wrong news: in the last run with `granite4:3b`, two sentences in `VERIFIED` reports did.
- A bare `2330` in a report about 2330 is always read as the stock symbol, so the wrong price in
  "bought at 2330" is not caught.
- The LLM names the field behind each number. If it names the wrong field and copies that field's
  value, the mistake can pass, for example a selling price described as the purchase price.
- The number of `VERIFIED` reports changes from run to run, see [Another model](#another-model).
- The titles of cited news come from the current `data/news.json`, not from the time of the report.

**Running it**

- The server does not check who connects, so the port is open on 127.0.0.1 only. Another website can
  still read `/ws/alerts` and start a replay if your browser lets it reach this computer.
- There is no button to stop a replay. If the server stops during one, open trades keep saying
  `Holding` until the next replay.
- If it is unclear whether a Telegram message arrived, it is marked `Failed` and not sent again.
- Not tried: a Mac, a real phone, Firefox, Safari, and Ollama on Linux with Docker. Repeating a
  request after an HTTP 503 has worked with the real Gemini, and with Ollama only in the tests.

## Third-party notice

The chart is drawn with [Lightweight Charts](https://github.com/tradingview/lightweight-charts) 5.4.0,
under the Apache License 2.0. The logo next to its time axis links to TradingView, as the license
asks.

> TradingView Lightweight Charts™
> Copyright (с) 2025 TradingView, Inc. https://www.tradingview.com/

The licenses of all libraries in the built page are in `frontend/dist/licenses.md`, which the
server offers at http://127.0.0.1:8000/licenses.md.
