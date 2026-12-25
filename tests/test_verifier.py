"""Tests for app/verifier.py, the gate every report must pass (R23, R25).

Default alert: the 2330 large print at 09:15:10, 1055 * 1500 = 1,582,500 TWD,
gross -0.9434 %, net -1.5081 %. A report is a list of claims. Each claim has a
text, the alert fields its numbers come from (in reading order) and its sources.

Groups P-Q: numbers.  T: numbers in words.  U: symbol, IDs and times.
V: declared fields.   W: citations.         X: the final Markdown.
Y: the list of problems.  Z: the seven alerts of the sample day.
"""

import json
from copy import deepcopy
from datetime import datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pytest

from app.engine import read_rows
from app.verifier import verify_report

DATA = Path(__file__).resolve().parent.parent / "data"

ALERT_ID = "2330-20261223T091510-LARGE-BUY-133"
ALERT = {
    "alert_id": ALERT_ID,
    "symbol": "2330",
    "side": "BUY_AGGRESSIVE",
    "rule_type": "LARGE_PRINT",
    "timestamp_tst": "2026-12-23T09:15:10+08:00",
    "signal": {
        "last_price": 1055,
        "volume_shares": 1500,
        "notional_twd": 1582500,
        "print_count": 1,
    },
    "simulation": {
        "status": "CLOSED",
        "entry_time_tst": "2026-12-23T09:15:12+08:00",
        "entry_price": 1060,
        "exit_time_tst": "2026-12-23T09:30:22+08:00",
        "exit_price": 1050,
        "exit_reason": "HOLD_ELAPSED",
        "gross_return_pct": -0.9434,
        "net_return_pct": -1.5081,
    },
    "params": {
        "notional_threshold_twd": 1000000,
        "split_window_sec": 10,
        "split_min_prints": 3,
        "split_total_twd": 1500000,
        "alert_cooldown_sec": 30,
        "hold_minutes": 15,
        "commission_rate": 0.001425,
        "commission_discount": 0.6,
        "sell_tax_rate": 0.003,
        "slippage_bps": 5,
        "price_limit_pct": 0.1,
    },
}

PRICE = "signal.last_price"
SHARES = "signal.volume_shares"
NOTIONAL = "signal.notional_twd"
PRINTS = "signal.print_count"
ALERT_TIME = "timestamp_tst"
ENTRY_TIME = "simulation.entry_time_tst"
ENTRY_PRICE = "simulation.entry_price"
EXIT_TIME = "simulation.exit_time_tst"
EXIT_PRICE = "simulation.exit_price"
GROSS = "simulation.gross_return_pct"
NET = "simulation.net_return_pct"


def news_item(id, timestamp, symbol):
    return {
        "id": id,
        "timestamp_tst": timestamp,
        "symbol": symbol,
        "language": "en",
        "headline": f"Secret headline of {id}",
        "body": "Buyers added 500 lots.",
    }


NEWS = [
    news_item("N01", "2026-12-23T08:45:00+08:00", "2330"),
    news_item("N03", "2026-12-23T09:15:10+08:00", "2330"),  # same second as the alert
    news_item("N04", "2026-12-23T09:18:00+08:00", "2330"),  # after the alert
    news_item("N07", "2026-12-23T08:50:00+08:00", "2317"),  # another company
]


def claim(text, *fields, cite=(ALERT_ID,)):
    return {"text": text, "fields": list(fields), "citations": list(cite)}


def markdown_of(claims, alert=ALERT):
    """The final note, written the way the gate expects it: one line per claim."""
    lines = [f"- {c['text']} [{', '.join(c['citations'])}]" for c in claims]
    return "\n".join(
        [
            f"# Research note {alert['alert_id']}",
            "",
            *lines,
            "",
            "Internal simulated research note, not trading advice.",
        ]
    )


def check(*claims, markdown=None, alert=ALERT, news=NEWS):
    """Return the code of every problem found. An empty list means the report passed."""
    claims = list(claims)
    if markdown is None:
        markdown = markdown_of(claims, alert)
    return [problem.code for problem in verify_report(claims, markdown, alert, news)]


def alert_with(section, **values):
    alert = deepcopy(ALERT)
    alert[section].update(values)
    return alert


def test_a_correct_report_passes():
    claims = [
        claim("Bought 1,500 shares at 1055, worth 1,582,500 TWD.", SHARES, PRICE, NOTIONAL),
        claim("Entered at 09:15:12 for 1060.", ENTRY_TIME, ENTRY_PRICE),
        claim("Left at 09:30:22 for 1050.", EXIT_TIME, EXIT_PRICE),
        claim("Gross return was -0.9434% and net return was -1.5081%.", GROSS, NET),
        claim("Sector news was supportive.", cite=["N03"]),
    ]

    assert check(*claims) == []


# --- P. Tolerance and sign ------------------------------------------------


