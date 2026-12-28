"""Module 3: the HTTP API of the replay service, and the built dashboard.

    uvicorn app.api:app --timeout-graceful-shutdown 3

Without that limit, a browser that hangs would keep the server from stopping at Ctrl+C.

Every endpoint is `async def` on purpose. They all run in one thread and take turns with
the replay, so none of them can see a half-finished change.
"""

import asyncio
import mimetypes
from collections.abc import AsyncIterator
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    FastAPI,
    HTTPException,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.bot import MockBot, TelegramBot, connect_bot
from app.clock import Clock
from app.llm import connect_llm, read_env
from app.models import load_config
from app.replay import MARKET_ONLY, MARKET_WITH_MINUTES, AlreadyRunning, Replay
from app.report import LLM, Unavailable
from app.store import Store

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SPEED = 60.0  # the example in the task: 4.5 hours in 4.5 minutes


@dataclass(frozen=True)
class Settings:
    db_file: Path
    data_dir: Path
    config_file: Path
    clock: Clock
    llm: LLM | Unavailable | None = None
    # Without a default, so that no test can write into the real log file by accident.
    bot: TelegramBot | MockBot = field(kw_only=True)


def get_settings() -> Settings:
    """A mistyped setting in .env raises InvalidSettings, so the server does not start."""
    env = read_env(ROOT / ".env")
    clock = Clock()
    return Settings(
        db_file=ROOT / "var" / "app.db",
        data_dir=ROOT / "data",
        config_file=ROOT / "config.json",
        clock=clock,
        llm=connect_llm(env),
        bot=connect_bot(env, ROOT / "logs" / "bot_alerts.jsonl", clock),
    )


async def get_replay(
    settings: Annotated[Settings, Depends(get_settings, scope="lifespan")],
) -> AsyncIterator[Replay]:
    """Created once when the server starts, and shared by all requests."""
    config = load_config(settings.config_file)
    with closing(Store(settings.db_file)) as store:
        replay = Replay(
            store, config, settings.data_dir, settings.clock, settings.bot, settings.llm
        )
        replay.write_missing_reports()
        replay.restore_market()
        yield replay
        await replay.stop()


ReplayDep = Annotated[Replay, Depends(get_replay, scope="lifespan")]

router = APIRouter()


class StartReplay(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # strict: "60" and true are not numbers.
    speed: Annotated[float, Field(gt=0, allow_inf_nan=False, strict=True)] = DEFAULT_SPEED


async def invalid_request(request: Request, error: RequestValidationError) -> JSONResponse:
    # The default answer repeats the bad value. It fails for NaN and infinity, which do not
    # exist in JSON, and the client would get a 500 instead of a 422.
    problems = [{name: item[name] for name in ("loc", "msg", "type")} for item in error.errors()]
    return JSONResponse({"detail": problems}, status_code=422)


@router.post("/replay/start", status_code=202)
async def start_replay(replay: ReplayDep, options: StartReplay = StartReplay()) -> dict:
    """Clear the previous result and replay the day in the background."""
    try:
        replay.start(options.speed)
    except AlreadyRunning:
        raise HTTPException(409, "A replay is already running.") from None
    return {"replay": replay.state()}


@router.get("/alerts")
async def list_alerts(replay: ReplayDep, summary: bool = False) -> dict:
    """The alerts raised so far, and how far the replay is.

    With ?summary=true also the same alerts in a few numbers, see app/summary.py.
    """
    return replay.snapshot(summary)


@router.get("/alerts/{alert_id}/report")
async def read_report(alert_id: str, replay: ReplayDep) -> dict:
    """The research report of one alert, or what it is still waiting for."""
    report = replay.report(alert_id)
    if report is None:
        raise HTTPException(404, "There is no such alert.")
    return report


@router.get("/market")
async def read_market(replay: ReplayDep, minute_candles: bool = False) -> dict:
    """Candles, volumes and news up to the session time of the replay, never after it.

    With ?minute_candles=true every symbol also has its candles of one minute.
    """
    return replay.market(minute_candles)


@router.websocket("/ws/alerts")
async def stream_alerts(
    websocket: WebSocket,
    replay: ReplayDep,
    market: bool = False,
    minute_candles: bool = False,
    summary: bool = False,
) -> None:
    """Every change as {"seq", "type", "data"}, see the types in app/replay.py.

    The messages called `market` are only sent with ?market=true. They belong to GET /market
    in the same way as the others belong to GET /alerts. With &minute_candles=true as well they
    belong to GET /market?minute_candles=true.

    With ?summary=true every message that can change the summary of GET /alerts?summary=true
    brings the new one: {"seq", "type", "data", "summary"}.

    A browser opens this first and then loads GET /alerts. It ignores each message whose seq
    is not above the seq of that list. After a lost connection it does both again.
    """
    topic = (MARKET_WITH_MINUTES if minute_candles else MARKET_ONLY) if market else None
    # Subscribe before accepting: once the browser sees the connection, it misses nothing.
    with replay.feed.subscribe(topic, summary) as messages:
        await websocket.accept()
        sender = asyncio.create_task(_send_messages(websocket, messages))
        try:
            # Nothing a browser says matters, except that it leaves.
            while (await websocket.receive())["type"] != "websocket.disconnect":
                pass
        finally:
            sender.cancel()


async def _send_messages(websocket: WebSocket, messages: asyncio.Queue[str | None]) -> None:
    try:
        while (text := await messages.get()) is not None:
            await websocket.send_text(text)
        await websocket.close(status.WS_1013_TRY_AGAIN_LATER, "too slow, please reconnect")
    except WebSocketDisconnect:
        pass  # stream_alerts is told as well


def dashboard(build: Path) -> APIRouter:
    """The files that `npm run build` wrote. The API works without them."""

    def check(response: Response) -> None:
        if not (build / "index.html").is_file():
            hint = "The dashboard has not been built. Run `npm run build` in the folder frontend."
            raise HTTPException(404, hint)
        # "no-cache" lets a browser keep a file, but it must ask each time if it is still the
        # current one. An old page would ask for scripts that the next build has deleted.
        response.headers["Cache-Control"] = "no-cache"

    # On Windows the registry decides what .js is. A browser runs no script called text/plain.
    mimetypes.add_type("text/javascript", ".js")

    files = APIRouter(dependencies=[Depends(check)])
    # check_dir: the folder may be missing, or appear while the server runs. fallback: there
    # is only one page, so an unknown address is a mistake and gets a 404.
    files.frontend("/", directory=build, check_dir=False, fallback=None)
    return files


def create_app(build: Path) -> FastAPI:
    """`build` is the folder with the built dashboard."""
    app = FastAPI(
        title="Taiwan Intraday Signal Replay",
        description="Internal research prototype. Simulated data, not trading advice.",
    )
    app.add_exception_handler(RequestValidationError, invalid_request)
    app.include_router(router)
    # FastAPI looks here only if nothing above matches, so no file can hide an endpoint.
    app.include_router(dashboard(build))
    return app


app = create_app(ROOT / "frontend" / "dist")
