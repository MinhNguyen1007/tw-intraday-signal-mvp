"""Tests for how FastAPI serves the built dashboard (R30, R31): create_app in app/api.py.

The page here is a small stand-in for what `npm run build` writes to frontend/dist, in the
folder of each test. So these tests need neither Node nor a build, and a real build on this
computer cannot change their result. The page itself is tested with Vitest, in frontend/.
"""

import mimetypes

import pytest
from fastapi.testclient import TestClient

from app.api import Settings, create_app, get_settings
from app.bot import MockBot

# The second line imports fixtures. pytest finds them by their names in this file.
from test_api import FakeClock, Server
from test_api import config_file, data_dir, db_file, log_file  # noqa: F401

PAGE = '<!doctype html><script type="module" src="/assets/index-abc.js"></script>'
SCRIPT = "console.log('dashboard')"
BROWSER = {"Accept": "text/html,application/xhtml+xml,*/*;q=0.8"}  # typed into the address bar


@pytest.fixture
def dist(tmp_path):
    return tmp_path / "frontend" / "dist"


def build(dist, page=PAGE):
    """What `npm run build` leaves behind."""
    (dist / "assets").mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text(page, encoding="utf-8")
    (dist / "assets" / "index-abc.js").write_text(SCRIPT, encoding="utf-8")


@pytest.fixture
def client(dist, data_dir, db_file, config_file, log_file):
    app = create_app(dist)
    clock = FakeClock()
    app.dependency_overrides[get_settings] = lambda: Settings(
        db_file, data_dir, config_file, clock, bot=MockBot(log_file)
    )
    with TestClient(app) as client:
        client.server = Server(client, clock)
        yield client


def check_api(client):
    """Every endpoint answers itself, also to a browser that would like to have a page."""
    answer = client.get("/alerts", headers=BROWSER)
    assert answer.status_code == 200
    assert answer.json()["replay"]["status"] == "IDLE"

    answer = client.get("/alerts/no-such-alert/report", headers=BROWSER)
    assert (answer.status_code, answer.json()) == (404, {"detail": "There is no such alert."})

    # The manual of the API.
    assert "swagger" in client.get("/docs", headers=BROWSER).text.lower()
    assert "/replay/start" in client.get("/openapi.json", headers=BROWSER).json()["paths"]
    # Starting works with POST only. 405 says so, a page or a 404 would be misleading.
    assert client.get("/replay/start", headers=BROWSER).status_code == 405

    with client.websocket_connect("/ws/alerts") as websocket:
        client.server.start(speed=600)
        assert websocket.receive_json()["type"] == "reset"


def test_ui1_the_page_and_its_files_are_served(dist, client):
    build(dist)

    page = client.get("/", headers=BROWSER)
    assert (page.status_code, page.text) == (200, PAGE)
    assert page.headers["content-type"].startswith("text/html")

    script = client.get("/assets/index-abc.js")
    assert (script.status_code, script.text) == (200, SCRIPT)


def test_ui2_the_page_does_not_hide_the_api(dist, client):
    build(dist)
    # Even if a build brings files with exactly the names of the endpoints.
    for name in ("alerts", "docs", "openapi.json", "replay/start", "ws/alerts"):
        path = dist / name
        path.parent.mkdir(exist_ok=True)
        path.write_text("a file of the dashboard", encoding="utf-8")

    check_api(client)


def test_ui3_without_a_build_the_api_works_all_the_same(dist, client):
    assert not dist.exists()

    check_api(client)

    page = client.get("/", headers=BROWSER)
    assert page.status_code == 404
    assert "npm run build" in page.json()["detail"]  # what to do about it


def test_ui4_a_build_is_found_without_restarting_the_server(dist, client):
    assert client.get("/").status_code == 404

    build(dist)

    assert client.get("/").text == PAGE


@pytest.mark.parametrize("path", ["/alertz", "/alerts/x", "/assets/old-123.js", "/index"])
def test_ui5_an_unknown_address_is_not_found(dist, client, path):
    # Answering with the page would hide a mistyped address of the API.
    build(dist)

    assert client.get(path, headers=BROWSER).status_code == 404


def test_ui6_after_a_new_build_no_browser_keeps_the_old_page(dist, client):
    # The old page asks for files that the new build has deleted, and would stay white.
    build(dist)
    first = client.get("/")
    assert first.headers["cache-control"] == "no-cache"  # ask every time before using it

    # Unchanged: a short answer without the page.
    again = client.get("/", headers={"If-None-Match": first.headers["etag"]})
    assert (again.status_code, again.text) == (304, "")
    assert again.headers["cache-control"] == "no-cache"

    build(dist, page=PAGE + "<!-- new -->")
    changed = client.get("/", headers={"If-None-Match": first.headers["etag"]})
    assert (changed.status_code, changed.text) == (200, PAGE + "<!-- new -->")


@pytest.mark.parametrize(
    "path",
    [
        "/%2e%2e/secret.txt",
        "/%2e%2e%2fsecret.txt",
        "/..%5csecret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
        "//secret.txt",
    ],
)
def test_ui7_nothing_outside_the_build_can_be_read(dist, client, path):
    # The .env of the project lies two folders above the real build.
    build(dist)
    (dist.parent / "secret.txt").write_text("GOOGLE_API_KEY=secret", encoding="utf-8")

    # With the host in front. Alone, "//secret.txt" would mean a host called secret.txt.
    answer = client.get(f"http://testserver{path}", headers=BROWSER)

    assert answer.status_code == 404
    assert "secret" not in answer.text


def test_ui8_scripts_are_called_scripts_on_every_computer(dist, monkeypatch):
    # On Windows, Python takes the file types from the registry, and some programs register
    # .js as plain text. A browser refuses to run such a script and the page stays white.
    monkeypatch.setattr(mimetypes, "_db", mimetypes.MimeTypes())
    mimetypes.add_type("text/plain", ".js")
    build(dist)

    script = TestClient(create_app(dist)).get("/assets/index-abc.js")

    assert script.headers["content-type"].startswith("text/javascript")