@pytest.mark.parametrize(
    ("text", "field"),
    [
        ("Traded 1,501 shares.", SHARES),
        ("The price was 1056.", PRICE),
        ("Worth 1,582,501 TWD.", NOTIONAL),
        ("Bought at 1061.", ENTRY_PRICE),
        ("Sold at 1049.", EXIT_PRICE),
        ("Gross return was -0.9834%.", GROSS),
        ("Net return was -1.5281%.", NET),
        ("Held for 16 minutes.", "params.hold_minutes"),
    ],
)
def test_p1_any_changed_number_is_caught(text, field):
    assert check(claim(text, field)) == ["WRONG_VALUE"]


@pytest.mark.parametrize(
    ("written", "expected"),
    [
        ("1060.01", []),  # 1060.01 - 1060 = 0.01, exactly the tolerance
        ("1059.99", []),
        ("1060.011", ["WRONG_VALUE"]),  # 0.011
        ("1059.989", ["WRONG_VALUE"]),
    ],
)
def test_p2_tolerance_edge_on_a_price(written, expected):
    assert check(claim(f"Bought at {written}.", ENTRY_PRICE)) == expected


@pytest.mark.parametrize(
    ("written", "expected"),
    [
        # As a float, 1.5181 - 1.5081 is 0.010000000000000009, which is more than
        # 0.01. Only Decimal gets this edge right.
        ("-1.5181%", []),
        ("-1.4981%", []),
        ("-1.51%", []),  # 0.0019 away
        ("-1.5182%", ["WRONG_VALUE"]),  # 0.0101
        ("-1.4980%", ["WRONG_VALUE"]),
        ("-1.5%", []),  # 0.0081
        ("-1.6%", ["WRONG_VALUE"]),
        ("-2%", ["WRONG_VALUE"]),
    ],
)
def test_p2_tolerance_edge_on_a_return(written, expected):
    assert check(claim(f"Net return was {written}.", NET)) == expected


@pytest.mark.parametrize(
    "text",
    [
        "Net return was 1.5081%.",
        "The trade lost 1.5081% after costs.",
        "Net return was +1.5081%.",
        "Net return was minus 1.5081%.",
        "Net return was (1.5081%).",
        "Net return - 1.5081%.",  # a dash between two words is not a sign
        "Net-1.5081%.",  # neither is a hyphen after a word
    ],
)
def test_p3_missing_minus_sign_is_caught(text):
    assert check(claim(text, NET)) == ["WRONG_VALUE"]


def test_p3_extra_minus_sign_is_caught():
    assert check(claim("Bought at -1060.", ENTRY_PRICE)) == ["WRONG_VALUE"]
    assert check(claim("Bought at -NT$1,060.", ENTRY_PRICE)) == ["WRONG_VALUE"]


@pytest.mark.parametrize("sign", ["minus ", "negative ", "\u8ca0", "\u00b1"])
def test_p3_a_sign_that_is_not_a_minus_character_is_caught(sign):
    # Like a number in words: it cannot be checked, so it never counts as correct.
    assert check(claim(f"Bought at {sign}1060.", ENTRY_PRICE)) == ["WRONG_VALUE"]
    assert check(claim(f"Net return was {sign}1.5081%.", NET)) == ["WRONG_VALUE"]


@pytest.mark.parametrize(
    "minus",
    [
        "-",
        "\u2212",  # minus sign
        "\u2010",  # hyphen
        "\u2011",  # non-breaking hyphen
        "\u2012",  # figure dash
        "\u2013",  # en dash
        "\u2014",  # em dash
        "\uff0d",  # full-width hyphen
        "\ufe63",  # small hyphen
    ],
)
def test_p4_every_minus_character_is_the_same_minus(minus):
    assert check(claim(f"Net return was {minus}1.5081%.", NET)) == []
    assert check(claim(f"Bought at {minus}1060.", ENTRY_PRICE)) == ["WRONG_VALUE"]


def test_p5_sign_is_checked_even_inside_the_tolerance():
    # 0.004 and -0.004 are only 0.008 apart, but a gain is not a loss.
    alert = alert_with("simulation", net_return_pct=-0.004)

    assert check(claim("Net return was -0.004%.", NET), alert=alert) == []
    assert check(claim("Net return was 0.004%.", NET), alert=alert) == ["WRONG_VALUE"]
    assert check(claim("Net return was 0.00%.", NET), alert=alert) == []


# --- Q. Ways of writing the same number -----------------------------------


@pytest.mark.parametrize(
    "written",
    [
        "1,582,500",
        "1582500",
        "1582500.00",
        "NT$1,582,500",
        "TWD 1,582,500",
        "1.5825M",  # 1.5825 * 1,000,000
        "1.5825 million",
        "1,582.5K",  # 1,582.5 * 1,000
        "0.0015825 billion",
        "0.015825\u5104",  # 0.015825 * 100,000,000
        "158.25\u842c",  # 158.25 * 10,000
        "158.25 \u4e07",  # the simplified character
        "1.5825\u767e\u842c",  # 1.5825 * 100 * 10,000
    ],
)
def test_q1_same_amount_in_another_unit_passes(written):
    assert check(claim(f"Worth {written} in total.", NOTIONAL)) == []


