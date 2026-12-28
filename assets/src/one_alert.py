"""Draws assets/src/one-alert.svg, the example in README.md, from data/ticks.csv.

    .venv\\Scripts\\python assets\\src\\one_alert.py

Every price, time and return comes from the engine, which also skips the dirty ticks. After that,
render.mjs takes the picture.
"""

import sys
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from app.engine import Engine, read_rows  # noqa: E402
from app.models import load_config  # noqa: E402

SYMBOL, ALERT_TIME = "2330", "09:15:10"
FIRST, LAST = timedelta(hours=9, minutes=12), timedelta(hours=9, minutes=33, seconds=30)
LEFT, RIGHT, TOP, STEP = 72, 604, 152, 34  # the plot; STEP is the height of 5 TWD
HIGHEST, LOWEST = 1065, 1045
BARS_LEFT, ZERO = 656, 928  # the three returns


def main() -> None:
    engine = Engine(load_config(ROOT / "config.json"))
    ticks, alerts = [], {}
    for line, row in read_rows(ROOT / "data" / "ticks.csv"):
        tick = engine.cleaner.process(row, line)
        if tick is None:
            continue
        for alert in engine.process_tick(tick):
            alerts[alert["alert_id"]] = alert
        if tick.symbol == SYMBOL and FIRST <= since_midnight(tick.timestamp) <= LAST:
            ticks.append(tick)
    [alert] = [
        each
        for each in alerts.values()
        if each["symbol"] == SYMBOL and each["timestamp_tst"][11:19] == ALERT_TIME
    ]
    picture = draw(ticks, alert)
    (Path(__file__).parent / "one-alert.svg").write_text(picture, encoding="utf-8", newline="\n")


def since_midnight(moment: datetime) -> timedelta:
    return timedelta(hours=moment.hour, minutes=moment.minute, seconds=moment.second)


def x_of(moment: datetime | timedelta) -> float:
    passed = moment if isinstance(moment, timedelta) else since_midnight(moment)
    return round(LEFT + (RIGHT - LEFT) * ((passed - FIRST) / (LAST - FIRST)), 1)


def y_of(price: float) -> float:
    return round(TOP + float(HIGHEST - price) / 5 * STEP, 1)


