# <img src="assets/logo.svg" width="34" alt="Logo: a candlestick inside a replay arrow"> Taiwan Intraday Signal Replay

Replays one simulated Taiwan trading day, detects large and split orders, and writes AI reports with verified numbers.

Every buy alert is followed by a simulated trade, with its return before and after costs. Built with
Python, FastAPI, LangGraph, SQLite, React and Docker.

**[Watch the demo video](https://youtu.be/n_riFFLji_E)** (4 min 36 s): the dashboard in action, the results, and how each number is checked.

<a href="https://youtu.be/n_riFFLji_E"><img src="assets/demo-video.png" width="640" alt="Demo video: the dashboard during a replay, with a play button"></a>

![The dashboard after a full replay: the summary with all five simulated trades, the chart of 2317 and the seven alerts](assets/dashboard.png)

Results for the sample day (simulated data, not trading advice):

- **7 alerts:** 5 buy and 2 sell.
- **All 5 simulated trades closed at a loss:** the average net return is -1.2063% and the average
  gross return -0.6398%. The average cost drag, net return minus gross return, is -0.5664%.
- **7 of 7 reports are `VERIFIED`** in the run shown above, written by Gemini. This number
  [varies from run to run](#enable-ai-and-telegram); the alerts and returns do not.

## Quick start

You need Git and Docker with Compose 2.24 or newer, but no API key.

```
git clone https://github.com/MinhNguyen1007/tw-intraday-signal-mvp.git
cd tw-intraday-signal-mvp
docker compose up --build
```

When the log says `Open the dashboard`, open http://127.0.0.1:8000/.

1. Choose **600x** and press **Start replay**. It takes about half a minute.
2. Watch **Summary**: it says how the simulated trades ended.
3. Click an alert to read its report.

`start.cmd` (Windows) and `./start.sh` (Linux, Mac) do the same and open the page by themselves.

Without a `.env` file, every report is marked `FALLBACK`, a report that Python writes from a
template, and the Telegram column says `Mock`.

[GUIDE.md](GUIDE.md) covers the details: [the chart](GUIDE.md#use-the-dashboard),
[another port](GUIDE.md#another-port), [running without Docker](GUIDE.md#run-without-docker) and
[the API](GUIDE.md#api).

<details>
<summary>Full sample report</summary>

<img src="assets/report.png" width="560" alt="The VERIFIED report of the alert from 09:15:10: the trade in four figures, sentences with a label for their source, and the sources in full at the end">

</details>

## How it works

![Diagram: the signal engine turns ticks into alerts. An alert goes to Telegram, the dashboard and the LangGraph workflow, where only the node draft is done by the AI. Its reports are VERIFIED or FALLBACK](assets/workflow.png)

- **Engine** (`app/engine.py`): reads one tick at a time, finds large and split orders and simulates
  the trades.
- **Market** (`app/market.py`): builds candles and volumes up to the session time.
- **Summary** (`app/summary.py`): counts alerts, trades and reports, and calculates the averages.
- **Report** (`app/report.py`): a LangGraph workflow with the nodes `input`, `news_filter`, `draft`,
  `verify` and `fallback`. It keeps only news published by the time of the alert, and lets the LLM
  write a draft.
- **Check** (`app/verifier.py`): compares every number and source in the draft with the alert data. A
  wrong draft is rewritten once. If that fails too, the report is a `FALLBACK`.
- **Replay** (`app/replay.py`): keeps reports and messages in queues, so a slow LLM never delays the
  replay.

### Example: the returns of one alert

![Chart of 2330: alert at 1,055, entry at 1,060, exit at 1,050 after 15 minutes. Three bars: gross return -0.9434%, cost drag -0.5647%, net return -1.5081%](assets/one-alert.png)

At 09:15:10, 1,500 shares of 2330 are bought at 1,055. That is 1,582,500 TWD, above the threshold
of 1,000,000, so it is a large print.

- **Entry** at the ask of the next tick, 09:15:12: 1,060.
- **Exit** at the bid of the first tick once the holding period of 15 minutes is over, 09:30:22: 1,050.
- **Costs** from `config.json`: slippage 5 bps = 0.0005, commission 0.001425 × 0.6 = 0.000855 on
  each side, sell tax 0.003.

```
gross return = exit / entry - 1
             = 1050 / 1060 - 1                          = -0.9434%

paid         = entry × (1 + slippage) × (1 + commission)
             = 1060 × 1.0005 × 1.000855                 = 1061.4368
received     = exit × (1 - slippage) × (1 - commission - tax)
             = 1050 × 0.9995 × 0.996145                 = 1045.4293
net return   = received / paid - 1
             = 1045.4293 / 1061.4368 - 1                = -1.5081%
```

## Enable AI and Telegram

Both are optional. Copy `.env.example` to `.env`, fill in these lines and start the server again:

- [Gemini](GUIDE.md#gemini): `LLM_PROVIDER=gemini`, `GOOGLE_API_KEY` and `GEMINI_MODEL`
- [Ollama](GUIDE.md#ollama): `LLM_PROVIDER=ollama` and `OLLAMA_MODEL`
- [Telegram](GUIDE.md#telegram): `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`

The links explain every step. If something fails, see
[Check that it works](GUIDE.md#check-that-it-works).

| Model                   | `VERIFIED` reports out of 7, one number for each full run                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| `gemini-3.5-flash-lite` | 6, 7, 2, 5, 7, 7, 6, 7, 7, 7 and 7. In the run with 2, five of eight requests failed with HTTP 503 |
| `granite4:3b`           | 3, 1, 2 and 3                                                                                      |

The bot sent this message for the alert at 09:15:10, the same alert as in the example above:

<img src="assets/telegram.png" width="360" alt="Telegram message from the bot: 2330 BUY, Large print, 1,500 shares, last price 1,055 TWD, notional 1,582,500 TWD, 2026-12-23 09:15:10 TST, 08:15:10 ICT, the alert ID, and the note Simulated data, Not trading advice">

## Tests

Do the setup [without Docker](GUIDE.md#run-without-docker) first. On Linux and Mac, use
`.venv/bin/python`. The dashboard has [its own tests](GUIDE.md#tests).

```
.venv\Scripts\python -m pytest
```

| Group                                                           | File                                             |
| --------------------------------------------------------------- | ------------------------------------------------ |
| Dirty tick and out-of-hours filtering                           | `tests/test_engine.py`                           |
| Sliding-window split-order detection and cooldown deduplication | `tests/test_engine.py`                           |
| Next-tick execution and gross/net return math                   | `tests/test_engine.py`                           |
| Future-news look-ahead blocking                                 | `tests/test_report.py`, `tests/test_verifier.py` |
| Verification gate catching an altered LLM number                | `tests/test_verifier.py`, `tests/test_report.py` |

## Assumptions and limitations

- Five trades on one day of simulated data are too small a sample to judge the strategy.
- Only `BUY` alerts are simulated. The others get a report, but no trade.
- Prices more than 10% away from the previous close are flagged and not used.
- The check compares numbers and sources, not the meaning. The small model `granite4:3b` has cited
  the wrong news in `VERIFIED` reports.
- A bare `2330` in a report about 2330 is always read as the stock symbol, so the wrong price in
  "bought at 2330" is not caught.
- The number of `VERIFIED` reports changes from run to run.
- The server does not check who connects, so it is open on 127.0.0.1 only.
- Not tested on a Mac, a real phone, Firefox or Safari, or with Ollama on Linux with Docker.

[Full list](GUIDE.md#assumptions-and-limitations)

## License and third-party notice

This repository has no open-source license.

The chart is drawn with [Lightweight Charts](https://github.com/tradingview/lightweight-charts) 5.4.0,
under the Apache License 2.0. The logo next to its time axis links to TradingView, as the license
asks.

> TradingView Lightweight Charts™
> Copyright (с) 2025 TradingView, Inc. https://www.tradingview.com/

The licenses of all libraries in the built page are in `frontend/dist/licenses.md`, which the
server offers at http://127.0.0.1:8000/licenses.md.