@pytest.mark.parametrize(
    "written",
    [
        "1.58M",  # 1,580,000 is 2,500 short
        "1.58 million",
        "158\u842c",
        "1.5825",  # the unit is gone
        "1.5825K",
        "1.5825B",
        "15,825,00",  # broken grouping is not guessed
        "1 582 500",
        "1.582.500",
        "1.5825e6",
    ],
)
def test_q2_rounded_or_unreadable_amount_fails(written):
    assert "WRONG_VALUE" in check(claim(f"Worth {written} in total.", NOTIONAL))


@pytest.mark.parametrize(
    ("written", "expected"),
    [
        ("\uff11\uff10\uff15\uff15", []),  # 1055
        ("\uff11\uff0c\uff10\uff15\uff15", []),  # 1,055
        ("\uff11\uff10\uff15\uff16", ["WRONG_VALUE"]),  # 1056
        ("\uff11\uff15\uff18\u842c", ["WRONG_VALUE"]),
    ],
)
def test_q3_full_width_digits_are_ordinary_digits(written, expected):
    assert check(claim(f"The price was {written}.", PRICE)) == expected


def test_q3_full_width_percentage():
    # -1.5081% written only with full-width characters
    written = "\uff0d\uff11\uff0e\uff15\uff10\uff18\uff11\uff05"

    assert check(claim(f"Net return was {written}.", NET)) == []


def test_q4_invisible_characters_do_not_hide_a_number():
    # A reader sees 1055 and "three"; so must the gate.
    assert check(claim("The price was 1\u200b055.", PRICE)) == []
    assert check(claim("There were th\u200bree prints.")) == ["NUMBER_IN_WORDS"]


def test_q4_special_number_characters_are_numbers_of_their_own():
    # A small raised 2 next to 1060 must not be read as 10602.
    alert = alert_with("signal", volume_shares=10602)
    assert check(claim("Traded 1060\u00b2 shares.", SHARES), alert=alert) != []

    for symbol in ("\u00bd", "\u2776", "\u2167"):  # one half, a circled 1, a Roman 8
        assert check(claim(f"Up {symbol} today.")) == ["NUMBER_WITHOUT_FIELD"]


@pytest.mark.parametrize(
    ("text", "field"),
    [
        ("Net return was **-1.5081%**.", NET),
        ("Net return was -**1.5081**%.", NET),
        ("Bought at `1060`.", ENTRY_PRICE),
        ("Bought at _1060_.", ENTRY_PRICE),
        ("Worth **1.5825**M.", NOTIONAL),
    ],
)
def test_q4_bold_or_italic_does_not_change_a_correct_number(text, field):
    assert check(claim(text, field)) == []


@pytest.mark.parametrize(
    "written",
    [
        "1060**M**",  # shown as 1060M, which is 1,060,000,000
        "1060 **M**",
        "1060 _M_",
        "**1060**\u842c",
        "-**1060**",  # shown as -1060
        "-_1060_",
        "10*60",  # a product, not 1060
        "10**60",
    ],
)
def test_q4_bold_or_italic_cannot_hide_a_wrong_number(written):
    assert "WRONG_VALUE" in check(claim(f"Bought at {written}.", ENTRY_PRICE))


@pytest.mark.parametrize(
    ("text", "field"),
    [
        # The config stores 0.003, a reader sees 0.3 %. Both are the same rate.
        ("Sell tax was 0.3%.", "params.sell_tax_rate"),
        ("Sell tax was 0.003.", "params.sell_tax_rate"),
        ("Commission was 0.1425%.", "params.commission_rate"),
        ("The discount factor was 0.6.", "params.commission_discount"),
        ("The daily limit was 10%.", "params.price_limit_pct"),
        ("Slippage was 5 bps.", "params.slippage_bps"),
        ("Slippage was 5 basis points.", "params.slippage_bps"),
        ("A 15-minute hold.", "params.hold_minutes"),
        ("Held for 15 min.", "params.hold_minutes"),
        ("A 10-second window.", "params.split_window_sec"),
        ("Net return was -1.5081 percent.", NET),
    ],
)
def test_q5_rates_and_units_that_match(text, field):
    assert check(claim(text, field)) == []


@pytest.mark.parametrize(
    ("text", "field"),
    [
        # All of these are less than 0.01 away from 0.003 if the percent sign is
        # ignored, so rates are compared in percent.
        ("Sell tax was 0.4%.", "params.sell_tax_rate"),
        ("Sell tax was 0.004.", "params.sell_tax_rate"),
        ("Sell tax was 0.", "params.sell_tax_rate"),
        ("Commission was 0.2%.", "params.commission_rate"),
        # Right digits, wrong unit.
        ("Slippage was 5%.", "params.slippage_bps"),
        ("Held for 15 seconds.", "params.hold_minutes"),
        ("Held for 15 hours.", "params.hold_minutes"),
        ("Held for 15 days.", "params.hold_minutes"),
        ("Traded 1,500 lots.", SHARES),  # 1 lot = 1000 shares: 1000 times too much
        ("Traded 1,500 board lots.", SHARES),
        ("Traded 1,500 \u5f35.", SHARES),
        ("The price was 1055%.", PRICE),
        ("The price was 1055 percentage points.", PRICE),
        ("The price was 1055 USD.", PRICE),
        ("Net return was -1.5081 TWD.", NET),
        ("Net return was -1.5081 bps.", NET),
        ("Net return was -1.5081\u2030.", NET),
    ],
)
def test_q6_wrong_rate_or_wrong_unit_is_caught(text, field):
    assert check(claim(text, field)) == ["WRONG_VALUE"]


