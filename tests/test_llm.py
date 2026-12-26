"""Tests for app/llm.py and app/try_llm.py: Gemini and Ollama, chosen in .env.

No test needs the internet, a key or Ollama. Two small HTTP servers on this machine
pretend to be Gemini and Ollama, and the real client libraries talk to them. So a test
can count the requests that really left the program, also those of a hidden retry.

cfg: what .env decides.          call: one request per answer, and every way to fail.
who: the line at the start.      again: asking again when the service is overloaded.
json: how the answer is read.    key: the API key stays secret.
env: reading the .env file.      cli: the command that tries it out.
"""

import asyncio
import io
import json
import logging
import os
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from dotenv import dotenv_values
from test_report import (
    ALERT,
    ALERT_ID,
    BAD,
    GOOD,
    NEWS,
    assert_passes_the_gate,
    careful_writer,
    outcome,
)

from app import report as report_module, try_llm
from app.llm import InvalidSettings, connect_llm, read_env
from app.report import LLM, write_report

ROOT = Path(__file__).resolve().parent.parent
KEY = "test-key-SECRET-123"
BOTH = ["gemini", "ollama"]


# --- The two pretended services -------------------------------------------


class Status:
    """An HTTP error. The body repeats the key, as a careless server might."""

    def __init__(self, code):
        self.code = code


HANG = "accept the request and never answer"
DRIP = "send a little all the time and never finish"
DROP = "close the connection without an answer"
HTML = "answer with a web page"
REDIRECT = "send the client to another address"


class FakeServer:
    """Speaks like Gemini or Ollama and keeps every request.

    A reply is the text the model writes, a function that makes it from the prompt, or
    one of the troubles above. Requests after the last reply are counted too.
    """

    def __init__(self, provider):
        self.provider = provider
        self.replies = []
        self.requests = []
        self.released = threading.Event()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                fake.requests.append({"path": self.path, "headers": self.headers, "body": body})
                number = len(fake.requests)
                fake.answer(self, fake.replies[number - 1] if number <= len(fake.replies) else "")

            def log_message(self, *args):
                pass

        self.http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.http.server_port}"
        threading.Thread(target=self.http.serve_forever, args=(0.01,), daemon=True).start()

    def close(self):
        self.released.set()
        self.http.shutdown()
        self.http.server_close()

    def prompt(self, number=0):
        body = self.requests[number]["body"]
        if self.provider == "gemini":
            return body["contents"][0]["parts"][0]["text"]
        return body["messages"][0]["content"]

    def message(self, text):
        """The bytes of a complete, successful answer."""
        if self.provider == "gemini":
            content = {"role": "model", "parts": [{"text": text}]}
            answer = {"candidates": [{"content": content, "finishReason": "STOP", "index": 0}]}
            return json.dumps(answer).encode()
        # Ollama sends one JSON object per line. The text comes in two pieces here.
        half = len(text) // 2
        lines = [
            {"message": {"role": "assistant", "content": text[:half]}, "done": False},
            {"message": {"role": "assistant", "content": text[half:]}, "done": False},
            {"message": {"role": "assistant", "content": ""}, "done": True, "done_reason": "stop"},
        ]
        head = {"model": "m", "created_at": "2026-12-23T01:15:10Z"}
        return "".join(json.dumps({**head, **line}) + "\n" for line in lines).encode()

    def answer(self, handler, reply):
        if reply is DROP:
            handler.connection.shutdown(socket.SHUT_RDWR)
            return
        if reply is HANG:
            self.released.wait(30)
            return
        if reply is REDIRECT:
            handler.send_response(307)
            handler.send_header("Location", self.url + "/elsewhere")
            handler.send_header("Content-Length", "0")
            handler.end_headers()
            return
        if reply is DRIP:
            handler.send_response(200)
            handler.end_headers()
            first_line = self.message("  ").split(b"\n")[0] + b"\n"
            piece = b" " if self.provider == "gemini" else first_line
            try:
                while not self.released.wait(0.02):
                    handler.wfile.write(piece)
            except OSError:
                pass  # the client has hung up, as it should
            return

        code = reply.code if isinstance(reply, Status) else 200
        if isinstance(reply, Status):
            key = handler.headers.get("x-goog-api-key", KEY)
            text = f"the key {key} is not good"
            error = {"code": code, "message": text, "status": "FAILED"}
            data = json.dumps({"error": error if self.provider == "gemini" else text}).encode()
        elif reply is HTML:
            data = b"<html><body>Welcome to the router</body></html>"
        else:
            text = reply(self.prompt(-1)) if callable(reply) else reply
            data = self.message(text if isinstance(text, str) else json.dumps(text))
        handler.send_response(code)
        handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(data)))
        handler.end_headers()
        handler.wfile.write(data)


@pytest.fixture(autouse=True)
def looked_up(monkeypatch):
    """Refuse every address but 127.0.0.1, and tell which ones were wanted."""
    wanted = []
    real = socket.getaddrinfo

    def only_this_machine(host, port, *args, **kwargs):
        name = host.decode() if isinstance(host, bytes) else host
        if name == "127.0.0.1":
            return real(host, port, *args, **kwargs)
        wanted.append((name, port))
        raise socket.gaierror("a test tried to use the network")

    monkeypatch.setattr(socket, "getaddrinfo", only_this_machine)
    # Every client loads all TLS certificates, which takes longer than the rest of the test.
    # The pretended services speak plain HTTP and never use them.
    monkeypatch.setattr(ssl.SSLContext, "load_verify_locations", lambda *args, **kwargs: None)
    monkeypatch.setenv("LANGSMITH_TRACING", "false")
    return wanted


@pytest.fixture(autouse=True)
def no_pause(monkeypatch):
    """Ask again at once. How long the real pauses are is tested in test_report.py."""
    without = report_module.RETRY._replace(initial_interval=0, jitter=False)
    monkeypatch.setattr(report_module, "RETRY", without)


