"""The gate every written report must pass. Pure Python, no LLM.

A report is a list of claims. Each claim is a dict with:
    text       one sentence
    fields     where its numbers come from in the alert JSON, for example
               "simulation.net_return_pct": one per number or time, in reading order
    citations  its sources: the alert_id and news ids

Anything the gate cannot read is rejected. A false alarm only costs a rewrite, but
a missed error reaches the user.
"""

import math
import re
import unicodedata
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from itertools import zip_longest

TOLERANCE = Decimal("0.01")  # fixed by the task, so it is not in config.json

# --- What a number can look like ------------------------------------------

SCALES = {
    "k": 10**3,
    "thousand": 10**3,
    "m": 10**6,
    "mn": 10**6,
    "million": 10**6,
    "b": 10**9,
    "bn": 10**9,
    "billion": 10**9,
    "t": 10**12,
    "tn": 10**12,
    "trillion": 10**12,
    "十": 10,
    "百": 100,
    "千": 10**3,
    "萬": 10**4,
    "万": 10**4,
    "億": 10**8,
    "亿": 10**8,
    "兆": 10**12,
}

# Only units that change what a number is worth: 15 minutes is not 15 hours.
UNITS = {
    "percent": r"%|percent(?:age points?)?|pct",
    "per mille": r"‰",
    "bps": r"bps?|basis points?",
    "second": r"s|secs?|seconds?|秒",
    "minute": r"mins?|minutes?|分鐘|分",
    "hour": r"h|hrs?|hours?|小時",
    "day": r"days?|天",
    "lot": r"(?:board |round )?lots?|張|张",
    "twd": r"NT\$|\$|TWD|NTD|元",
    "usd": r"US\$|USD|美元",
}

# The unit of an alert field, by the end of its name. The other fields are counts.
FIELD_UNITS = {
    "_price": "twd",
    "_twd": "twd",
    "_pct": "percent",
    "_rate": "percent",
    "_discount": "percent",
    "_bps": "bps",
    "_sec": "second",
    "_minutes": "minute",
}

# Stored as a fraction: 0.003 means 0.3 %. (The two returns are already in percent.)
FRACTIONS = {
    "params.commission_rate",
    "params.commission_discount",
    "params.sell_tax_rate",
    "params.price_limit_pct",
}

# The two fields that are easy to mix up, and the word that must stand in the text.
RETURN_LABELS = {
    "simulation.gross_return_pct": "gross",
    "simulation.net_return_pct": "net",
}

TAIPEI_ZONES = {"TST", "UTC+8", "UTC+08:00", "GMT+8", "GMT+08:00", "+08:00"}

# "second" is missing on purpose: it is a unit of time.
NUMBER_WORD = (
    r"(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen"
    r"|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty"
    r"|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|trillions?"
    r"|dozens?|half|halve[sd]?|twice|double[sd]?|triple[sd]?)(?:fold)?"
)

# --- Finding everything that must be checked ------------------------------

# A letter next to the match would make it part of a longer word, as in "someone".
# \b does not work here: Python also counts Chinese characters as letters.
WORD_START = r"(?<![a-z0-9])"
WORD_END = r"(?![a-z0-9])"
ID_END = r"(?![a-z0-9]|-[a-z0-9])"  # N03 is not a part of N03-A
UNIT_END = r"(?:(?<![a-z])|(?![a-z]))"  # "%" may touch the next word, "min" may not

RETURN_LABEL = re.compile(rf"{WORD_START}(?:gross|net){WORD_END}", re.IGNORECASE)

DATE = r"\d{4}-\d\d-\d\d"
CLOCK = r"\d{1,2}:\d\d(?::\d\d)?(?:\.\d+)?"
ZONE = (
    r"\s*\(?(?:TST|ICT|(?:UTC|GMT)(?:[+-]\d{1,2}(?::\d\d)?)?|[AP]\.?M|Z)(?![a-z])\)?"
    r"|[+-]\d\d:\d\d(?![\d:])"
)
ANY_UNIT = "|".join(UNITS.values())