# --- T. Numbers in words --------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "There were three prints.",
        "Three prints came in.",
        "One print triggered the alert.",
        "Held for twenty-five minutes.",
        "Worth over a million.",
        "Volume was twice the usual.",
        "The price fell by half.",
        "Volume doubled.",
        "Volume rose threefold.",
        "\u5171\u6709\u4e09\u7b46\u6210\u4ea4\u3002",  # "three prints in total"
        "\u6301\u6709\u5341\u4e94\u5206\u9418\u3002",  # "held for fifteen minutes"
        "\u5169\u7b46\u8cb7\u55ae\u3002",  # "two buy orders"
    ],
)
def test_t1_number_in_words_is_caught(text):
    assert check(claim(text)) == ["NUMBER_IN_WORDS"]


@pytest.mark.parametrize(
    "text",
    [
        "Someone often trades here, and none of it is unusual.",
        "Anyone can weigh the tone of the freight news.",
        "Tension over an onerous tender eased among tenants.",
        "No one expected it to be done in seconds.",
        "It was often written that the stone was heightened.",
        "\u4e00\u822c\u6295\u8cc7\u4eba\u8207\u4e09\u5927\u6cd5\u4eba\u3002",  # ordinary words
        "\u55ae\u4e00\u5238\u5546\u9032\u4e00\u6b65\u8cb7\u8d85\u3002",
    ],
)
def test_t2_words_that_only_contain_a_number_word_pass(text):
    assert check(claim(text)) == []


# --- U. Symbol, IDs and times ---------------------------------------------


@pytest.mark.parametrize("name", ["2330", "2330.TW", "symbol 2330", "\uff12\uff13\uff13\uff10"])
def test_u1_the_symbol_of_the_alert_needs_no_field(name):
    assert check(claim(f"Buyers were active in {name}.")) == []


@pytest.mark.parametrize("name", ["2317", "2331", "23300", "2,330", "2330.5", "-2330", "2330 TWD"])
def test_u2_any_other_symbol_or_a_similar_number_is_caught(name):
    assert check(claim(f"Buyers were active in {name}.")) == ["NUMBER_WITHOUT_FIELD"]


def test_u2_a_price_replaced_by_the_symbol_is_caught():
    assert check(claim("Bought at 2330.", ENTRY_PRICE)) == ["FIELD_WITHOUT_NUMBER"]


def test_u3_the_exact_alert_id_may_appear_in_the_text():
    assert check(claim(f"Alert {ALERT_ID} was a large print.")) == []


@pytest.mark.parametrize(
    "wrong_id",
    [
        "2330-20261223T091510-LARGE-BUY-134",  # another line
        "2330-20261223T091511-LARGE-BUY-133",  # another second
        "2317-20261223T091510-LARGE-BUY-133",  # another symbol
        "2330-20261223T091510-SPLIT-BUY-133",  # another rule
        "2330-20261223T091510-LARGE-BUY-1330",
    ],
)
def test_u4_an_alert_id_must_match_as_a_whole(wrong_id):
    assert check(claim(f"Alert {wrong_id} was a large print.")) == ["UNKNOWN_SOURCE"]
    assert check(claim("It was a large print.", cite=[wrong_id])) == ["UNKNOWN_SOURCE"]


def test_u4_part_of_an_id_or_a_longer_id_is_not_that_id():
    assert check(claim("Alert 2330-20261223T091510-LARGE-BUY was large.")) != []
    assert check(claim(f"Alert {ALERT_ID}-A was large.")) != []
    assert check(claim("As N03-A reported, demand was strong.")) != []


@pytest.mark.parametrize(
    "written",
    [
        "09:15:10",
        "09:15:10 TST",
        "09:15:10 (UTC+8)",
        "09:15:10 TST (UTC+8)",
        "2026-12-23T09:15:10+08:00",
        "2026-12-23 09:15:10",
        "2026-12-23 at 09:15:10",
        "2026-12-23, 09:15:10",
        "2026-12-23",
        "\uff10\uff19\uff1a\uff11\uff15\uff1a\uff11\uff10",  # full-width 09:15:10
    ],
)
def test_u5_the_exact_moment_passes(written):
    assert check(claim(f"The alert came at {written}.", ALERT_TIME)) == []


@pytest.mark.parametrize(
    "written",
    [
        "09:15:11",
        "09:16:10",
        "10:15:10",
        "09:15",  # cut short, like 1.58M
        "9:15",
        "09:15:10.5",
        "09:15:10 ICT",  # right digits, one hour off
        "09:15:10 UTC",
        "09:15:10 (UTC+7)",
        "09:15:10 PM",
        "08:15:10 ICT",  # the same moment, but not as the JSON writes it
        "2026-12-23T09:15:10+07:00",
        "2026-12-23T09:15:10Z",
        "2026-12-24 09:15:10",
        "2026-12-24",
        "2025-12-23T09:15:10+08:00",
    ],
)
def test_u6_a_wrong_or_shortened_moment_is_caught(written):
    assert check(claim(f"The alert came at {written}.", ALERT_TIME)) == ["WRONG_VALUE"]


