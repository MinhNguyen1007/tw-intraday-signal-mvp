"""Module 4: tells Telegram about every alert, or in mock mode writes the message to a file.

A message is sent only once. It is repeated only if it certainly has not arrived: Telegram
asked to wait, or there was no connection. In every other case a second one could be a double.

https://core.telegram.org/bots/api#sendmessage (Bot API 10.5)
"""

import asyncio
import html
import json
import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

import httpx

from app.clock import Clock

logger = logging.getLogger(__name__)

TOKEN_NAME = "TELEGRAM_BOT_TOKEN"
CHAT_ID_NAME = "TELEGRAM_CHAT_ID"

API_URL = "https://api.telegram.org"
TIMEOUT_SEC = 10  # for one attempt, from connecting to the last byte of the answer
CONNECT_SEC = 5  # for connecting alone: after that it is certain that nothing was sent
MAX_ATTEMPTS = 3
RECONNECT_SEC = 2  # the pause after a failed connection

ICT = timezone(timedelta(hours=7), "ICT")  # Asia/Ho_Chi_Minh, no daylight saving time
RULES = {"LARGE_PRINT": "Large print", "SPLIT_ORDER": "Split order"}

# Status of a message.
PENDING = "PENDING"  # waiting for its turn or for the answer of Telegram
SENT = "SENT"  # Telegram has confirmed it
MOCK = "MOCK"  # written to the log file, not sent
FAILED = "FAILED"  # the error says why

# Why a message failed. The dashboard has a sentence for each of them.
WRONG_TOKEN = "WRONG_TOKEN"
CHAT_REFUSED = "CHAT_REFUSED"  # no such chat, or the bot may not write there
REJECTED = "REJECTED"  # refused for another reason
RATE_LIMITED = "RATE_LIMITED"  # still too many messages at the last attempt
UNREACHABLE = "UNREACHABLE"  # no connection at any attempt, so nothing was sent
UNCLEAR = "UNCLEAR"  # it may have arrived, or not
SERVER_STOPPED = "SERVER_STOPPED"  # before Telegram had confirmed it
NEVER_SENT = "NEVER_SENT"  # the alert is older than this module
LOG_NOT_WRITTEN = "LOG_NOT_WRITTEN"  # only in mock mode


@dataclass(frozen=True)
class Delivery:
    """How far the message of one alert is."""

    status: str
    error: str | None = None


def _hide_token(record: logging.LogRecord) -> bool:
    record.msg, record.args = re.sub(r"/bot[^/\s]+", "/bot***", record.getMessage()), ()
    return True


# httpx logs the address of every request, and the address of a bot contains its token. This
# works at every log level, so nobody can switch it off by asking for more details.
logging.getLogger("httpx").addFilter(_hide_token)


def build_message(alert: dict) -> dict:
    """The card for Telegram. It uses only what is known at the moment of the alert."""
    signal = alert["signal"]
    side = alert["side"].removesuffix("_AGGRESSIVE")
    raised_at = datetime.fromisoformat(alert["timestamp_tst"])
    # A symbol comes from ticks.csv and may contain anything, also what looks like a tag.
    symbol, alert_id = (html.escape(alert[name], quote=False) for name in ("symbol", "alert_id"))
    # Short lines, so that a phone does not have to break them.
    lines = [
        f"<b>{symbol} {side} · {RULES[alert['rule_type']]}</b>",
        f"{signal['volume_shares']:,} shares · last {signal['last_price']:,} TWD",
        f"Notional: {signal['notional_twd']:,} TWD",
        f"{raised_at:%Y-%m-%d %H:%M:%S} TST",
        f"{raised_at.astimezone(ICT):%H:%M:%S} ICT",
        f"<code>{alert_id}</code>",
        "<i>Simulated data · Not trading advice</i>",
    ]
    return {"text": "\n".join(lines), "parse_mode": "HTML"}


class MockBot:
    """Mock mode: writes down what would be sent, one JSON object per line."""

    def __init__(self, log_file: Path):
        self._log_file = log_file

    def write(self, alert_id: str, message: dict) -> Delivery:
        line = json.dumps({"alert_id": alert_id, **message})
        try:
            self._log_file.parent.mkdir(parents=True, exist_ok=True)
            with self._log_file.open("a", encoding="utf-8", newline="\n") as file:
                file.write(line + "\n")
        except OSError as error:
            logger.error("%s cannot be written: %s", self._log_file.name, type(error).__name__)
            return Delivery(FAILED, LOG_NOT_WRITTEN)
        return Delivery(MOCK)