@pytest.fixture
def servers(monkeypatch):
    """Both services run in every test, so a request to the wrong one is noticed."""
    running = {name: FakeServer(name) for name in BOTH}
    # Google's own library reads this variable. The app has no setting for it.
    monkeypatch.setenv("GOOGLE_GEMINI_BASE_URL", running["gemini"].url)
    yield running
    for server in running.values():
        server.close()


@pytest.fixture
def ask(servers):
    """Write the report of ALERT with a provider that gives the prepared replies."""

    def _ask(provider, *replies, **changes):
        servers[provider].replies = replies
        llm = connect_llm(settings(servers, provider, **changes))
        result = asyncio.run(write_report(ALERT, NEWS, llm))

        (other,) = set(BOTH) - {provider}
        assert servers[other].requests == []  # nobody ever switches to the other one
        assert_passes_the_gate(result, ALERT, NEWS)
        return result

    return _ask


def settings(servers, provider, **changes):
    """A .env in which both providers are filled in completely."""
    return {
        "LLM_PROVIDER": provider,
        "LLM_TIMEOUT_SEC": "10",
        "GOOGLE_API_KEY": KEY,
        "GEMINI_MODEL": "gemini-3.8-flash",
        "OLLAMA_BASE_URL": servers["ollama"].url,
        "OLLAMA_MODEL": "granite4:3b",
        **changes,
    }


# --- cfg: what .env decides -----------------------------------------------


@pytest.mark.parametrize("blank", ["", "   ", None])
def test_cfg1_without_a_provider_the_report_is_the_template(servers, blank):
    # Everything else is filled in. Only LLM_PROVIDER decides.
    llm = connect_llm(settings(servers, blank))
    result = asyncio.run(write_report(ALERT, NEWS, llm))

    assert outcome(result) == ("FALLBACK", "NO_PROVIDER", 0)
    assert result["provider"] is None
    assert servers["gemini"].requests == servers["ollama"].requests == []


def test_cfg1_an_empty_environment_works_too():
    assert connect_llm({}) is None


# The last one: somebody pasted the key into the wrong line.
@pytest.mark.parametrize("typo", ["gemni", "olama", "openai", "gemini,ollama", KEY])
def test_cfg2_a_mistyped_provider_is_an_error_at_the_start(servers, typo):
    with pytest.raises(InvalidSettings) as error:
        connect_llm(settings(servers, typo))

    message = str(error.value)
    assert "LLM_PROVIDER" in message
    assert "gemini" in message and "ollama" in message
    assert KEY not in message


@pytest.mark.parametrize("name", ["Gemini", " OLLAMA "])
def test_cfg2_capital_letters_and_spaces_are_no_mistake(servers, name):
    assert connect_llm(settings(servers, name)).provider == name.strip().lower()


@pytest.mark.parametrize("blank", ["", "  ", None])
@pytest.mark.parametrize(
    ("provider", "missing", "reason"),
    [
        ("gemini", ["GOOGLE_API_KEY"], "NO_API_KEY"),
        ("gemini", ["GEMINI_MODEL"], "NO_MODEL"),
        ("gemini", ["GOOGLE_API_KEY", "GEMINI_MODEL"], "NO_API_KEY"),  # the first thing to fix
        ("ollama", ["OLLAMA_MODEL"], "NO_MODEL"),
    ],
)
def test_cfg3_a_missing_key_or_model_gives_the_template(
    ask, servers, provider, missing, reason, blank
):
    result = ask(provider, **dict.fromkeys(missing, blank))

    assert outcome(result) == ("FALLBACK", reason, 0)
    assert result["provider"] == provider  # the one that was chosen
    assert servers[provider].requests == []


def test_cfg3_a_key_is_only_needed_for_gemini(ask):
    result = ask("ollama", json.dumps(GOOD), GOOGLE_API_KEY="", GEMINI_MODEL="")

    assert outcome(result) == ("VERIFIED", None, 1)


def test_cfg4_the_model_name_comes_from_env(ask, servers):
    ask("gemini", json.dumps(GOOD), GEMINI_MODEL="gemini-9-tiny")
    assert servers["gemini"].requests[0]["path"] == "/v1beta/models/gemini-9-tiny:generateContent"


def test_cfg4_the_ollama_model_and_address_come_from_env(ask, servers):
    ask("ollama", json.dumps(GOOD), OLLAMA_MODEL="tiny:1b")

    (request,) = servers["ollama"].requests
    assert request["path"] == "/api/chat"
    assert request["body"]["model"] == "tiny:1b"


@pytest.mark.parametrize("provider", BOTH)
@pytest.mark.parametrize(("text", "seconds"), [("90", 90), ("0.5", 0.5), (" 5 ", 5), ("", 60)])
def test_cfg5_the_time_limit_comes_from_env_and_is_60_seconds_by_default(
    servers, provider, text, seconds
):
    assert connect_llm(settings(servers, provider, LLM_TIMEOUT_SEC=text)).timeout_sec == seconds


@pytest.mark.parametrize("text", ["soon", "60s", "0", "-5", "nan", "inf", "1,5", KEY])
def test_cfg5_a_senseless_time_limit_is_an_error_at_the_start(servers, text):
    with pytest.raises(InvalidSettings, match="LLM_TIMEOUT_SEC") as error:
        connect_llm(settings(servers, "ollama", LLM_TIMEOUT_SEC=text))

    assert KEY not in str(error.value)
    assert error.value.__cause__ is None  # a traceback would show the text again


@pytest.mark.parametrize(
    ("provider", "address"),
    [("gemini", ("generativelanguage.googleapis.com", 443)), ("ollama", ("localhost", 11434))],
)
def test_cfg6_the_addresses_used_when_nothing_is_set(
    ask, looked_up, monkeypatch, provider, address
):
    monkeypatch.delenv("GOOGLE_GEMINI_BASE_URL")

    result = ask(provider, OLLAMA_BASE_URL="")

    assert looked_up == [address]
    # The test network refuses it. That is also what a computer without internet does.
    assert outcome(result) == ("FALLBACK", "LLM_ERROR", 1)


