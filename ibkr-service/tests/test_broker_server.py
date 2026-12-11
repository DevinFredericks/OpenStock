import asyncio

import pytest
from aiohttp.test_utils import TestClient, TestServer

from mwt_ibkr.broker import Broker, EventLog, HistoryPacer, backoff_delays
from mwt_ibkr.config import BrokerSettings, ConfigError, ServiceConfig
from mwt_ibkr.mock import MockIB, account_values as mock_values
from mwt_ibkr.server import State, build_app

TOKEN = "t" * 40


def test_backoff_doubles_and_caps():
    d = backoff_delays()
    assert [next(d) for _ in range(8)] == [1, 2, 4, 8, 16, 32, 60, 60]


def test_config_refuses_short_token_and_public_bind():
    with pytest.raises(ConfigError):
        ServiceConfig.from_env({"IBKR_SERVICE_TOKEN": "short"})
    with pytest.raises(ConfigError):
        ServiceConfig.from_env({"IBKR_SERVICE_TOKEN": TOKEN, "IBKR_SERVICE_HOST": "0.0.0.0"})
    with pytest.raises(ConfigError):
        BrokerSettings(host="10.0.0.5").validate(allow_remote_tws=False)
    assert ServiceConfig.from_env({"IBKR_SERVICE_TOKEN": TOKEN}).bind_host == "127.0.0.1"


async def _connected_broker() -> Broker:
    b = Broker(BrokerSettings(), EventLog(), MockIB)
    b.start()
    for _ in range(50):
        if b.connected:
            return b
        await asyncio.sleep(0.02)
    raise AssertionError("mock broker did not connect")


async def test_snapshot_contents():
    b = await _connected_broker()
    s = await b.snapshot()
    acct = s["accounts"][0]
    assert s["environment"] == "paper" and s["readOnly"] is True
    by_symbol = {p["contract"]["localSymbol"]: p for p in acct["positions"]}
    assert by_symbol["AAPL"]["avgCost"] == 150.0 and by_symbol["AAPL"]["contract"]["industry"] == "Technology"
    assert by_symbol["AAPL  270115C00250000"]["avgCost"] == 12.5
    assert by_symbol["TSLA"]["quantity"] == -10
    assert len(s["openOrders"]) == 11 and s["ordersComplete"] is True
    assert s["orderSources"] == {"0": 10, "3": 1}  # TWS orders (client 0) and another API client are both visible
    assert len(s["executions"]) == 2
    await b.stop()


async def test_snapshot_does_not_resubscribe_cached_account(monkeypatch):
    # IB Gateway never answers a second account-updates request for an account ib_async already subscribed on
    # connect (seen live on a paper account): the snapshot must use the streamed values instead of timing out.
    calls = []

    async def never_answers(self, account):
        calls.append(account)
        await asyncio.sleep(3600)

    monkeypatch.setattr(MockIB, "reqAccountUpdatesAsync", never_answers)
    b = await _connected_broker()
    s = await asyncio.wait_for(b.snapshot(), timeout=5)
    assert calls == [] and s["accounts"][0]["summary"]["netLiquidation"] is not None
    await b.stop()


async def test_snapshot_subscribes_when_nothing_cached(monkeypatch):
    calls = []

    async def record(self, account):
        calls.append(account)

    monkeypatch.setattr(MockIB, "reqAccountUpdatesAsync", record)
    monkeypatch.setattr(MockIB, "accountValues", lambda self, account="": [] if not calls else mock_values())
    b = await _connected_broker()
    s = await b.snapshot()
    assert calls == ["DU1234567"] and s["accounts"][0]["summary"]["netLiquidation"] is not None
    await b.stop()


async def test_snapshot_refuses_when_disconnected():
    b = Broker(BrokerSettings(), EventLog(), MockIB)
    with pytest.raises(RuntimeError):
        await b.snapshot()


async def test_reconnects_after_failure():
    MockIB.fail_connect = True
    b = Broker(BrokerSettings(), EventLog(), MockIB)
    b.start()
    await asyncio.sleep(0.05)
    assert not b.connected and "refused" in (b.last_error or "")
    MockIB.fail_connect = False
    b._wake.set()
    for _ in range(100):
        if b.connected:
            break
        await asyncio.sleep(0.02)
    assert b.connected
    await b.stop()