class TelegramBot:
    """Sends messages to one chat, one at a time."""

    def __init__(
        self,
        token: str,
        chat_id: str,
        clock: Clock,
        api_url: str = API_URL,
        timeout_sec: float = TIMEOUT_SEC,
    ):
        # Quoted, so that a mistyped token cannot turn it into another address.
        self._address = f"{api_url}/bot{quote(token, safe=':')}/sendMessage"
        self._chat_id = chat_id
        self._clock = clock
        self._timeout_sec = timeout_sec
        self._tls = httpx.create_ssl_context()  # slow, so only once
        # Telegram may ask for a pause. It holds for whatever is sent next.
        self._may_send_at = clock.now()

    async def send(self, message: dict) -> Delivery:
        """Returns when the message has arrived or is given up."""
        error = None
        for _ in range(MAX_ATTEMPTS):
            await self._clock.sleep(max(self._may_send_at - self._clock.now(), 0))
            try:
                async with asyncio.timeout(self._timeout_sec):
                    response = await self._post(message)
            except (httpx.ConnectError, httpx.ConnectTimeout) as problem:
                logger.warning("no connection to Telegram: %s", type(problem).__name__)
                error, pause = UNREACHABLE, RECONNECT_SEC
            except (httpx.HTTPError, TimeoutError) as problem:
                logger.warning("no answer from Telegram: %s", type(problem).__name__)
                return Delivery(FAILED, UNCLEAR)
            else:
                pause = _requested_pause(response)
                if pause is None:
                    return _read_answer(response)
                logger.warning("Telegram asks to wait %d s", pause)
                error = RATE_LIMITED
            self._may_send_at = self._clock.now() + pause
        return Delivery(FAILED, error)

    async def _post(self, message: dict) -> httpx.Response:
        # A new connection each time. An old one may have been closed by the other side, and
        # then nobody knows whether the message still got through.
        limits = httpx.Timeout(None, connect=CONNECT_SEC)  # send() limits the whole attempt
        async with httpx.AsyncClient(verify=self._tls, timeout=limits) as client:
            return await client.post(self._address, json={"chat_id": self._chat_id, **message})


def _requested_pause(response: httpx.Response) -> int | None:
    """The seconds to wait if Telegram has had too many messages, otherwise None."""
    if response.status_code != 429:
        return None
    parameters = _json_object(response).get("parameters")
    seconds = parameters.get("retry_after") if isinstance(parameters, dict) else None
    return seconds if type(seconds) is int and seconds > 0 else None


def _read_answer(response: httpx.Response) -> Delivery:
    code, answer = response.status_code, _json_object(response)
    if code == 200 and answer.get("ok") is True:
        return Delivery(SENT)
    # Only the number. The text of an error could repeat the address with the token.
    logger.warning("Telegram did not accept a message: HTTP %d", code)
    if code == 200 or code >= 500:
        return Delivery(FAILED, UNCLEAR)
    if code in (401, 404):
        return Delivery(FAILED, WRONG_TOKEN)
    if code == 403 or (code == 400 and "chat" in str(answer.get("description"))):
        return Delivery(FAILED, CHAT_REFUSED)
    return Delivery(FAILED, RATE_LIMITED if code == 429 else REJECTED)


def _json_object(response: httpx.Response) -> dict:
    try:
        answer = response.json()
    except ValueError:
        answer = None
    return answer if isinstance(answer, dict) else {}


def connect_bot(
    env: Mapping[str, str | None], log_file: Path, clock: Clock
) -> TelegramBot | MockBot:
    """The bot for the settings in .env. The log says which one, but never a value."""
    token, chat_id = ((env.get(name) or "").strip() for name in (TOKEN_NAME, CHAT_ID_NAME))
    # WARNING, because Python hides INFO unless logging has been configured.
    if token and chat_id:
        logger.warning("Telegram: real mode, every alert is sent to your chat")
        return TelegramBot(token, chat_id, clock)
    if token or chat_id:
        missing = CHAT_ID_NAME if token else TOKEN_NAME
        logger.warning("Telegram: %s is missing in .env, so nothing can be sent", missing)
    logger.warning("Telegram: mock mode, every alert is written to logs/bot_alerts.jsonl")
    return MockBot(log_file)