@pytest.mark.parametrize(
    "address",
    ["localhost", "localhost:11434", "ftp://localhost", "http://", "http://[bad", "http://a:b"],
)
def test_cfg7_a_senseless_ollama_address_is_an_error_at_the_start(servers, address):
    # The library would quietly use localhost instead of "http://a:b".
    with pytest.raises(InvalidSettings, match="OLLAMA_BASE_URL"):
        connect_llm(settings(servers, "ollama", OLLAMA_BASE_URL=address))


def test_cfg7_the_ollama_address_does_not_matter_for_gemini(ask):
    result = ask("gemini", json.dumps(GOOD), OLLAMA_BASE_URL="nonsense")

    assert outcome(result) == ("VERIFIED", None, 1)


@pytest.mark.parametrize("provider", BOTH)
def test_cfg8_a_failing_provider_is_not_replaced_by_the_other_one(servers, provider):
    (other,) = set(BOTH) - {provider}
    servers[provider].replies = [Status(500)] * 3
    servers[other].replies = [json.dumps(GOOD)]  # it would work, and it must not be asked

    llm = connect_llm(settings(servers, provider))
    result = asyncio.run(write_report(ALERT, NEWS, llm))

    assert outcome(result) == ("FALLBACK", "LLM_ERROR", 1)
    assert result["provider"] == provider
    assert servers[other].requests == []


# --- who: the line at the start, and switching between the two ------------

MODELS = {"gemini": "gemini-3.8-flash", "ollama": "granite4:3b"}


def reports_lines(caplog):
    return [r.getMessage() for r in caplog.records if r.getMessage().startswith("Reports:")]


@pytest.mark.parametrize("provider", BOTH)
def test_who1_the_log_names_the_provider_and_the_model(servers, caplog, provider):
    with caplog.at_level(logging.DEBUG):
        connect_llm(settings(servers, provider))

    # Both are filled in, but only the chosen one is named.
    assert reports_lines(caplog) == [f"Reports: written by {provider}, model {MODELS[provider]}"]
    assert KEY not in caplog.text


@pytest.mark.parametrize(
    ("changes", "line"),
    [
        ({"LLM_PROVIDER": ""}, "Reports: no AI, every report is a template"),
        (
            {"LLM_PROVIDER": "gemini", "GOOGLE_API_KEY": ""},
            "Reports: no AI, because GOOGLE_API_KEY is missing in .env",
        ),
        (
            {"LLM_PROVIDER": "gemini", "GEMINI_MODEL": " "},
            "Reports: no AI, because GEMINI_MODEL is missing in .env",
        ),
        (
            {"LLM_PROVIDER": "ollama", "OLLAMA_MODEL": ""},
            "Reports: no AI, because OLLAMA_MODEL is missing in .env",
        ),
    ],
    ids=["none", "no key", "no gemini model", "no ollama model"],
)
def test_who2_without_a_usable_llm_the_log_says_why(servers, caplog, changes, line):
    connect_llm(settings(servers, "gemini", **changes))

    assert reports_lines(caplog) == [line]
    assert KEY not in caplog.text


# Real keys have capital letters, the names of Gemini models have none.
@pytest.mark.parametrize("pasted", ["AIzaSyMadeUp-1234", f"models/{KEY}"])
@pytest.mark.parametrize("provider", BOTH)
def test_who3_a_key_pasted_into_the_line_of_the_model_is_not_logged(
    servers, caplog, provider, pasted
):
    lines = {"GOOGLE_API_KEY": pasted.removeprefix("models/"), "GEMINI_MODEL": pasted}
    if provider == "gemini":  # the two lines are swapped, so nothing else gives the key away
        lines["GOOGLE_API_KEY"] = "gemini-3.8-flash"

    connect_llm(settings(servers, provider, **lines, OLLAMA_MODEL=pasted))

    name = {"gemini": "GEMINI_MODEL", "ollama": "OLLAMA_MODEL"}[provider]
    assert reports_lines(caplog) == [
        f"Reports: written by {provider}, but {name} in .env does not look like a model"
    ]
    assert pasted not in caplog.text


def test_who4_an_ollama_model_may_have_capital_letters(servers, caplog):
    model = "hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M"

    connect_llm(settings(servers, "ollama", OLLAMA_MODEL=model))

    assert reports_lines(caplog) == [f"Reports: written by ollama, model {model}"]


ENV_WITH_BOTH = """\
LLM_PROVIDER={provider}
GOOGLE_API_KEY={key}
GEMINI_MODEL=gemini-3.8-flash
OLLAMA_BASE_URL={ollama}
OLLAMA_MODEL=granite4:3b
"""


def test_who5_only_the_line_llm_provider_decides(servers, env_file, caplog):
    def write_a_report(provider):
        for server in servers.values():
            server.requests.clear()
            server.replies = [json.dumps(GOOD)]
        caplog.clear()
        text = ENV_WITH_BOTH.format(provider=provider, key=KEY, ollama=servers["ollama"].url)
        llm = connect_llm(read_env(env_file(text)))
        result = asyncio.run(write_report(ALERT, NEWS, llm))
        asked = {name: len(server.requests) for name, server in servers.items()}
        return result["provider"], outcome(result)[0], asked, reports_lines(caplog)

    # There and back, and the template in between.
    gemini = ("gemini", "VERIFIED", {"gemini": 1, "ollama": 0},
              ["Reports: written by gemini, model gemini-3.8-flash"])  # fmt: skip
    ollama = ("ollama", "VERIFIED", {"gemini": 0, "ollama": 1},
              ["Reports: written by ollama, model granite4:3b"])  # fmt: skip
    nobody = (None, "FALLBACK", {"gemini": 0, "ollama": 0},
              ["Reports: no AI, every report is a template"])  # fmt: skip
    assert write_a_report("gemini") == gemini
    assert write_a_report("ollama") == ollama
    assert write_a_report("") == nobody
    assert write_a_report("gemini") == gemini