async def _client(mock_mode: bool = True) -> tuple[TestClient, State]:
    cfg = ServiceConfig(token=TOKEN, mock=mock_mode)
    state = State(cfg, await _connected_broker(), EventLog())
    client = TestClient(TestServer(build_app(state, MockIB)))
    await client.start_server()
    return client, state


async def test_auth_and_host_checks():
    client, state = await _client()
    H = {"Authorization": f"Bearer {TOKEN}"}
    assert (await client.get("/health")).status == 401
    assert (await client.get("/health", headers={"Authorization": "Bearer wrong"})).status == 401
    assert (await client.get("/health", headers={**H, "Host": "evil.example"})).status == 403
    r = await client.get("/health", headers=H)
    body = await r.json()
    assert r.status == 200 and body["readOnly"] is True and body["connected"] is True
    assert TOKEN not in await r.text()
    await client.close()
    await state.broker.stop()


async def test_failed_sync_keeps_previous_snapshot():
    client, state = await _client()
    H = {"Authorization": f"Bearer {TOKEN}"}
    assert (await client.get("/snapshot", headers=H)).status == 404
    ok = await (await client.post("/sync", headers=H)).json()
    assert ok["ok"] is True
    MockIB.fail_snapshot = True
    r = await client.post("/sync", headers=H)
    assert r.status == 503 and (await r.json())["ok"] is False
    snap = await (await client.get("/snapshot", headers=H)).json()
    assert snap["snapshotId"] == ok["snapshotId"] and len(snap["accounts"][0]["positions"]) == 7
    health = await (await client.get("/health", headers=H)).json()
    assert health["lastSyncOk"] is False and health["lastSnapshotId"] == ok["snapshotId"]
    await client.close()
    await state.broker.stop()


async def test_config_validation_and_persistence():
    client, state = await _client()
    H = {"Authorization": f"Bearer {TOKEN}"}
    assert (await client.put("/config", headers=H, json={"host": "203.0.113.9"})).status == 400
    assert (await client.put("/config", headers=H, json={"sync_interval_minutes": 0})).status == 400
    r = await client.put("/config", headers=H, json={"sync_interval_minutes": 10, "client_id": 21})
    assert r.status == 200 and (await r.json())["sync_interval_minutes"] == 10
    assert state.broker.settings.client_id == 21
    await client.close()
    await state.broker.stop()


async def test_test_connection_reports_failure_without_breaking_live_connection():
    client, state = await _client()
    H = {"Authorization": f"Bearer {TOKEN}"}
    MockIB.fail_connect = True
    r = await (await client.post("/test-connection", headers=H, json={"port": 4002})).json()
    assert r["ok"] is False and "refused" in r["error"]
    MockIB.fail_connect = False
    r = await (await client.post("/test-connection", headers=H, json={"port": 4002})).json()
    assert r["ok"] is True and r["accounts"] == ["DU1234567"]
    await client.close()
    await state.broker.stop()


def test_history_pacer_spacing_and_window():
    t = [0.0]
    p = HistoryPacer(max_in_window=3, window=60, min_interval=2, clock=lambda: t[0])
    assert p.check() == 0
    p.take()
    assert p.check() == 2  # too soon after the last request
    t[0] = 2; p.take(); t[0] = 4; p.take()
    t[0] = 6
    assert p.check() == 54  # three in the window: wait until the first leaves it
    t[0] = 60
    assert p.check() == 0


async def test_history_endpoint_reads_bars_and_paces():
    client, state = await _client()
    H = {"Authorization": f"Bearer {TOKEN}"}
    r = await client.get("/history?conid=265598&years=2", headers=H)
    data = await r.json()
    assert r.status == 200 and data["source"] == "mock" and data["currency"] == "USD" and data["symbol"] == "AAPL"
    assert len(data["bars"]) == 400 and data["bars"][0]["d"] < data["bars"][-1]["d"]
    assert data["bars"][-1]["c"] == 230.0  # ends at the demo mark
    r2 = await client.get("/history?conid=265598", headers=H)
    assert r2.status == 429 and int(r2.headers["Retry-After"]) >= 1  # paced: 2 s between requests
    assert (await client.get("/history?conid=abc", headers=H)).status == 400
    assert (await client.get("/history?conid=1", headers={})).status == 401
    await client.close()
    await state.broker.stop()
