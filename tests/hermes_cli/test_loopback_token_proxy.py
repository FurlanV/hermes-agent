"""A request with a token to this computer never passes through an HTTP proxy.

``http_proxy`` is set and no exception list exists, as on a hospital network. Everything runs
against local stand-in servers; the proxy records what it is given.
"""

from __future__ import annotations

import json
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

TOKEN = "sentinel-token"


class _Server:
    """Answers every request as a model server would, and keeps ``(path, Authorization)``."""

    def __init__(self, redirect_to: str = "") -> None:
        seen = self.seen = []

        class Handler(BaseHTTPRequestHandler):
            def _answer(self):
                seen.append((self.path, self.headers.get("Authorization")))
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                body = json.dumps({"object": "list", "data": [{"id": "local-model"}]}).encode()
                self.send_response(302 if redirect_to else 200)
                if redirect_to:
                    self.send_header("Location", redirect_to)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST = _answer

            def log_message(self, *_args):
                pass

        self._http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._http.server_port
        threading.Thread(target=self._http.serve_forever, daemon=True).start()

    def close(self):
        self._http.shutdown()
        self._http.server_close()


@pytest.fixture
def server():
    made = []

    def make(redirect_to: str = "") -> _Server:
        made.append(_Server(redirect_to))
        return made[-1]

    yield make
    for one in made:
        one.close()


@pytest.fixture
def proxy(server, monkeypatch):
    for name in ("no_proxy", "NO_PROXY", "all_proxy", "ALL_PROXY"):
        monkeypatch.delenv(name, raising=False)
    recording = server()
    for name in ("http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY"):
        monkeypatch.setenv(name, f"http://127.0.0.1:{recording.port}")
    monkeypatch.setattr(urllib.request, "_opener", None)
    monkeypatch.setattr(urllib.request, "proxy_bypass", lambda host: False)  # no system exception list
    return recording


@pytest.mark.parametrize("host", ["localhost", "127.0.0.1"])
def test_model_list_request_reaches_the_local_server(proxy, server, host):
    from hermes_cli.models import fetch_api_models

    local = server()
    assert fetch_api_models(TOKEN, f"http://{host}:{local.port}/v1") == ["local-model"]
    assert local.seen and all(auth == f"Bearer {TOKEN}" for _path, auth in local.seen)
    assert proxy.seen == []


def test_redirect_from_the_local_server_carries_no_token_to_the_proxy(proxy, server):
    from hermes_cli.urllib_security import open_credentialed_url

    local = server(redirect_to="http://models.example.test/v1/models")
    request = urllib.request.Request(
        f"http://localhost:{local.port}/v1/models",
        headers={"Authorization": f"Bearer {TOKEN}", "X-Api-Key": TOKEN})
    with open_credentialed_url(request, timeout=5) as response:
        response.read()
    assert local.seen == [("/v1/models", f"Bearer {TOKEN}")]
    # The second hop leaves this computer, so the proxy policy applies, without the token.
    assert proxy.seen == [("http://models.example.test/v1/models", None)]


def test_redirect_from_a_remote_host_to_this_computer_skips_the_proxy(proxy, server, monkeypatch):
    from hermes_cli.urllib_security import open_credentialed_url

    local = server()
    proxy_redirects = server(redirect_to=f"http://127.0.0.1:{local.port}/v1/models")
    monkeypatch.setattr(urllib.request, "_opener", urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": f"http://127.0.0.1:{proxy_redirects.port}"})))
    request = urllib.request.Request("http://models.example.test/v1/models",
                                     headers={"Authorization": f"Bearer {TOKEN}"})
    with open_credentialed_url(request, timeout=5) as response:
        response.read()
    assert local.seen == [("/v1/models", None)]
    assert [path for path, _auth in proxy_redirects.seen] == ["http://models.example.test/v1/models"]


def test_chat_request_reaches_the_local_model_gateway(proxy, server):
    from agent.process_bootstrap import build_keepalive_http_client

    local = server()
    base_url = f"http://localhost:{local.port}/v1"
    client = build_keepalive_http_client(base_url)
    try:
        client.post(f"{base_url}/responses", json={}, headers={"Authorization": f"Bearer {TOKEN}"})
    finally:
        client.close()
    assert local.seen == [("/v1/responses", f"Bearer {TOKEN}")]
    assert proxy.seen == []


def test_model_probes_reach_the_local_server(proxy, server):
    from agent import model_metadata, model_metadata_http

    local = server()
    base_url = f"http://localhost:{local.port}/v1"
    model_metadata_http.get(f"{base_url}/models", headers={"Authorization": f"Bearer {TOKEN}"})
    model_metadata.detect_local_server_type(base_url, api_key=TOKEN)
    model_metadata._ollama_show(f"http://localhost:{local.port}", TOKEN, "local-model")
    assert {path for path, _auth in local.seen} >= {"/v1/models", "/api/v1/models", "/api/show"}
    assert proxy.seen == []


def test_a_remote_server_still_goes_through_the_proxy(proxy):
    from agent import model_metadata_http
    from agent.process_bootstrap import _get_proxy_for_base_url
    from hermes_cli.models import fetch_api_models

    assert _get_proxy_for_base_url("https://models.example.test/v1") == f"http://127.0.0.1:{proxy.port}"
    assert fetch_api_models(TOKEN, "http://models.example.test/v1") == ["local-model"]
    assert model_metadata_http.get("http://models.example.test/v1/models").json()["object"] == "list"
    assert {path for path, _auth in proxy.seen} == {"http://models.example.test/v1/models"}