# Tried in this order at every position, so an ID or a time is taken as a whole
# before its digits could be read as numbers.
TOKEN_PATTERNS = {
    "harmless": (
        rf"{WORD_START}no[\s-]one{WORD_END}"
        r"|一般|一致|一旦|一直|一些|一定|一樣|單一|統一|唯一|進一步|三大法人"
    ),
    "alert_id": rf"{WORD_START}[a-z0-9]+-\d{{8}}T\d{{6}}-[a-z]+-[a-z]+-\d+{ID_END}",
    "news_id": rf"{WORD_START}N\d+{ID_END}",
    "time": (
        rf"(?<!\d)(?={DATE}|{CLOCK})(?P<date>{DATE})?"
        rf"(?:(?:T|,?\s+(?:at\s+)?)?(?P<clock>{CLOCK})(?P<zone>(?:{ZONE})*))?"
    ),
    "number": (
        # A dash is a minus sign unless it joins two words or two numbers.
        r"(?:(?P<minus>(?<![a-z0-9])-)|(?P<unclear_sign>(?:minus|negative)\s+|負|负|±))?"
        r"(?P<currency>(?:NT\$|US\$|\$|TWD|NTD|USD)\s*)?"
        r"(?P<digits>\d{1,3}(?:,\d{3})+(?!\d)(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)"
        rf"(?:[\s-]*(?P<scale>[十百千萬万億亿兆]+"
        rf"|(?:(?:thousand|million|billion|trillion)s?|mn|bn|tn|[kmbt])(?![a-z])))?"
        rf"(?:[\s-]*(?P<unit>{ANY_UNIT}){UNIT_END})?"
    ),
    "words": (
        rf"{WORD_START}{NUMBER_WORD}(?:[\s-]+{NUMBER_WORD})*{WORD_END}"
        r"|[零一二兩两三四五六七八九十百千萬万億亿兆]+"
    ),
}
TOKEN = re.compile(
    "|".join(f"(?P<{name}>{pattern})" for name, pattern in TOKEN_PATTERNS.items()),
    re.IGNORECASE,
)

# Bold and italic marks, which a reader never sees. The ones inside 10*60 or
# LARGE_PRINT are not marks and stay.
MARKUP = re.compile(
    r"(?<![\d*`~])[*`~]+|[*`~]++(?!\d)|(?<![a-z0-9_])_+|_++(?![a-z0-9])", re.IGNORECASE
)
MINUS_SIGNS = dict.fromkeys(map(ord, "\u2010\u2012\u2013\u2014\u2015\u2212"), "-")


def normalize(text: str) -> str:
    """Rewrite the text the way a reader sees it, so nothing can hide a number."""
    readable = []
    for char in text:
        category = unicodedata.category(char)
        if category in ("No", "Nl"):
            # 1060 with a raised 2 after it must not become 10602.
            readable.append(f" {unicodedata.numeric(char):g} ")
        elif category != "Cf":  # Cf characters are invisible
            readable.append(char)
    # NFKC turns full-width characters into ordinary ones.
    text = unicodedata.normalize("NFKC", "".join(readable)).translate(MINUS_SIGNS)
    return MARKUP.sub("", text)


# --- The gate -------------------------------------------------------------


@dataclass(frozen=True)
class Problem:
    """One reason to reject a report. The message is written for the LLM to act on."""

    claim: int | None  # 1 for the first claim, None for the Markdown or the whole report
    code: str
    message: str


def claim_line(claim: dict) -> str:
    """How a claim must be written in the Markdown: always on one line."""
    text = " ".join(claim["text"].split())
    return f"- {text} [{', '.join(claim['citations'])}]"