def test_u7_a_time_is_never_split_into_three_numbers():
    # 9, 15 and 10 are all real numbers of this alert, but 09:15:10 is one moment.
    fields = ["params.hold_minutes", "params.split_window_sec"]

    assert check(claim("Seen at 15:10.", *fields)) == ["WRONG_VALUE", "FIELD_WITHOUT_NUMBER"]


def test_u7_two_times_in_a_range():
    good = claim("Held from 09:15:12-09:30:22.", ENTRY_TIME, EXIT_TIME)
    swapped = claim("Held from 09:30:22-09:15:12.", ENTRY_TIME, EXIT_TIME)

    assert check(good) == []
    assert check(swapped) == ["WRONG_VALUE", "WRONG_VALUE"]


# --- V. Declared fields ---------------------------------------------------


def test_v1_swapped_gross_and_net_are_caught():
    # Both numbers exist in the alert, but not under that name.
    assert check(claim("Net return was -0.9434%.", NET)) == ["WRONG_VALUE"]
    assert check(claim("Gross return was -1.5081%.", GROSS)) == ["WRONG_VALUE"]


def test_v1_swapped_inside_one_sentence_is_caught():
    text = "Gross return was -1.5081% and net return was -0.9434%."

    assert check(claim(text, GROSS, NET)) == ["WRONG_VALUE", "WRONG_VALUE"]


def test_v2_number_without_a_declared_field_is_caught():
    assert check(claim("Bought at 1060.")) == ["NUMBER_WITHOUT_FIELD"]
    # The second number is real too, but nobody said where it comes from.
    text = "Bought at 1060 and sold at 1050."
    assert check(claim(text, ENTRY_PRICE)) == ["NUMBER_WITHOUT_FIELD"]


def test_v3_number_found_only_in_the_news_is_caught():
    # "500 lots" is in the body of N03. The alert knows nothing about it.
    assert check(claim("Buyers added 500 lots.", cite=["N03"])) == ["NUMBER_WITHOUT_FIELD"]
    assert check(claim("Buyers added 500 lots.", SHARES)) == ["WRONG_VALUE"]


@pytest.mark.parametrize(
    "field",
    ["simulation.profit", "net_return_pct", "signal.price", "simulation", "", "SIGNAL.LAST_PRICE"],
)
def test_v4_field_that_does_not_exist_is_caught(field):
    assert check(claim("The value was 1055.", field)) == ["UNKNOWN_FIELD"]


def test_v5_empty_field_is_caught():
    # A sell alert is not simulated, so it has no return to report.
    alert = alert_with("simulation", status="NOT_SIMULATED", net_return_pct=None)

    assert check(claim("Net return was 0%.", NET), alert=alert) == ["EMPTY_FIELD"]
    assert check(claim("There was no net return.", NET), alert=alert) == ["EMPTY_FIELD"]


def test_v6_declared_field_that_is_not_used_is_caught():
    assert check(claim("The return was negative.", NET)) == ["FIELD_WITHOUT_NUMBER"]


def test_v7_text_fields_do_not_need_a_number():
    text = "An aggressive buy, a large print, traded 1,500 shares."

    assert check(claim(text, "side", "rule_type", SHARES, "simulation.exit_reason")) == []


@pytest.mark.parametrize(
    ("text", "fields"),
    [
        # The number is the gross return and the field says so too. Only the word is
        # wrong, so comparing numbers cannot catch it.
        ("Net return was -0.9434%.", [GROSS]),
        ("Gross return was -1.5081%.", [NET]),
        ("NET return was -0.9434%.", [GROSS]),
        ("**Net** return was -0.9434%.", [GROSS]),
        ("Net -0.9434%, gross -1.5081%.", [GROSS, NET]),
        ("The return was -0.9434% net and -1.5081% gross.", [GROSS, NET]),
        # One of the two numbers has no name, or the wrong one.
        ("Net return was -0.9434%, then -1.5081%.", [GROSS, NET]),
        ("Gross -0.9434%, gross -1.5081%.", [GROSS, NET]),
        # Which of the two words belongs to the number? The gate does not guess.
        ("Net of costs, gross return was -0.9434%.", [GROSS]),
    ],
)
def test_v8_the_word_gross_or_net_must_match_the_declared_field(text, fields):
    assert check(claim(text, *fields)) == ["WRONG_LABEL"]


@pytest.mark.parametrize(
    ("text", "fields"),
    [
        ("Gross -0.9434%, net -1.5081%.", [GROSS, NET]),
        ("Net -1.5081%, gross -0.9434%.", [NET, GROSS]),
        ("The gross/net returns were -0.9434% / -1.5081%.", [GROSS, NET]),
        ("Sold at 1050 for a net return of -1.5081%.", [EXIT_PRICE, NET]),
        # Longer words that only contain "net" or "gross".
        ("Internet and network shares fell; net return was -1.5081%.", [NET]),
        # No such word at all: nothing in the sentence contradicts the field.
        ("The return was -1.5081%.", [NET]),
    ],
)
def test_v9_matching_words_pass(text, fields):
    assert check(claim(text, *fields)) == []