@pytest.mark.parametrize(
    ("provider", "name", "model"),
    [("gemini", "GEMINI_MODEL", "gemini-9-tiny"), ("ollama", "OLLAMA_MODEL", "tiny:1b")],
)
def test_who6_another_model_is_asked_and_named(ask, servers, caplog, provider, name, model):
    ask(provider, json.dumps(GOOD), **{name: model})

    (request,) = servers[provider].requests
    asked = request["path"] if provider == "gemini" else request["body"]["model"]
    assert model in asked and MODELS[provider] not in asked
    assert reports_lines(caplog) == [f"Reports: written by {provider}, model {model}"]


@pytest.mark.parametrize("provider", [*BOTH, ""])
def test_who7_a_real_server_says_it_in_the_console(tmp_path, provider):
    """As test_mode5 in test_bot.py: whether a line can be seen depends on the real console."""
    project = tmp_path / "project"
    shutil.copytree(ROOT / "app", project / "app", ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copytree(ROOT / "data", project / "data")
    shutil.copy(ROOT / "config.json", project)
    text = ENV_WITH_BOTH.format(provider=provider, key=KEY, ollama="http://127.0.0.1:9")
    (project / ".env").write_text(text, encoding="utf-8")
    ours = ("LLM_", "GOOGLE_", "GEMINI_", "OLLAMA_", "TELEGRAM_")
    env = {name: value for name, value in os.environ.items() if not name.startswith(ours)}
    console = tmp_path / "console.txt"

    with console.open("wb") as output:
        server = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app.api:app", "--port", "0", "--log-level", "debug"],
            cwd=project, env=env, stdout=output, stderr=output,
        )  # fmt: skip
        try:
            deadline = time.monotonic() + 60
            while b"startup complete" not in console.read_bytes():
                assert time.monotonic() < deadline and server.poll() is None
                time.sleep(0.05)
        finally:
            server.kill()
            server.wait()

    printed = console.read_text(encoding="utf-8")
    expected = {
        "gemini": "Reports: written by gemini, model gemini-3.8-flash",
        "ollama": "Reports: written by ollama, model granite4:3b",
        "": "Reports: no AI, every report is a template",
    }
    assert [line for line in printed.splitlines() if "Reports:" in line] == [expected[provider]]
    assert KEY not in printed


# --- call: one request per answer, and every way to fail ------------------


@pytest.mark.parametrize("provider", BOTH)
def test_call1_a_correct_answer_needs_one_request(ask, servers, provider):
    result = ask(provider, json.dumps(GOOD))

    assert outcome(result) == ("VERIFIED", None, 1)
    assert result["provider"] == provider
    assert result["claims"] == GOOD["claims"]
    assert len(servers[provider].requests) == 1


@pytest.mark.parametrize("provider", BOTH)
def test_call2_a_wrong_answer_is_rewritten_with_a_second_request(ask, servers, provider):
    result = ask(provider, json.dumps(BAD), json.dumps(GOOD))

    assert outcome(result) == ("VERIFIED", None, 2)
    assert len(servers[provider].requests) == 2
    first, second = servers[provider].prompt(0), servers[provider].prompt(1)
    assert second.startswith(first)
    assert "<problems>" in second and "<problems>" not in first


@pytest.mark.parametrize("provider", BOTH)
def test_call2_there_is_never_a_third_request(ask, servers, provider):
    result = ask(provider, json.dumps(BAD), json.dumps(BAD), json.dumps(GOOD))

    assert outcome(result) == ("FALLBACK", "VERIFICATION_FAILED", 2)
    assert len(servers[provider].requests) == 2


# 400/401/403: a wrong key. 404: a wrong model name, or Ollama has not pulled it. 429: out of
# quota. The Google library would try 408 and 429 again on its own. For 5xx see "again" below.
@pytest.mark.parametrize("code", [400, 401, 403, 404, 408, 429])
@pytest.mark.parametrize("provider", BOTH)
def test_call3_an_http_error_is_not_tried_again(ask, servers, provider, code):
    result = ask(provider, Status(code), json.dumps(GOOD))

    assert outcome(result) == ("FALLBACK", "LLM_ERROR", 1)
    assert len(servers[provider].requests) == 1


@pytest.mark.parametrize("trouble", [DROP, HTML, REDIRECT])
@pytest.mark.parametrize("provider", BOTH)
def test_call3_a_broken_connection_is_not_tried_again(ask, servers, provider, trouble):
    result = ask(provider, trouble, json.dumps(GOOD))

    assert outcome(result) == ("FALLBACK", "LLM_ERROR", 1)
    assert len(servers[provider].requests) == 1


@pytest.mark.parametrize("provider", BOTH)
def test_call3_an_error_during_the_rewrite_ends_it_too(ask, servers, provider):
    result = ask(provider, json.dumps(BAD), Status(429), json.dumps(GOOD))

    assert outcome(result) == ("FALLBACK", "LLM_ERROR", 2)
    assert len(servers[provider].requests) == 2


@pytest.mark.parametrize("provider", BOTH)
def test_call4_a_service_that_is_switched_off(servers, provider):
    llm = connect_llm(settings(servers, provider))
    servers[provider].close()  # nothing listens on this port any more

    result = asyncio.run(write_report(ALERT, NEWS, llm))

    assert outcome(result) == ("FALLBACK", "LLM_ERROR", 1)
    assert_passes_the_gate(result, ALERT, NEWS)


# DRIP: a limit on the silence between two pieces would never end this one.
@pytest.mark.parametrize("trouble", [HANG, DRIP])
@pytest.mark.parametrize("before", [(), (json.dumps(BAD),)])
@pytest.mark.parametrize("provider", BOTH)
def test_call5_a_slow_service_is_stopped(ask, servers, provider, before, trouble):
    started = time.perf_counter()
    result = ask(provider, *before, trouble, json.dumps(GOOD), LLM_TIMEOUT_SEC="0.5")
    seconds = time.perf_counter() - started

    calls = len(before) + 1
    assert outcome(result) == ("FALLBACK", "LLM_TIMEOUT", calls)
    assert len(servers[provider].requests) == calls
    assert seconds < 10  # the server would wait for 30


