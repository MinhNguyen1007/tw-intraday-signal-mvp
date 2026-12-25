"""Module 3: the HTTP API of the replay service.

    uvicorn app.api:app --timeout-graceful-shutdown 3

Without that limit, a browser that hangs would keep the server from stopping at Ctrl+C.

Every endpoint is `async def` on purpose. They all run in one thread and take turns with
the replay, so none of them can see a half-finished change.
"""

import asyncio
from collections.abc import AsyncIterator
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated

from fastapi import (
    Depends,
    FastAPI,
    HTTPException,
    Request,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.llm import connect_llm, read_env
from app.models import load_config
from app.replay import AlreadyRunning, Clock, Replay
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


def get_settings() -> Settings:
    """A mistyped setting in .env raises InvalidSettings, so the server does not start."""
    return Settings(
        db_file=ROOT / "var" / "app.db",
        data_dir=ROOT / "data",
        config_file=ROOT / "config.json",
        clock=Clock(),
        llm=connect_llm(read_env(ROOT / ".env")),
    )


async def get_replay(
    settings: Annotated[Settings, Depends(get_settings, scope="lifespan")],
) -> AsyncIterator[Replay]:
    """Created once when the server starts, and shared by all requests."""
    config = load_config(settings.config_file)
    with closing(Store(settings.db_file)) as store:
        replay = Replay(store, config, settings.data_dir, settings.clock, settings.llm)
        replay.write_missing_reports()
        yield replay
        await replay.stop()


ReplayDep = Annotated[Replay, Depends(get_replay, scope="lifespan")]

app = FastAPI(title="Taiwan intraday signal replay", description="Internal research, mock data.")


class StartReplay(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # strict: "60" and true are not numbers.
    speed: Annotated[float, Field(gt=0, allow_inf_nan=False, strict=True)] = DEFAULT_SPEED


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, error: RequestValidationError) -> JSONResponse:
    # The default answer repeats the bad value. It fails for NaN and infinity, which do not
    # exist in JSON, and the client would get a 500 instead of a 422.
    problems = [{name: item[name] for name in ("loc", "msg", "type")} for item in error.errors()]
    return JSONResponse({"detail": problems}, status_code=422)


@app.post("/replay/start", status_code=202)
async def start_replay(replay: ReplayDep, options: StartReplay = StartReplay()) -> dict:
    """Clear the previous result and replay the day in the background."""
    try:
        replay.start(options.speed)
    except AlreadyRunning:
        raise HTTPException(409, "A replay is already running.") from None
    return {"replay": replay.state()}


@app.get("/alerts")
async def list_alerts(replay: ReplayDep) -> dict:
    """The alerts raised so far, and how far the replay is."""
    return replay.snapshot()


@app.get("/alerts/{alert_id}/report")
async def read_report(alert_id: str, replay: ReplayDep) -> dict:
    """The research report of one alert, or what it is still waiting for."""
    report = replay.report(alert_id)
    if report is None:
        raise HTTPException(404, "There is no such alert.")
    return report


@app.websocket("/ws/alerts")
async def stream_alerts(websocket: WebSocket, replay: ReplayDep) -> None:
    """Every change as {"seq", "type", "data"}, see the types in app/replay.py.

    A browser opens this first and then loads GET /alerts. It ignores each message whose seq
    is not above the seq of that list. After a lost connection it does both again.
    """
    # Subscribe before accepting: once the browser sees the connection, it misses nothing.
    with replay.feed.subscribe() as messages:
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
