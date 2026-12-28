# Taiwan Intraday Signal Replay

This project replays one day of made-up Taiwan stock trades, raises an alert for every large or split
order, and writes a short research report for each alert, with numbers that Python has checked.

![The dashboard after a full replay: the summary with all five simulated trades, the chart of 2317 and the seven alerts](assets/dashboard.png)

What came out of the sample day. All data is simulated, and nothing here is trading advice:

- **7 alerts:** 5 buy and 2 sell.
- **All 5 simulated trades closed at a loss:** the average net return is -1.2063% and the average
  gross return -0.6398%. The average cost drag, net return minus gross return, is -0.5664%.
- **7 of 7 reports are `VERIFIED`** in the run of this picture, where Gemini wrote them. Some
  other runs [had fewer](#turn-on-ai-and-telegram).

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

Without a `.env` file, every report is marked `FALLBACK`, a template that Python fills in, and the
Telegram column says `Mock`.

[GUIDE.md](GUIDE.md) has the rest: [the chart](GUIDE.md#use-the-dashboard),
[another port](GUIDE.md#another-port), [running without Docker](GUIDE.md#run-without-docker) and
[the API](GUIDE.md#api).

<details>
<summary>A report in full</summary>

<img src="assets/report.png" width="560" alt="The VERIFIED report of the alert from 09:15:10: the trade in four figures, sentences with a label for their source, and the sources in full at the end">

</details>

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

- **Engine** (`app/engine.py`): reads one tick at a time, finds large and split orders and simulates
  the trades.
- **Market** (`app/market.py`): builds candles and volumes up to the session time.
- **Summary** (`app/summary.py`): counts alerts, trades and reports, and works out averages.
- **Report** (`app/report.py`): lets the LLM write a draft from the alert and the news published by
  then.
- **Check** (`app/verifier.py`): checks every number and source in the draft; after two wrong drafts,
  the report is a `FALLBACK`.
- **Replay** (`app/replay.py`): keeps reports and messages in queues, so a slow LLM holds up nothing.

### Example: the returns of one alert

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

## Turn on AI and Telegram

Both are optional. Copy `.env.example` to `.env`, fill in these lines and start the server again:

- [Gemini](GUIDE.md#gemini): `LLM_PROVIDER=gemini`, `GOOGLE_API_KEY` and `GEMINI_MODEL`
- [Ollama](GUIDE.md#ollama): `LLM_PROVIDER=ollama` and `OLLAMA_MODEL`
- [Telegram](GUIDE.md#telegram): `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`

The links explain every step, and [this table](GUIDE.md#check-that-it-works) the errors.

| Model                   | `VERIFIED` reports out of 7, one number for each full run                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| `gemini-3.5-flash-lite` | 6, 7, 2, 5, 7, 7, 6, 7, 7 and 7. In the run with 2, five of eight requests failed with HTTP 503 |
| `granite4:3b`           | 3, 1, 2 and 3                                                                                   |

## Tests

Do the setup [without Docker](GUIDE.md#run-without-docker) first. On Linux and Mac, use
`.venv/bin/python`. The dashboard has [its own tests](GUIDE.md#tests).

```
.venv\Scripts\python -m pytest
```

| Group                                                            | File                                                                |
| ---------------------------------------------------------------- | ------------------------------------------------------------------- |
| Dirty ticks and ticks outside the session                        | `tests/test_engine.py`, parts A and B                               |
| Split orders in a sliding window, cooldown                       | `tests/test_engine.py`, parts H and I                               |
| Entry at the next tick, gross and net return calculated by hand  | `tests/test_engine.py`, parts K and M                               |
| Blocking news from the future                                    | `tests/test_report.py`, part news; `tests/test_verifier.py`, part W |
| Catching a changed number in an LLM draft                        | `tests/test_verifier.py`, part P; `tests/test_report.py`, part try  |

## Assumptions and limitations

- One day of made-up data with five trades says nothing about how good the rules are.
- Only `BUY` alerts are simulated. The others get a report, but no trade.
- Prices more than 10% away from the previous close are flagged and not used.
- The check compares numbers and sources, not the meaning. The small model `granite4:3b` has cited
  the wrong news in `VERIFIED` reports.
- A bare `2330` in a report about 2330 is always read as the stock symbol, so the wrong price in
  "bought at 2330" is not caught.
- The number of `VERIFIED` reports changes from run to run.
- The server does not check who connects, so it is open on 127.0.0.1 only.
- Not tried: a Mac, a real phone, Firefox, Safari, and Ollama on Linux with Docker.

[All of them in detail](GUIDE.md#assumptions-and-limitations)

## Third-party notice

The chart is drawn with [Lightweight Charts](https://github.com/tradingview/lightweight-charts) 5.4.0,
under the Apache License 2.0. The logo next to its time axis links to TradingView, as the license
asks.

> TradingView Lightweight Charts™
> Copyright (с) 2025 TradingView, Inc. https://www.tradingview.com/

The licenses of all libraries in the built page are in `frontend/dist/licenses.md`, which the
server offers at http://127.0.0.1:8000/licenses.md.