def test_v9_the_words_are_free_when_neither_return_is_declared():
    # "Net buying" is an ordinary phrase in market news.
    assert check(claim("Funds reported net buying and gross inflows.", cite=["N03"])) == []
    assert check(claim("Net buying lifted the last price to 1055.", PRICE)) == []


def test_v8_the_reason_tells_the_writer_what_to_change():
    claims = [claim("Net return was -0.9434%.", GROSS)]

    (problem,) = verify_report(claims, markdown_of(claims), ALERT, NEWS)

    assert problem.claim == 1
    assert '"net"' in problem.message
    assert GROSS in problem.message


# --- W. Citations ---------------------------------------------------------


def test_w1_claim_without_a_citation_is_caught():
    assert check(claim("Demand looked strong.", cite=[])) == ["NO_CITATION"]


def test_w2_empty_report_is_caught():
    assert check() == ["EMPTY_REPORT"]
    assert check(markdown="") == ["EMPTY_REPORT"]


@pytest.mark.parametrize("text", ["", "   ", "\n"])
def test_w2_empty_claim_is_caught(text):
    assert "EMPTY_CLAIM" in check(claim(text))


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("N01", []),
        ("N03", []),  # published in the same second as the alert
        ("N04", ["FUTURE_NEWS"]),
        ("N07", ["OTHER_SYMBOL_NEWS"]),
        ("N99", ["UNKNOWN_SOURCE"]),
        ("n01", ["UNKNOWN_SOURCE"]),
        ("N0", ["UNKNOWN_SOURCE"]),
        ("", ["UNKNOWN_SOURCE"]),
    ],
)
def test_w3_only_existing_past_news_of_the_same_symbol_can_be_cited(source, expected):
    assert check(claim("The news was supportive.", cite=[source])) == expected
    # One good source does not make up for a bad one.
    assert check(claim("The news was supportive.", cite=[ALERT_ID, source])) == expected


@pytest.mark.parametrize(
    ("mention", "expected"),
    [
        ("N03", []),
        ("N04", ["FUTURE_NEWS"]),
        ("n04", ["FUTURE_NEWS"]),
        ("(N04)", ["FUTURE_NEWS"]),
        ("\uff2e\uff10\uff14", ["FUTURE_NEWS"]),  # full-width N04
        ("N07", ["OTHER_SYMBOL_NEWS"]),
        ("N99", ["UNKNOWN_SOURCE"]),
        ("N031", ["UNKNOWN_SOURCE"]),  # not N03 plus something
    ],
)
def test_w4_news_mentioned_in_the_text_is_checked_too(mention, expected):
    """The citations are fine here. Only the sentence mentions the news."""
    assert check(claim(f"As {mention} reported, demand was strong.")) == expected


@pytest.mark.parametrize(
    ("published", "expected"),
    [
        ("2026-12-23T09:15:10+08:00", []),
        ("2026-12-23T09:15:11+08:00", ["FUTURE_NEWS"]),
        # 08:15:11 in Vietnam is 09:15:11 in Taipei: later, although 08 < 09.
        ("2026-12-23T08:15:11+07:00", ["FUTURE_NEWS"]),
        ("2026-12-23T08:15:10+07:00", []),
        # 09:20 in Tokyo is 08:20 in Taipei: earlier, although 20 > 15.
        ("2026-12-23T09:20:00+09:00", []),
        # Without a timezone nobody can tell, so it is blocked.
        ("2026-12-23T09:00:00", ["FUTURE_NEWS"]),
    ],
)
def test_w5_the_gate_compares_the_times_itself(published, expected):
    """The news list is given unfiltered. Nothing before the gate has checked it."""
    news = [news_item("N50", published, "2330")]

    assert check(claim("The news was supportive.", cite=["N50"]), news=news) == expected


def test_w6_numbers_must_cite_the_alert_they_come_from():
    assert check(claim("Bought at 1060.", ENTRY_PRICE, cite=["N03"])) == ["ALERT_NOT_CITED"]
    assert check(claim("Bought at 1060.", ENTRY_PRICE, cite=["N03", ALERT_ID])) == []


# --- X. The final Markdown ------------------------------------------------

BUY = claim("Bought at 1060.", ENTRY_PRICE)
MOOD = claim("The news was supportive.", cite=["N03"])
NOTE = markdown_of([BUY, MOOD])


def test_x1_the_unchanged_markdown_passes():
    assert check(BUY, MOOD, markdown=NOTE) == []