@pytest.mark.parametrize("provider", BOTH)
def test_call6_one_connection_serves_many_reports_at_the_same_time(servers, provider):
    servers[provider].replies = [careful_writer] * 5
    llm = connect_llm(settings(servers, provider))

    async def five_reports():
        return await asyncio.gather(*[write_report(ALERT, NEWS, llm) for _ in range(5)])

    results = asyncio.run(five_reports())

    assert [outcome(result) for result in results] == [("VERIFIED", None, 1)] * 5
    assert len(servers[provider].requests) == 5


def test_call7_a_variable_of_the_library_cannot_switch_to_its_beta_api(
    ask, servers, monkeypatch
):
    monkeypatch.setenv("LANGCHAIN_GOOGLE_USE_INTERACTIONS_API", "true")

    assert outcome(ask("gemini", json.dumps(GOOD))) == ("VERIFIED", None, 1)
    (request,) = servers["gemini"].requests
    assert request["path"] == "/v1beta/models/gemini-3.8-flash:generateContent"


# --- again: asking again when the service is overloaded -------------------

# The server has a trouble that may be over in a moment. Everything else would fail again.
TEMPORARY = [500, 502, 503, 504]


@pytest.mark.parametrize("code", TEMPORARY)
@pytest.mark.parametrize("provider", BOTH)
def test_again1_a_temporary_error_is_followed_by_the_same_request(ask, servers, provider, code):
    result = ask(provider, Status(code), json.dumps(GOOD))

    # Two requests but one draft: this was no rewrite.
    assert outcome(result) == ("VERIFIED", None, 1)
    first, second = servers[provider].requests
    assert second["path"] == first["path"]
    assert second["body"] == first["body"]


# 3 requests = the first one and two more. With the retries of the Google library on top of
# ours it would be 3 * 6 = 18.
@pytest.mark.parametrize("provider", BOTH)
def test_again2_at_most_twice(ask, servers, provider):
    result = ask(provider, Status(503), Status(500), json.dumps(GOOD))
    assert outcome(result) == ("VERIFIED", None, 1)
    assert len(servers[provider].requests) == 3

    servers[provider].requests.clear()
    result = ask(provider, *[Status(503)] * 3, json.dumps(GOOD))
    assert outcome(result) == ("FALLBACK", "LLM_ERROR", 1)
    assert len(servers[provider].requests) == 3


@pytest.mark.parametrize("provider", BOTH)
def test_again3_a_wrong_draft_is_still_rewritten_only_once(ask, servers, provider):
    bad, good = json.dumps(BAD), json.dumps(GOOD)

    # Each of the two drafts may be asked for again.
    result = ask(provider, Status(503), bad, Status(503), Status(503), good)
    assert outcome(result) == ("VERIFIED", None, 2)
    assert len(servers[provider].requests) == 5
    assert ["<problems>" in servers[provider].prompt(n) for n in range(5)] == [
        False, False, True, True, True,
    ]  # fmt: skip

    # But an error in between is no reason for a third draft.
    servers[provider].requests.clear()
    result = ask(provider, Status(503), bad, Status(503), bad, good)
    assert outcome(result) == ("FALLBACK", "VERIFICATION_FAILED", 2)
    assert len(servers[provider].requests) == 4


@pytest.mark.parametrize(
    ("trouble", "reason"),
    [(Status(429), "LLM_ERROR"), (Status(404), "LLM_ERROR"), (DROP, "LLM_ERROR"),
     (HANG, "LLM_TIMEOUT")],
    ids=["429", "404", "drop", "hang"],
)  # fmt: skip
@pytest.mark.parametrize("provider", BOTH)
def test_again4_another_error_ends_it_at_once(ask, servers, provider, trouble, reason):
    seconds = "0.5" if trouble is HANG else "10"

    result = ask(provider, Status(503), trouble, json.dumps(GOOD), LLM_TIMEOUT_SEC=seconds)

    assert outcome(result) == ("FALLBACK", reason, 1)
    assert len(servers[provider].requests) == 2


@pytest.mark.parametrize("provider", BOTH)
def test_again5_the_log_has_one_line_for_each_time(ask, caplog, provider):
    with caplog.at_level(logging.DEBUG):
        ask(provider, Status(503), Status(500), json.dumps(GOOD))

    lines = [r.getMessage() for r in caplog.records if "asking again" in r.getMessage()]
    assert lines == [
        f"{ALERT_ID}: {provider} answered HTTP 503, asking again in a moment (1 of 2)",
        f"{ALERT_ID}: {provider} answered HTTP 500, asking again in a moment (2 of 2)",
    ]
    # LangGraph has a line of its own, with the text of the error. It must not appear.
    assert "is not good" not in caplog.text and KEY not in caplog.text


# --- json: how the answer is asked for and read ---------------------------


def test_json1_gemini_is_asked_for_the_structure_and_keeps_its_temperature(ask, servers):
    # Google: "temperature, top_p and top_k are deprecated. Remove these parameters."
    # The library adds 0.7 on its own for the names it does not know as Gemini 3.
    for model in ["gemini-3.8-flash", "gemini-flash-latest", "gemini-2.5-flash-lite"]:
        servers["gemini"].requests.clear()
        ask("gemini", json.dumps(GOOD), GEMINI_MODEL=model)

        (request,) = servers["gemini"].requests
        options = request["body"]["generationConfig"]
        assert options["responseMimeType"] == "application/json"
        assert_asks_for_claims(options["responseJsonSchema"])
        assert not {"temperature", "topP", "topK"} & set(options)


def test_json1_ollama_is_asked_for_the_structure_and_keeps_its_temperature(ask, servers):
    ask("ollama", json.dumps(GOOD))

    (request,) = servers["ollama"].requests
    body = request["body"]
    assert_asks_for_claims(body["format"])
    assert body["think"] is False
    # Without this a small GPU reads 4,096 tokens, and a rewrite prompt can be longer.
    assert body["options"] == {"num_ctx": 8192}