def draw(ticks: list, alert: dict) -> str:
    signal, trade = alert["signal"], alert["simulation"]
    alert_time, entry_time, exit_time = (
        datetime.fromisoformat(text)
        for text in (alert["timestamp_tst"], trade["entry_time_tst"], trade["exit_time_tst"])
    )
    alert_x, entry_x, exit_x = x_of(alert_time), x_of(entry_time), x_of(exit_time)
    alert_y, entry_y, exit_y = (
        y_of(price) for price in (signal["last_price"], trade["entry_price"], trade["exit_price"])
    )
    minutes = alert["params"]["hold_minutes"]
    gross, net = trade["gross_return_pct"], trade["net_return_pct"]
    cost = round(net - gross, 4)

    # A price holds until the next tick, so the line has steps.
    path = f"M{x_of(ticks[0].timestamp)} {y_of(ticks[0].price)}"
    path += "".join(f"H{x_of(tick.timestamp)}V{y_of(tick.price)}" for tick in ticks[1:])
    top, bottom = TOP - 46, y_of(LOWEST) + 76
    grid = "\n".join(
        f'  <path class="grid" d="M{LEFT} {y_of(price)}H{RIGHT}"/>'
        f'<text class="soft end" x="{LEFT - 10}" y="{y_of(price) + 5}">{price:,}</text>'
        for price in range(LOWEST, HIGHEST + 5, 5)
    )
    hours = "\n".join(
        f'  <path class="axis" d="M{x_of(at)} {bottom}v5"/>'
        f'<text class="soft middle" x="{x_of(at)}" y="{bottom + 22}">09:{at.seconds // 60 % 60:02}</text>'
        for at in (timedelta(hours=9, minutes=minute) for minute in (15, 20, 25, 30))
    )

    def clock(moment: datetime) -> str:
        return f"{moment:%H:%M:%S}"

    # A loss goes from zero to the left, as on the dashboard. The costs begin where the gross
    # return ends, so the first two bars together are as long as the last one.
    def bar(y: int, name: str, note: str, value: float, start: float = 0) -> str:
        scale = (ZERO - BARS_LEFT) / abs(net)
        right, left = ZERO + start * scale, ZERO + (start + value) * scale
        kind = "bar cost" if start else "bar"
        return (
            f'  <text class="strong" x="{BARS_LEFT}" y="{y}">{name}</text>'
            f'<text class="strong end" x="{ZERO}" y="{y}">{value:.4f}%</text>\n'
            f'  <rect class="{kind}" x="{left:.1f}" y="{y + 10}" width="{right - left:.1f}" height="18"/>\n'
            f'  <text class="soft" x="{BARS_LEFT}" y="{y + 46}">{note}</text>'
        )

    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 470" width="960" height="470">
  <!-- Drawn by one_alert.py from data/ticks.csv. Change that file, not this one. -->
  <style>
    text {{ font: 15px 'Segoe UI', system-ui, sans-serif; fill: #15212e; }}
    .title {{ font-size: 18px; font-weight: 600; }}
    .strong {{ font-weight: 600; font-size: 16px; }}
    .soft {{ fill: #55636f; }}
    .middle {{ text-anchor: middle; }}
    .end {{ text-anchor: end; }}
    .grid {{ stroke: #e9eef2; }}
    .axis {{ stroke: #b3bdc7; }}
    .holding {{ fill: #e6effa; }}
    .price {{ fill: none; stroke: #8a97a4; stroke-width: 1.6; stroke-linejoin: round; }}
    .lead {{ stroke: #1b5fae; stroke-width: 1.2; }}
    .trade {{ stroke: #1b5fae; stroke-width: 2.5; }}
    .mark {{ fill: #1b5fae; stroke: #ffffff; stroke-width: 2; }}
    .mark.entry {{ fill: #ffffff; stroke: #1b5fae; stroke-width: 3; }}
    .bar {{ fill: #3d5267; }}
    .bar.cost {{ fill: #8a97a4; }}
    .why {{ fill: #f1f4f7; }}
  </style>
  <rect x=".5" y=".5" width="959" height="469" rx="10" fill="#ffffff" stroke="#d0d7de"/>

  <text class="title" x="24" y="38">Price of {SYMBOL} around the alert, in TWD</text>
  <rect class="holding" x="{entry_x}" y="{top}" width="{exit_x - entry_x:.1f}" height="{bottom - top}"/>
  <text class="middle" x="{(entry_x + exit_x) / 2:.1f}" y="{top + 22}">Holding period: {minutes} minutes</text>
{grid}
  <path class="axis" d="M{LEFT} {bottom}H{RIGHT}"/>
{hours}
  <text class="soft end" x="{LEFT - 10}" y="{bottom + 22}">TST</text>
  <path class="price" d="{path}"/>
  <path class="lead" d="M{entry_x} {entry_y}V{top - 34}M{alert_x} {alert_y}V{bottom - 12}M{exit_x} {exit_y}V{bottom - 12}"/>
  <path class="trade" d="M{entry_x} {entry_y}L{exit_x} {exit_y}"/>
  <path class="mark" d="M{alert_x} {alert_y - 8}l9 15h-18z"/>
  <circle class="mark entry" cx="{entry_x}" cy="{entry_y}" r="6"/>
  <circle class="mark" cx="{exit_x}" cy="{exit_y}" r="7"/>
  <text x="{entry_x + 10}" y="{top - 20}"><tspan class="strong">Entry {trade["entry_price"]:,}</tspan><tspan class="soft" dx="8">{clock(entry_time)}, ask price of the next tick</tspan></text>
  <text class="strong" x="{alert_x + 10}" y="{bottom - 34}">Alert {signal["last_price"]:,}</text>
  <text class="soft" x="{alert_x + 10}" y="{bottom - 14}">{clock(alert_time)}</text>
  <text class="strong end" x="{exit_x - 10}" y="{bottom - 34}">Exit {trade["exit_price"]:,}</text>
  <text class="soft end" x="{exit_x - 10}" y="{bottom - 14}">{clock(exit_time)}, first bid price after {minutes} minutes</text>

  <text class="title" x="{BARS_LEFT}" y="38">Return of the simulated trade</text>
{bar(100, "Gross return", "price change only", gross)}
{bar(196, "Cost drag", "commission, tax and slippage", cost, gross)}
{bar(292, "Net return", "after costs", net)}

  <rect class="why" x="24" y="410" width="912" height="40" rx="6"/>
  <text class="middle" x="480" y="435">The alert is known only after its own trade, so the earliest entry is the next tick.</text>
</svg>
"""


if __name__ == "__main__":
    main()
