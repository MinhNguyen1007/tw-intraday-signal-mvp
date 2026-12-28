"""Tests for app/serve.py, which starts the server inside the container.

link:   the log ends with an address that works on this computer.
health: the healthcheck stays out of the log, everything else is in it.

Every test starts the real server in a copy of the project without .env, so it needs neither
Docker nor the internet. Only the address is changed: 0.0.0.0 would open this computer to others.
"""

import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
from http.client import HTTPConnection
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent

START = """
import runpy, sys, uvicorn
run, port = uvicorn.run, int(sys.argv[1])
uvicorn.run = lambda app, **options: run(app, **options | {"host": "127.0.0.1", "port": port})
runpy.run_module("app.serve", run_name="__main__")
"""


class Container:
    def __init__(self, folder, app_port):
        project = folder / "project"
        shutil.copytree(ROOT / "app", project / "app", ignore=shutil.ignore_patterns("__pycache__"))
        shutil.copytree(ROOT / "data", project / "data")
        shutil.copy(ROOT / "config.json", project)

        ours = ("LLM_", "GOOGLE_", "GEMINI_", "OLLAMA_", "TELEGRAM_", "APP_PORT")
        env = {name: value for name, value in os.environ.items() if not name.startswith(ours)}
        if app_port:
            env["APP_PORT"] = app_port

        with socket.socket() as free:
            free.bind(("127.0.0.1", 0))
            self.port = free.getsockname()[1]
        self._console = folder / "console.txt"
        with self._console.open("wb") as output:
            self._process = subprocess.Popen(
                [sys.executable, "-c", START, str(self.port)],
                cwd=project, env=env, stdout=output, stderr=output,
            )  # fmt: skip

    def log(self):
        return self._console.read_text(encoding="utf-8").splitlines()

    def wait_for(self, text):
        deadline = time.monotonic() + 60
        while not any(text in line for line in self.log()):
            assert time.monotonic() < deadline and self._process.poll() is None, self.log()
            time.sleep(0.05)

    def get(self, path):
        connection = HTTPConnection("127.0.0.1", self.port, timeout=10)
        connection.request("GET", path)
        status = connection.getresponse().status
        connection.close()
        return status

    def kill(self):
        self._process.kill()
        self._process.wait()


@pytest.fixture
def start(tmp_path):
    started = []

    def _start(app_port=None):
        started.append(Container(tmp_path, app_port))
        started[-1].wait_for("Open the dashboard")
        return started[-1]

    yield _start
    for container in started:
        container.kill()


@pytest.mark.parametrize("app_port, address", [
    (None, "http://127.0.0.1:8000/"),
    ("8080", "http://127.0.0.1:8080/"),
])  # fmt: skip
def test_link1_the_log_ends_with_the_address_on_this_computer(start, app_port, address):
    server = start(app_port)

    assert server.get("/alerts") == 200  # it is shown only when a browser can connect
    printed = [line for line in server.log() if line and "GET" not in line]
    assert printed[-2:] == [
        "INFO:     Application startup complete.",
        f"  Open the dashboard: {address}",
    ]
    # That address is the one inside the container. No browser can open it.
    assert not any("Uvicorn running on" in line for line in printed)


def test_link2_compose_opens_the_port_that_the_log_names():
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    opened = re.search(r'- "127\.0\.0\.1:(.+):8000"', compose)[1]
    named = re.search(r"^ +APP_PORT: (.+)$", compose, re.MULTILINE)[1]
    assert opened == named == "${APP_PORT:-8000}"


def test_health1_only_the_healthcheck_is_not_logged(start):
    server = start()
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8").replace("\\\n", "")
    _, *arguments = json.loads(re.search(r"^HEALTHCHECK .* CMD (\[.*\])$", dockerfile, re.MULTILINE)[1])
    healthcheck = [sys.executable, *(each.replace("8000", str(server.port)) for each in arguments)]

    assert subprocess.run(healthcheck).returncode == 0
    # The healthcheck needs the same answer, but these come from a person or a browser.
    assert server.get("/alerts") == 200
    assert server.get("/market") == 200
    assert server.get("/alerts/unknown/report") == 404
    assert subprocess.run(healthcheck).returncode == 0
    assert server.get("/alerts?last") == 200

    server.wait_for("/alerts?last")
    requests = [line.split(" - ")[1] for line in server.log() if "GET" in line]
    assert requests == [
        '"GET /alerts HTTP/1.1" 200 OK',
        '"GET /market HTTP/1.1" 200 OK',
        '"GET /alerts/unknown/report HTTP/1.1" 404 Not Found',
        '"GET /alerts?last HTTP/1.1" 200 OK',
    ]