def assert_asks_for_claims(schema):
    """The structure of an answer, whether or not a library has unfolded the $ref."""
    assert schema["required"] == ["claims"]
    claim = schema["properties"]["claims"]["items"]
    if "$ref" in claim:
        claim = schema["$defs"][claim["$ref"].split("/")[-1]]
    assert claim["required"] == ["text", "fields", "citations"]
    assert claim["properties"]["fields"]["items"]["type"] == "string"


@pytest.mark.parametrize("provider", BOTH)
def test_json2_both_providers_get_the_same_prompt_and_nothing_else(ask, servers, provider):
    ask(provider, json.dumps(GOOD))

    prompt = servers[provider].prompt()
    assert prompt.startswith("You write a short internal research note")
    assert ALERT_ID in prompt
    assert "Secret" not in json.dumps(servers[provider].requests[0]["body"])  # future news
    body = servers[provider].requests[0]["body"]
    assert len(body["contents" if provider == "gemini" else "messages"]) == 1


READABLE = {
    "plain": json.dumps(GOOD),
    "with line breaks": json.dumps(GOOD, indent=2),
    "in a code block": f"```json\n{json.dumps(GOOD, indent=2)}\n```",
    "in a code block without a name": f"```\n{json.dumps(GOOD)}\n```",
    "with words around it": f"Sure! Here is the note:\n{json.dumps(GOOD)}\nHope this helps {{:-)}}",
    "with another object": f'For {{"symbol": "2330"}} I wrote:\n{json.dumps(GOOD)}',
    "with thoughts before it": f"<think>The {{net}} is negative.</think>\n{json.dumps(GOOD)}",
}


@pytest.mark.parametrize("text", READABLE.values(), ids=READABLE)
@pytest.mark.parametrize("provider", BOTH)
def test_json3_the_answer_is_found_inside_other_text(ask, servers, provider, text):
    result = ask(provider, text)

    assert outcome(result) == ("VERIFIED", None, 1)
    assert result["claims"] == GOOD["claims"]


UNREADABLE = {
    "words only": "I cannot help with that.",
    "cut off": json.dumps(GOOD)[:-20],
    "an empty object": "{}",
    "null": "null",
    "a list": json.dumps(GOOD["claims"]),
    # Nobody can tell which one is meant.
    "two answers": f"{json.dumps(GOOD)}\n{json.dumps(GOOD)}",
}


@pytest.mark.parametrize("text", UNREADABLE.values(), ids=UNREADABLE)
@pytest.mark.parametrize("provider", BOTH)
def test_json4_an_unreadable_answer_is_one_wrong_answer(ask, servers, provider, text):
    assert outcome(ask(provider, text, json.dumps(GOOD))) == ("VERIFIED", None, 2)
    assert "structure" in servers[provider].prompt(1).split("<problems>")[1]


@pytest.mark.parametrize("text", [*UNREADABLE.values(), "", "  \n", "{" * 5000, "[" * 5000])
@pytest.mark.parametrize("provider", BOTH)
def test_json5_an_unreadable_answer_never_stops_the_program(ask, servers, provider, text):
    result = ask(provider, text, text, json.dumps(GOOD))

    assert outcome(result)[:2] == ("FALLBACK", "LLM_ERROR")
    assert result["attempts"] == len(servers[provider].requests) <= 2


@pytest.mark.parametrize("provider", BOTH)
def test_json6_a_wrong_number_inside_a_code_block_is_still_caught(ask, provider):
    # Finding the JSON must not become a way around the gate.
    wrong = f"```json\n{json.dumps(BAD)}\n```"

    assert outcome(ask(provider, wrong, wrong)) == ("FALLBACK", "VERIFICATION_FAILED", 2)


# --- key: the API key stays secret ----------------------------------------


def test_key1_the_key_travels_in_a_header_and_nowhere_else(ask, servers):
    ask("gemini", json.dumps(GOOD))

    (request,) = servers["gemini"].requests
    assert request["headers"]["x-goog-api-key"] == KEY
    assert KEY not in request["path"]  # addresses end up in logs
    assert KEY not in json.dumps(request["body"])


@pytest.mark.parametrize("reply", [json.dumps(GOOD), json.dumps(BAD), Status(400), Status(429),
                                   Status(500), DROP, HTML, REDIRECT, HANG])  # fmt: skip
@pytest.mark.parametrize("provider", BOTH)
def test_key2_the_key_is_in_no_log_and_no_report(ask, caplog, capfd, provider, reply):
    # The server repeats the key in its error text. All libraries log everything.
    with caplog.at_level(logging.DEBUG):
        result = ask(provider, reply, reply, LLM_TIMEOUT_SEC="0.5" if reply is HANG else "10")

    printed = "".join(capfd.readouterr())
    assert caplog.records  # the log was really on
    assert KEY not in caplog.text + printed + json.dumps(result)


@pytest.mark.parametrize(
    ("provider", "code", "name"),
    [
        ("gemini", 401, "GoogleAuthenticationError"),
        ("gemini", 404, "GoogleModelNotFoundError"),
        ("gemini", 429, "GoogleRateLimitError"),
        ("ollama", 404, "ResponseError"),
    ],
)
def test_key2_the_log_names_the_kind_of_error(ask, caplog, provider, code, name):
    # Only the type, but it already tells an empty quota from a wrong key.
    ask(provider, Status(code))

    assert f"the LLM call failed with {name}" in caplog.text


def test_key3_the_connected_llm_does_not_show_the_key(servers):
    assert KEY not in repr(connect_llm(settings(servers, "gemini")))


@pytest.mark.parametrize("key", ["khóa-của-tôi", "two\nlines"])
def test_key4_a_key_that_cannot_be_sent_is_an_ordinary_error(ask, servers, caplog, key):
    result = ask("gemini", json.dumps(GOOD), GOOGLE_API_KEY=key)

    assert outcome(result) == ("FALLBACK", "LLM_ERROR", 1)
    assert servers["gemini"].requests == []
    assert key not in caplog.text