def verify_report(
    claims: list[dict], markdown: str, alert: dict, news: list[dict]
) -> list[Problem]:
    """Return every problem found. An empty list means the report may be shown.

    `alert` is the JSON of Module 1. `news` is the whole news file: the gate looks
    for future news itself instead of trusting an earlier filter.
    """
    if not claims:
        return [Problem(None, "EMPTY_REPORT", "The report has no claims.")]

    checker = _Checker(alert, news)
    problems = []
    for number, claim in enumerate(claims, start=1):
        problems += [Problem(number, *found) for found in checker.check_claim(claim)]
    problems += [Problem(None, *found) for found in checker.check_markdown(markdown, claims)]
    return problems


# What every check below yields: (code, message).
Found = Iterator[tuple[str, str]]


class _Checker:
    """Everything known about one alert, and the checks that need it."""

    def __init__(self, alert: dict, news: list[dict]):
        self.alert = alert
        self.facts = _flatten(alert)
        self.news = {item["id"]: item for item in news}

    def check_claim(self, claim: dict) -> Found:
        text, fields, citations = claim["text"], claim["fields"], claim["citations"]
        if not text.strip():
            yield "EMPTY_CLAIM", "The claim has no text."
        yield from self.check_text(text, fields)
        yield from self.check_labels(text, fields)

        if not citations:
            yield "NO_CITATION", f'"{text}" cites no source.'
        elif fields and self.alert["alert_id"] not in citations:
            yield (
                "ALERT_NOT_CITED",
                f"The numbers come from the alert, so cite {self.alert['alert_id']}.",
            )
        for source in citations:
            yield from self.check_source(source)

    def check_markdown(self, markdown: str, claims: list[dict]) -> Found:
        lines = markdown.splitlines()
        for claim in claims:
            line = claim_line(claim)
            if line in lines:
                lines.remove(line)
            else:
                yield "MARKDOWN_MISMATCH", f'The Markdown has no line "{line}".'
        # No claim says where the numbers in the other lines come from.
        for line in lines:
            yield from self.check_text(line, fields=[])

    def check_text(self, text: str, fields: list[str]) -> Found:
        tokens = list(TOKEN.finditer(normalize(text)))
        values = [
            token
            for token in tokens
            if token.lastgroup in ("number", "time") and token[0] != self.alert["symbol"]
        ]
        yield from self.check_values(values, fields)

        for token in tokens:
            if token.lastgroup == "words":
                yield "NUMBER_IN_WORDS", f'"{token[0]}" is a number in words. Use digits.'
            elif token.lastgroup == "alert_id":
                yield from self.check_source(token[0])
            elif token.lastgroup == "news_id":
                yield from self.check_source(token[0].upper())

    def check_values(self, values: list[re.Match], fields: list[str]) -> Found:
        """Match the first number with the first field, the second with the second...

        "Is this number in any declared field?" would not be enough: a sentence that
        declares both gross and net could then swap them.
        """
        fields = [field for field in fields if not self._is_label(field)]
        for value, field in zip_longest(values, fields):
            if field is None:
                yield (
                    "NUMBER_WITHOUT_FIELD",
                    f'"{value[0]}" has no declared field. '
                    "Declare one field per number, in reading order.",
                )
            elif field not in self.facts:
                yield "UNKNOWN_FIELD", f'The alert has no field "{field}".'
            elif self.facts[field] is None:
                yield "EMPTY_FIELD", f"{field} is empty for this alert, so do not report it."
            elif value is None:
                yield (
                    "FIELD_WITHOUT_NUMBER",
                    f"{field} = {self.facts[field]} is declared, but the text does not state it.",
                )
            elif not _matches(value, field, self.facts[field]):
                yield "WRONG_VALUE", f'"{value[0]}" does not match {field} = {self.facts[field]}.'

    def check_labels(self, text: str, fields: list[str]) -> Found:
        """Catch "net return was -0.9434%" when -0.9434 is declared as the gross return.

        The number and its field agree there, so only the word gives the mistake away.
        """
        returns = [field for field in fields if field in RETURN_LABELS]
        expected = [RETURN_LABELS[field] for field in returns]
        found = [word.lower() for word in RETURN_LABEL.findall(normalize(text))]
        # Without a declared return, "net buying" is just market language.
        if returns and found and found != expected:
            yield (
                "WRONG_LABEL",
                f'The text says "{", ".join(found)}" but declares {", ".join(returns)}. Write '
                '"gross" or "net" once for each declared return, in the same order.',
            )

    def check_source(self, source: str) -> Found:
        if source == self.alert["alert_id"]:
            return
        item = self.news.get(source)
        if item is None:
            yield "UNKNOWN_SOURCE", f'"{source}" is neither this alert nor an existing news id.'
        elif self._is_future(item):
            # Nothing else about this news: the message goes back to the LLM.
            yield "FUTURE_NEWS", f"{source} was not yet published at the time of the alert."
        elif item["symbol"] != self.alert["symbol"]:
            yield "OTHER_SYMBOL_NEWS", f"{source} is not about {self.alert['symbol']}."

    def _is_future(self, item: dict) -> bool:
        published = datetime.fromisoformat(item["timestamp_tst"])
        # Without a timezone the two times cannot be compared, so it is blocked.
        if published.tzinfo is None:
            return True
        return published > datetime.fromisoformat(self.alert["timestamp_tst"])

    def _is_label(self, field: str) -> bool:
        """True for a text field such as "side", which has no number to check."""
        return isinstance(self.facts.get(field), str) and not field.endswith("_tst")