@pytest.mark.parametrize(
    ("old", "new", "expected"),
    [
        # The JSON is correct every time. Only the Markdown was changed.
        ("1060", "1061", ["MARKDOWN_MISMATCH", "NUMBER_WITHOUT_FIELD"]),
        ("1060.", "1060\u842c.", ["MARKDOWN_MISMATCH", "NUMBER_WITHOUT_FIELD"]),
        ("- Bought", "- Not bought", ["MARKDOWN_MISMATCH", "NUMBER_WITHOUT_FIELD"]),
        ("[N03]", "[N01]", ["MARKDOWN_MISMATCH"]),
        ("[N03]", "", ["MARKDOWN_MISMATCH"]),
        ("[N03]", "[N04]", ["MARKDOWN_MISMATCH", "FUTURE_NEWS"]),
        ("# Research note", "# Up 3% today:", ["NUMBER_WITHOUT_FIELD"]),
        ("# Research note", "# Three buys:", ["NUMBER_IN_WORDS"]),
        ("# Research note", "# After N04:", ["FUTURE_NEWS"]),
        # The ID stands in the title and after the first claim.
        (
            "LARGE-BUY-133",
            "LARGE-BUY-134",
            ["MARKDOWN_MISMATCH", "UNKNOWN_SOURCE", "NUMBER_WITHOUT_FIELD", "UNKNOWN_SOURCE"],
        ),
    ],
)
def test_x2_a_change_made_only_in_the_markdown_is_caught(old, new, expected):
    assert old in NOTE
    assert check(BUY, MOOD, markdown=NOTE.replace(old, new)) == expected


def test_x3_a_claim_missing_from_the_markdown_is_caught():
    assert check(BUY, MOOD, markdown=markdown_of([BUY])) == ["MARKDOWN_MISMATCH"]
    assert check(BUY, markdown="") == ["MARKDOWN_MISMATCH"]


def test_x4_a_sentence_added_only_to_the_markdown_is_caught():
    # 1050 is a real number of this alert, but no claim says where it comes from.
    markdown = NOTE + "\nSold at 1050."

    assert check(BUY, MOOD, markdown=markdown) == ["NUMBER_WITHOUT_FIELD"]


def test_x5_a_line_break_inside_a_claim_cannot_add_a_heading():
    broken = claim("Bought at 1060.\n# Strong buy", ENTRY_PRICE)

    assert check(broken) == ["MARKDOWN_MISMATCH", "NUMBER_WITHOUT_FIELD"]
    one_line = f"- Bought at 1060. # Strong buy [{ALERT_ID}]"
    assert check(broken, markdown=one_line) == []


# --- Y. The list of problems ----------------------------------------------


def test_y1_every_problem_is_listed_with_its_claim_and_a_reason():
    """There is only one rewrite, so the writer must see all mistakes at once."""
    claims = [
        claim("Bought at 1060.", ENTRY_PRICE),
        claim("Net return was 1.5081% after three prints.", NET),
        claim("The news was supportive.", cite=["N04"]),
        claim("Demand looked strong.", cite=[]),
    ]

    problems = verify_report(claims, markdown_of(claims), ALERT, NEWS)

    assert [(p.claim, p.code) for p in problems] == [
        (2, "WRONG_VALUE"),
        (2, "NUMBER_IN_WORDS"),
        (3, "FUTURE_NEWS"),
        (4, "NO_CITATION"),
    ]
    assert '"1.5081%"' in problems[0].message
    assert "simulation.net_return_pct = -1.5081" in problems[0].message
    assert '"three"' in problems[1].message
    assert "N04" in problems[2].message


def test_y2_a_problem_in_the_markdown_belongs_to_no_claim():
    (problem,) = verify_report([BUY], markdown_of([BUY]) + "\nUp 3%.", ALERT, NEWS)

    assert problem.claim is None
    assert '"3%"' in problem.message


def test_y3_the_reason_reveals_nothing_about_future_news():
    """Step 5 sends these messages to the LLM, so they must not leak the future."""
    claims = [claim("As N04 reported, demand was strong.", cite=["N04"])]

    for problem in verify_report(claims, markdown_of(claims), ALERT, NEWS):
        assert "Secret" not in problem.message
        assert "09:18" not in problem.message


def test_y4_checking_changes_nothing_and_gives_the_same_answer_again():
    claims = [claim("Net return was 1.5081%.", NET, cite=["N04"])]
    before = deepcopy((claims, ALERT, NEWS))

    first = verify_report(claims, markdown_of(claims), ALERT, NEWS)
    second = verify_report(claims, markdown_of(claims), ALERT, NEWS)

    assert first == second
    assert (claims, ALERT, NEWS) == before


# --- Z. The seven alerts of the sample day --------------------------------

# Which news each alert may use, worked out by hand from data/news.json:
# 2330: N01 08:45, N02 09:10, N03 09:15:10, N04 09:18, N05 12:25, N06 13:45
# 2317: N07 08:50, N08 09:40, N09 09:50, N10 11:00, N11 11:42, N12 14:10
ALLOWED_NEWS = {
    "2330-20261223T091510-LARGE-BUY-133": {"N01", "N02", "N03"},
    "2317-20261223T094507-SPLIT-BUY-391": {"N07", "N08"},
    "2330-20261223T102000-LARGE-SELL-690": {"N01", "N02", "N03", "N04"},
    "2317-20261223T110518-SPLIT-SELL-1081": {"N07", "N08", "N09", "N10"},
    "2317-20261223T114000-LARGE-BUY-1378": {"N07", "N08", "N09", "N10"},
    "2330-20261223T123009-SPLIT-BUY-1808": {"N01", "N02", "N03", "N04", "N05"},
    "2330-20261223T132500-LARGE-BUY-2277": {"N01", "N02", "N03", "N04", "N05"},
}

