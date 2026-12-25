"""Module 3: the HTTP API of the replay service.

    uvicorn app.api:app

Every endpoint is `async def` on purpose. They all run in one thread and take turns with
the replay, so none of them can see a half-finished change.
"""

from collections.abc import AsyncIterator
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.models import load_config
from app.replay import AlreadyRunning, Clock, Replay
from app.store import Store

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SPEED = 60.0  # the example in the task: 4.5 hours in 4.5 minutes


@dataclass(frozen=True)
class Settings:
    db_file: Path
    data_dir: Path
    config_file: Path
    clock: Clock


def get_settings() -> Settings:
    return Settings(
        db_file=ROOT / "var" / "app.db",
        data_dir=ROOT / "data",
        config_file=ROOT / "config.json",
        clock=Clock(),
    )


async def get_replay(
    settings: Annotated[Settings, Depends(get_settings, scope="lifespan")],
) -> AsyncIterator[Replay]:
    """Created once when the server starts, and shared by all requests."""
    config = load_config(settings.config_file)
    with closing(Store(settings.db_file)) as store:
        replay = Replay(store, config, settings.data_dir, settings.clock)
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
