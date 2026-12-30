"""Relay credentials over plaintext loopback reach the local connector itself.

A ``ws://`` relay URL is accepted only for loopback, and only because nothing leaves the machine.
An HTTP proxy from the environment would break that: the bearer would travel in clear text to the
proxy. Everything here runs against local
stand-in servers.
"""

from __future__ import annotations

import asyncio

import pytest

from gateway.relay.ws_transport import WEBSOCKETS_AVAILABLE, WebSocketRelayTransport


async def _capture_server(reply: bytes):
    """A local TCP server that records each request's bytes (answering CONNECT like a proxy)."""
    seen: list[bytes] = []

    async def handle(reader, writer):
        data = await reader.read(65536)
        seen.append(data)
        if data.startswith(b"CONNECT"):
            writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
            await writer.drain()
            seen.append(await reader.read(65536))
        writer.write(reply)
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    return server, server.sockets[0].getsockname()[1], seen


_BAD_GATEWAY = b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n"


@pytest.fixture(autouse=True)
def _no_env_proxy(monkeypatch):
    for k in ("http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY", "no_proxy", "NO_PROXY"):
        monkeypatch.delenv(k, raising=False)


@pytest.mark.skipif(not WEBSOCKETS_AVAILABLE, reason="websockets not installed")
@pytest.mark.asyncio
async def test_credentialed_ws_dial_to_loopback_plaintext_skips_the_env_proxy(monkeypatch):
    proxy, proxy_port, via_proxy = await _capture_server(_BAD_GATEWAY)
    connector, connector_port, direct = await _capture_server(_BAD_GATEWAY)
    monkeypatch.setenv("http_proxy", f"http://127.0.0.1:{proxy_port}")
    t = WebSocketRelayTransport(f"ws://127.0.0.1:{connector_port}/relay", "discord", "bot1",
                                gateway_id="gw-sentinel", upgrade_secret="sentinel-secret")
    try:
        with pytest.raises(Exception, match="502"):
            await asyncio.wait_for(t.connect(), 10)
    finally:
        proxy.close()
        connector.close()

    assert via_proxy == []
    assert len(direct) == 1 and b"Authorization: Bearer " in direct[0]
