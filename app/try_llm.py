"""Try the LLM chosen in .env on real alerts of the sample day.

    python -m app.try_llm          one alert, and show its report
    python -m app.try_llm --all    all alerts, one line each
    python -m app.try_llm --show   also every draft of the LLM and why it was rejected

Each alert costs one request, or two if the first answer is wrong. That is the number behind
"calls". While the service is overloaded each of them is repeated up to twice, see the log.
"""

import argparse
import asyncio
import json
import sys
from collections.abc import Mapping
from itertools import count
from pathlib import Path

from app.engine import Engine, read_rows
from app.llm import InvalidSettings, connect_llm, read_env
from app.models import load_config
from app.report import OnDraft, write_report
from app.verifier import Problem

ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = ROOT / ".env"


def sample_alerts() -> list[dict]:
    """The finished alerts of data/ticks.csv, in order of time."""
    engine = Engine(load_config(ROOT / "config.json"))
    latest = {}
    for line, row in read_rows(ROOT / "data" / "ticks.csv"):
        latest |= {payload["alert_id"]: payload for payload in engine.process(row, line)}
    latest |= {payload["alert_id"]: payload for payload in engine.close_session()}
    return list(latest.values())


def summary(report: dict) -> str:
    return (
        f"{report['alert_id']}"
        f"  provider={report['provider'] or '-'}"
        f"  status={report['verification_status']}"
        f"  reason={report['fallback_reason'] or '-'}"
        f"  calls={report['attempts']}"
    )


def draft_lines(answer: object, problems: list[Problem]) -> list[str]:
    """One answer of the LLM, with everything the gate has to say about it."""
    lines = []
    if any(problem.code == "WRONG_STRUCTURE" for problem in problems):
        lines.append(answer if isinstance(answer, str) else json.dumps(answer, ensure_ascii=False))
    else:
        for number, claim in enumerate(answer["claims"], start=1):
            lines += [
                f"{number}. {claim['text']}",
                f"     fields: {', '.join(claim['fields']) or '-'}",
                f"     citations: {', '.join(claim['citations']) or '-'}",
            ]
    lines.append("problems:" if problems else "problems: none")
    for problem in problems:
        place = f"claim {problem.claim}" if problem.claim else "report"
        lines.append(f"     {place}  {problem.code}: {problem.message}")
    return lines


def draft_printer(alert: dict) -> OnDraft:
    numbers = count(start=1)

    def show(answer: object, problems: list[Problem]) -> None:
        print(f"\n{alert['alert_id']}  draft {next(numbers)}")
        print("\n".join(draft_lines(answer, problems)), flush=True)

    return show


def main(args: list[str], env: Mapping[str, str | None] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m app.try_llm", description="Try the LLM.")
    parser.add_argument("--all", action="store_true", help="all alerts instead of the first")
    parser.add_argument("--show", action="store_true", help="every draft and its problems")
    options = parser.parse_args(args)
    # An old Windows console cannot show every character an LLM may write.
    sys.stdout.reconfigure(errors="replace")

    try:
        llm = connect_llm(read_env(ENV_FILE) if env is None else env)
    except InvalidSettings as error:
        sys.exit(f"Error in .env: {error}")

    alerts = sample_alerts()
    news = json.loads((ROOT / "data" / "news.json").read_text(encoding="utf-8"))

    async def write_all() -> None:
        # One after the other: a small GPU and a free quota both allow little at a time.
        for alert in alerts if options.all else alerts[:1]:
            on_draft = draft_printer(alert) if options.show else None
            report = await write_report(alert, news, llm, on_draft)
            print(summary(report), flush=True)
            if not options.all:
                print(f"\n{report['markdown']}")

    asyncio.run(write_all())


if __name__ == "__main__":
    main(sys.argv[1:])