# Every number and time of an alert appears once. {} is filled with the value.
SENTENCES = [
    ("Traded {} shares worth {} TWD, last at {} TWD.", [SHARES, NOTIONAL, PRICE]),
    ("Seen at {} TST, print count {}.", [ALERT_TIME, PRINTS]),
    ("Bought at {} for {}.", [ENTRY_TIME, ENTRY_PRICE]),
    ("Sold at {} for {}.", [EXIT_TIME, EXIT_PRICE]),
    ("Gross return was {}% and net return was {}%.", [GROSS, NET]),
    ("Large means {} TWD.", ["params.notional_threshold_twd"]),
    (
        "Split means {} prints and {} TWD within {} seconds.",
        ["params.split_min_prints", "params.split_total_twd", "params.split_window_sec"],
    ),
    (
        "Cooldown {} seconds, hold {} minutes, slippage {} bps.",
        ["params.alert_cooldown_sec", "params.hold_minutes", "params.slippage_bps"],
    ),
    (
        "Commission {}%, discounted to {}%, sell tax {}%, daily limit {}%.",
        [
            "params.commission_rate",
            "params.commission_discount",
            "params.sell_tax_rate",
            "params.price_limit_pct",
        ],
    ),
]
RATES = SENTENCES[-1][1]  # stored as 0.003, written as 0.3 %


def value_of(alert, field):
    for name in field.split("."):
        alert = alert[name]
    if field in RATES:
        return Decimal(str(alert)) * 100
    if field.endswith("_tst"):
        return datetime.fromisoformat(alert)
    return None if alert is None else Decimal(str(alert))


def written(value):
    return f"{value:%H:%M:%S}" if isinstance(value, datetime) else f"{value:,}"


def wrong_values(value):
    if isinstance(value, datetime):
        return [value + timedelta(seconds=s) for s in (-1, 1, 60, 3600)]
    # Just outside the tolerance, the wrong sign, and a slipped decimal point.
    return [value + Decimal("0.011"), value - Decimal("0.011"), -value, value * 10, value / 10]


@pytest.fixture
def real_news():
    return json.loads((DATA / "news.json").read_text(encoding="utf-8"))


@pytest.fixture
def real_alert(request, run_engine):
    payloads = {p["alert_id"]: p for p in run_engine(read_rows(DATA / "ticks.csv"))}
    assert set(payloads) == set(ALLOWED_NEWS)
    return payloads[request.param]


def real_claims(alert):
    """(sentence, fields, values) for every sentence this alert can fill completely."""
    usable = []
    for sentence, fields in SENTENCES:
        if alert["simulation"]["status"] == "NOT_SIMULATED" and "simulation" in fields[0]:
            continue
        usable.append((sentence, fields, [value_of(alert, field) for field in fields]))
    return usable


@pytest.mark.parametrize("real_alert", ALLOWED_NEWS, indirect=True)
def test_z1_every_single_wrong_number_is_caught(real_alert, real_news):
    parts = real_claims(real_alert)
    cite = [real_alert["alert_id"]]

    def report(parts):
        return [claim(s.format(*map(written, v)), *f, cite=cite) for s, f, v in parts]

    correct = report(parts)
    assert check(*correct, alert=real_alert, news=real_news) == []

    changed = 0
    for row, (sentence, fields, values) in enumerate(parts):
        for column, value in enumerate(values):
            for wrong in wrong_values(value):
                bad_values = [*values[:column], wrong, *values[column + 1 :]]
                bad = report([*parts[:row], (sentence, fields, bad_values), *parts[row + 1 :]])

                # Wrong everywhere, then wrong only in the Markdown.
                assert check(*bad, alert=real_alert, news=real_news) == ["WRONG_VALUE"], bad[row]
                note = markdown_of(bad, real_alert)
                found = check(*correct, markdown=note, alert=real_alert, news=real_news)
                assert "MARKDOWN_MISMATCH" in found, bad[row]
            changed += 1

    # 16 values without a trade: 5 of the signal and 11 parameters. A trade adds
    # 6: two times, two prices and two returns.
    assert changed == (16 if "SELL" in real_alert["alert_id"] else 22)


@pytest.mark.parametrize("real_alert", ALLOWED_NEWS, indirect=True)
def test_z2_only_the_allowed_news_can_be_cited(real_alert, real_news):
    passed = {
        item["id"]
        for item in real_news
        if check(claim("As reported.", cite=[item["id"]]), alert=real_alert, news=real_news) == []
    }

    assert passed == ALLOWED_NEWS[real_alert["alert_id"]]


@pytest.mark.parametrize("real_alert", ALLOWED_NEWS, indirect=True)
def test_z3_the_id_of_another_alert_is_caught(real_alert, real_news):
    for other in set(ALLOWED_NEWS) - {real_alert["alert_id"]}:
        found = check(claim("As detected.", cite=[other]), alert=real_alert, news=real_news)
        assert found == ["UNKNOWN_SOURCE"], other