# --- env: reading the .env file -------------------------------------------


@pytest.fixture
def env_file(tmp_path, monkeypatch):
    for name in ("LLM_PROVIDER", "LLM_TIMEOUT_SEC", "GOOGLE_API_KEY", "GEMINI_MODEL",
                 "OLLAMA_BASE_URL", "OLLAMA_MODEL"):  # fmt: skip
        monkeypatch.delenv(name, raising=False)

    def write(content):
        path = tmp_path / ".env"
        path.write_bytes(content.encode())
        return path

    return write


def test_env1_the_file_is_read_and_a_real_variable_wins(env_file, monkeypatch):
    path = env_file("# comment\nLLM_PROVIDER=ollama\nOLLAMA_MODEL=from-file\n")
    monkeypatch.setenv("OLLAMA_MODEL", "from-system")  # as Docker sets it

    env = read_env(path)

    assert env["LLM_PROVIDER"] == "ollama"
    assert env["OLLAMA_MODEL"] == "from-system"


def test_env2_no_file_is_fine(tmp_path, env_file):
    assert connect_llm(read_env(tmp_path / "missing")) is None


def test_env3_the_invisible_mark_of_windows_editors_is_ignored(env_file):
    # Some editors put \ufeff at the start. The first setting would silently be lost.
    assert read_env(env_file("\ufeffLLM_PROVIDER=ollama\r\n"))["LLM_PROVIDER"] == "ollama"


def test_env4_a_key_is_taken_literally(env_file):
    assert read_env(env_file("GOOGLE_API_KEY=a${HOME}b\n"))["GOOGLE_API_KEY"] == "a${HOME}b"


def test_env5_the_key_does_not_leak_into_the_system_environment(env_file, monkeypatch):
    read_env(env_file(f"GOOGLE_API_KEY={KEY}\n"))

    assert KEY not in os.environ.values()


def test_env6_the_example_file_is_complete_and_empty():
    example = ROOT / ".env.example"

    assert dotenv_values(example) == {
        "LLM_PROVIDER": "",
        "LLM_TIMEOUT_SEC": "",
        "GOOGLE_API_KEY": "",
        "GEMINI_MODEL": "",
        "OLLAMA_BASE_URL": "",
        "OLLAMA_MODEL": "",
        "TELEGRAM_BOT_TOKEN": "",
        "TELEGRAM_CHAT_ID": "",
    }
    assert example.read_text(encoding="utf-8").isascii()  # English comments
    assert connect_llm(dotenv_values(example)) is None


def test_env7_git_ignores_every_env_file_but_the_example():
    # Notepad likes to save ".env.txt", and people keep copies such as ".env.bak".
    rules = (ROOT / ".gitignore").read_text(encoding="utf-8").split()

    assert ".env*" in rules
    assert rules.index("!.env.example") > rules.index(".env*")


# --- cli: the command that tries it out -----------------------------------


def test_cli1_one_alert_is_the_default(servers, capsys):
    servers["gemini"].replies = [careful_writer]

    try_llm.main([], settings(servers, "gemini"))

    printed = capsys.readouterr().out
    assert f"{ALERT_ID}  provider=gemini  status=VERIFIED  reason=-  calls=1" in printed
    assert "Gross return was -0.9434% and net return was -1.5081%." in printed  # the note
    assert len(servers["gemini"].requests) == 1


@pytest.mark.parametrize("provider", BOTH)
def test_cli2_all_seven_alerts(servers, capsys, provider):
    servers[provider].replies = [careful_writer] * 7

    try_llm.main(["--all"], settings(servers, provider))

    lines = [line for line in capsys.readouterr().out.splitlines() if "status=" in line]
    assert len(lines) == 7
    for line in lines:
        assert line.endswith(f"provider={provider}  status=VERIFIED  reason=-  calls=1")


def test_cli3_the_reason_of_a_fallback_is_shown(servers, capsys):
    servers["ollama"].replies = [Status(404)]
    try_llm.main([], settings(servers, "ollama"))
    try_llm.main([], settings(servers, "gemini", GOOGLE_API_KEY=""))
    try_llm.main([], {})

    printed = capsys.readouterr().out
    assert "provider=ollama  status=FALLBACK  reason=LLM_ERROR  calls=1" in printed
    assert "provider=gemini  status=FALLBACK  reason=NO_API_KEY  calls=0" in printed
    assert "provider=-  status=FALLBACK  reason=NO_PROVIDER  calls=0" in printed


def test_cli4_a_mistyped_provider_ends_with_one_clear_line(capsys):
    with pytest.raises(SystemExit) as stop:
        try_llm.main([], {"LLM_PROVIDER": "gemni"})

    assert "LLM_PROVIDER" in str(stop.value)
    assert capsys.readouterr().out == ""


def test_cli5_an_old_windows_console_does_not_stop_the_program(servers, monkeypatch):
    note = {"claims": [{"text": "Demand 需求 was steady.", "fields": [], "citations": ["N03"]}]}
    servers["gemini"].replies = [json.dumps(note)]
    console = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")
    monkeypatch.setattr(sys, "stdout", console)

    try_llm.main([], settings(servers, "gemini"))

    console.flush()
    assert b"status=VERIFIED" in console.buffer.getvalue()


def test_cli6_the_env_file_of_the_project_is_read_by_default(env_file, monkeypatch, capsys):
    # A temporary file stands in for the real one, which no test may open.
    monkeypatch.setattr(try_llm, "ENV_FILE", env_file("LLM_PROVIDER=ollama\n"))

    try_llm.main([])

    assert "provider=ollama  status=FALLBACK  reason=NO_MODEL" in capsys.readouterr().out


def test_an_llm_is_what_the_workflow_expects(servers):
    assert isinstance(connect_llm(settings(servers, "gemini")), LLM)


# --- show: every draft and why the gate rejected it -----------------------


