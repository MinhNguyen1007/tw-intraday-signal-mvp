"""Starts the server inside the container. Without Docker, uvicorn is started directly.

    python -m app.serve

The server is the same. Only its log differs: it ends with a link that works on this computer,
and it leaves out the healthcheck.
"""

import logging
import os
from copy import deepcopy

import uvicorn
from uvicorn.config import LOGGING_CONFIG
from uvicorn.logging import DefaultFormatter

# What the HEALTHCHECK in the Dockerfile asks for, every 30 seconds. It gets the same answer as
# /alerts. The rest only tells it apart from a person who asks for that.
HEALTHCHECK = "/alerts?healthcheck"


class LinkFormatter(DefaultFormatter):
    """Once connections are possible, uvicorn names the address inside the container, which no
    browser can open. This one names the address on this computer instead."""

    def __init__(self, port: str, **options):
        super().__init__(**options)
        self._link = f"\n  Open the dashboard: http://127.0.0.1:{port}/\n"

    def format(self, record: logging.LogRecord) -> str:
        if record.getMessage().startswith("Uvicorn running on"):
            return self._link
        return super().format(record)


def _is_not_healthcheck(record: logging.LogRecord) -> bool:
    _client, _method, path, _http_version, _status = record.args
    return path != HEALTHCHECK


def log_config(port: str) -> dict:
    """That of uvicorn with these two changes. `port` is the one on this computer."""
    config = deepcopy(LOGGING_CONFIG)
    config["formatters"]["default"] |= {"()": LinkFormatter, "port": port}
    config["loggers"]["uvicorn.access"]["filters"] = [_is_not_healthcheck]
    return config


if __name__ == "__main__":
    uvicorn.run(
        "app.api:app",
        # Needed inside a container. docker-compose.yml opens the port only to this computer.
        host="0.0.0.0",
        port=8000,
        timeout_graceful_shutdown=3,
        log_config=log_config(os.environ.get("APP_PORT", "8000")),
    )