def _flatten(data: dict, prefix: str = "") -> dict:
    """{"signal": {"last_price": 1055}} becomes {"signal.last_price": 1055}."""
    facts = {}
    for name, value in data.items():
        if isinstance(value, dict):
            facts |= _flatten(value, f"{prefix}{name}.")
        else:
            facts[prefix + name] = value
    return facts


def _matches(token: re.Match, field: str, expected: str | int | float) -> bool:
    if field.endswith("_tst"):
        return token.lastgroup == "time" and _same_time(token, expected)
    return token.lastgroup == "number" and _same_number(token, field, expected)


def _same_time(token: re.Match, expected: str) -> bool:
    """Compare as text. 09:15 is not 09:15:10, just as 1.58M is not 1,582,500."""
    zones = re.findall(r"[A-Z.]+(?:[+-][\d:]+)?|[+-][\d:]+", (token["zone"] or "").upper())
    return (
        token["date"] in (None, expected[:10])
        and token["clock"] in (None, expected[11:19])
        and all(zone in TAIPEI_ZONES for zone in zones)
    )


def _same_number(token: re.Match, field: str, expected: int | float) -> bool:
    unit = _unit_of(token)
    if token["unclear_sign"] or unit not in (None, _field_unit(field)):
        return False

    written = Decimal(token["digits"].replace(",", "")) * _scale_of(token)
    if token["minus"]:
        written = -written
    # str() first: Decimal(-1.5081) would bring the float error along.
    expected = Decimal(str(expected))
    if field in FRACTIONS:
        expected *= 100
        if unit is None:
            written *= 100

    # -0.004 is within 0.01 of 0.004, but a loss must never be shown as a gain.
    same_sign = written * expected >= 0
    return same_sign and abs(written - expected) <= TOLERANCE


def _scale_of(token: re.Match) -> int:
    scale = (token["scale"] or "").lower().removesuffix("s")
    if scale in SCALES:
        return SCALES[scale]
    # Chinese units can be combined: 百萬 is 100 * 10,000. No unit at all gives 1.
    return math.prod(SCALES[char] for char in scale)


def _unit_of(token: re.Match) -> str | None:
    text = token["unit"] or (token["currency"] or "").strip()
    for name, pattern in UNITS.items():
        if re.fullmatch(pattern, text, re.IGNORECASE):
            return name
    return None


def _field_unit(field: str) -> str | None:
    for ending, unit in FIELD_UNITS.items():
        if field.endswith(ending):
            return unit
    return None