@pytest.mark.parametrize(
    ("provider", "code"),
    [("gemini", 400), ("gemini", 404), ("gemini", 429), ("gemini", 503), ("ollama", 404)],
)
def test_show1_the_log_gives_the_http_code_but_not_the_error_text(ask, caplog, provider, code):
    # 503 means "too busy, try later" and 400 means "the request is wrong". Both may
    # arrive as the same kind of error, so the kind alone does not tell what to do.
    ask(provider, *[Status(code)] * 3)  # 503 is asked again twice

    (line,) = [r.message for r in caplog.records if "the LLM call failed" in r.message]
    assert line.endswith(f" (HTTP {code})")
    assert "is not good" not in caplog.text  # the text of the error


@pytest.mark.parametrize("trouble", [DROP, HANG])
@pytest.mark.parametrize("provider", BOTH)
def test_show1_without_an_http_answer_no_code_is_made_up(ask, caplog, provider, trouble):
    ask(provider, trouble, LLM_TIMEOUT_SEC="0.5")

    (line,) = [r.message for r in caplog.records if "the LLM call failed" in r.message]
    assert "HTTP" not in line


@pytest.mark.parametrize("provider", BOTH)
def test_show2_every_draft_is_printed_with_its_problems(servers, capsys, provider):
    servers[provider].replies = [json.dumps(BAD), json.dumps(GOOD)]

    try_llm.main(["--show"], settings(servers, provider))

    printed = capsys.readouterr().out
    first, second = printed.split("draft 2")
    assert "draft 1" in first
    # The rejected sentence, what it declared, and the reason.
    assert "Net return was -0.9434%." in first
    assert "simulation.net_return_pct" in first
    assert "claim 1  WRONG_VALUE" in first
    assert "simulation.net_return_pct = -1.5081" in first
    # The accepted one, and that nothing is wrong with it.
    assert "Demand was described as steady." in second
    assert "problems: none" in second
    assert "status=VERIFIED  reason=-  calls=2" in second


def test_show3_the_problems_of_the_last_draft_are_printed_too(servers, capsys):
    # The report that follows is the template, so they are visible nowhere else.
    servers["gemini"].replies = [json.dumps(BAD), json.dumps(BAD)]

    try_llm.main(["--show"], settings(servers, "gemini"))

    printed = capsys.readouterr().out
    assert printed.count("claim 1  WRONG_VALUE") == 2
    assert "status=FALLBACK  reason=VERIFICATION_FAILED  calls=2" in printed


def test_show4_an_answer_that_is_not_the_json_is_printed_as_it_came(servers, capsys):
    servers["gemini"].replies = ["I cannot help with that.", json.dumps(GOOD)]

    try_llm.main(["--show"], settings(servers, "gemini"))

    printed = capsys.readouterr().out
    assert "I cannot help with that." in printed
    assert "WRONG_STRUCTURE" in printed


def test_show5_it_works_for_all_alerts(servers, capsys):
    servers["gemini"].replies = [careful_writer] * 7

    try_llm.main(["--all", "--show"], settings(servers, "gemini"))

    printed = capsys.readouterr().out
    assert printed.count("draft 1") == printed.count("status=VERIFIED") == 7
    assert "draft 2" not in printed


@pytest.mark.parametrize("reply", [json.dumps(GOOD), json.dumps(BAD), "words only", Status(500)])
@pytest.mark.parametrize("provider", BOTH)
def test_show6_the_key_is_never_printed(servers, capfd, provider, reply):
    servers[provider].replies = [reply, reply]

    try_llm.main(["--show"], settings(servers, provider))

    assert KEY not in "".join(capfd.readouterr())


def test_show7_without_the_option_no_draft_is_printed(servers, capsys):
    servers["gemini"].replies = [json.dumps(BAD), json.dumps(GOOD)]

    try_llm.main([], settings(servers, "gemini"))

    printed = capsys.readouterr().out
    assert "draft" not in printed
    assert "WRONG_VALUE" not in printed


# --- schema: the names and sources of one alert, sent with every request --


def sent_schema(server, number=0):
    body = server.requests[number]["body"]
    if server.provider == "gemini":
        return body["generationConfig"]["responseJsonSchema"]
    return body["format"]


@pytest.mark.parametrize("provider", BOTH)
def test_schema1_the_service_gets_the_schema_of_this_alert(ask, servers, provider):
    assert outcome(ask(provider, json.dumps(BAD), json.dumps(GOOD))) == ("VERIFIED", None, 2)

    for number in (0, 1):  # the rewrite too
        schema = sent_schema(servers[provider], number)
        assert_asks_for_claims(schema)
        claim = schema["properties"]["claims"]["items"]
        assert claim["properties"]["citations"]["items"]["enum"] == [ALERT_ID, "N01", "N03"]
        assert "simulation.net_return_pct" in claim["properties"]["fields"]["items"]["enum"]
        # Both services follow the order of the properties when they write.
        assert list(claim["properties"]) == ["citations", "fields", "text"]


@pytest.mark.parametrize("provider", BOTH)
def test_schema2_reports_written_at_the_same_time_keep_their_own_schema(servers, provider):
    late = {**ALERT, "alert_id": "2330-20261223T093000-LARGE-BUY-999",
            "timestamp_tst": "2026-12-23T09:30:00+08:00"}  # fmt: skip
    servers[provider].replies = [careful_writer] * 2
    llm = connect_llm(settings(servers, provider))

    async def both():
        await asyncio.gather(write_report(ALERT, NEWS, llm), write_report(late, NEWS, llm))

    asyncio.run(both())

    for number in (0, 1):
        sources = sent_schema(servers[provider], number)["properties"]["claims"]["items"][
            "properties"]["citations"]["items"]["enum"]  # fmt: skip
        is_late = late["alert_id"] in servers[provider].prompt(number)
        assert sources == ([late["alert_id"], "N01", "N03", "N04"] if is_late
                           else [ALERT_ID, "N01", "N03"])  # fmt: skip
