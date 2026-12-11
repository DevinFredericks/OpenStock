"""Local HTTP API for the Next.js app. Listens on 127.0.0.1 only; every request needs the shared bearer token.

Endpoints (all read-only toward IBKR):
  GET  /health            connection state, last sync, settings (no secrets)
  GET  /snapshot          last successful snapshot (kept when a later sync fails)
  POST /sync              take a snapshot now
  GET  /config            editable settings
  PUT  /config            change host/port/client id/sync interval (persisted, mode 0600)
  POST /test-connection   try the given settings without changing the running connection
  POST /flex/import       download and parse the configured Flex Query
  GET  /logs              recent events
  GET  /history?conid=N&years=2   daily TRADES bars for one contract (historical data only; paced, 429 when busy)
"""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from aiohttp import ClientSession, ClientTimeout, web

from .broker import Broker, EventLog, HistoryPacer, now_iso
from .config import LOCAL_HOSTS, BrokerSettings, ConfigError, ServiceConfig, save_broker_settings
from .flex import FlexError, import_flex, parse_statement

log = logging.getLogger("mwt_ibkr")


class State:
    def __init__(self, cfg: ServiceConfig, broker: Broker, events: EventLog) -> None:
        self.cfg = cfg
        self.broker = broker
        self.events = events
        self.snapshot: dict[str, Any] | None = None
        self.last_sync_at: str | None = None
        self.last_sync_ok: bool | None = None
        self.last_sync_error: str | None = None
        self.next_sync_at: str | None = None
        self.sync_lock = asyncio.Lock()
        self.started_at = now_iso()
        self.history_pacer = HistoryPacer()


async def take_snapshot(state: State) -> dict[str, Any]:
    """A failed sync keeps the previous snapshot and reports the failure; it never produces an empty one."""
    async with state.sync_lock:
        state.last_sync_at = now_iso()
        try:
            snap = await state.broker.snapshot()
            if state.cfg.mock:
                snap["source"] = "mock"
            state.snapshot = snap
            state.last_sync_ok, state.last_sync_error = True, None
            state.events.add("info", f"Sync ok: {len(snap['accounts'])} account(s), {sum(len(a['positions']) for a in snap['accounts'])} position(s), "
                                     f"{len(snap['openOrders'])} open order(s), {len(snap['executions'])} execution(s)"
                                     + (f"; {len(snap['warnings'])} warning(s)" if snap["warnings"] else ""))
            return {"ok": True, "snapshotId": snap["snapshotId"], "takenAt": snap["takenAt"], "warnings": snap["warnings"]}
        except Exception as e:  # noqa: BLE001
            state.last_sync_ok, state.last_sync_error = False, Broker._describe(e)
            state.events.add("error", f"Sync failed: {state.last_sync_error}" + ("; keeping the previous snapshot" if state.snapshot else ""))
            return {"ok": False, "error": state.last_sync_error}


async def notify_app(state: State, result: dict[str, Any]) -> None:
    if not state.cfg.app_hook_url or not result.get("ok"):
        return
    try:
        async with ClientSession(timeout=ClientTimeout(total=30)) as s:
            async with s.post(state.cfg.app_hook_url, json={"snapshotId": result["snapshotId"]},
                              headers={"Authorization": f"Bearer {state.cfg.token}"}) as res:
                if res.status >= 300:
                    state.events.add("warn", f"App hook returned HTTP {res.status}")
    except Exception as e:  # noqa: BLE001 - the app may simply not be running
        state.events.add("warn", f"App hook not reachable ({type(e).__name__}); the app will pull the snapshot when opened")


async def scheduler(state: State) -> None:
    while True:
        s = state.broker.settings
        interval = timedelta(minutes=s.sync_interval_minutes)
        state.next_sync_at = (datetime.now(timezone.utc) + interval).isoformat().replace("+00:00", "Z") if s.auto_sync else None
        await asyncio.sleep(interval.total_seconds() if s.auto_sync else 30)
        if state.broker.settings.auto_sync and state.broker.connected:
            await notify_app(state, await take_snapshot(state))


def _health(state: State) -> dict[str, Any]:
    b = state.broker
    snap = state.snapshot
    return {
        "service": "mwt-ibkr", "readOnly": True, "mock": state.cfg.mock,
        "connected": b.connected, "connectedAt": b.connected_at, "lastHeartbeat": b.last_heartbeat,
        "lastError": b.last_error, "reconnectAttempts": b.attempts, "accounts": b.accounts,
        "environment": (snap or {}).get("environment") or BrokerSettings.guess_environment(b.settings.port),
        "lastSyncAt": state.last_sync_at, "lastSyncOk": state.last_sync_ok, "lastSyncError": state.last_sync_error,
        "lastSnapshotId": (snap or {}).get("snapshotId"), "lastSnapshotAt": (snap or {}).get("takenAt"),
        "nextSyncAt": state.next_sync_at, "settings": asdict(b.settings),
        "flexConfigured": bool(state.cfg.flex_token and state.cfg.flex_query_id),
        "startedAt": state.started_at,
    }


def _settings_from(body: dict[str, Any], current: BrokerSettings, allow_remote: bool) -> BrokerSettings:
    merged = {**asdict(current), **{k: v for k, v in body.items() if k in asdict(current)}}
    try:
        return BrokerSettings(**merged).validate(allow_remote)
    except (TypeError, ValueError) as e:
        raise ConfigError(str(e)) from e


def build_app(state: State, ib_factory: Callable[[], Any] | None = None) -> web.Application:
    @web.middleware
    async def guard(request: web.Request, handler: Callable) -> web.StreamResponse:
        # DNS rebinding: a web page can't make the browser send Host: 127.0.0.1 for its own domain.
        if state.cfg.bind_host in LOCAL_HOSTS and request.host.rsplit(":", 1)[0].strip("[]") not in LOCAL_HOSTS:
            return web.json_response({"error": "forbidden host"}, status=403)
        auth = request.headers.get("Authorization", "")
        if not hmac.compare_digest(auth.encode(), f"Bearer {state.cfg.token}".encode()):
            return web.json_response({"error": "unauthorized"}, status=401)
        try:
            return await handler(request)
        except ConfigError as e:
            return web.json_response({"error": str(e)}, status=400)
        except json.JSONDecodeError:
            return web.json_response({"error": "invalid JSON"}, status=400)

    async def health(_r: web.Request) -> web.Response:
        return web.json_response(_health(state))

    async def snapshot(_r: web.Request) -> web.Response:
        if state.snapshot is None:
            return web.json_response({"error": "no successful snapshot yet", "lastSyncError": state.last_sync_error}, status=404)
        return web.json_response(state.snapshot)

    async def sync(_r: web.Request) -> web.Response:
        result = await take_snapshot(state)
        return web.json_response(result, status=200 if result["ok"] else 503)

    async def get_config(_r: web.Request) -> web.Response:
        return web.json_response(asdict(state.broker.settings))

    async def put_config(r: web.Request) -> web.Response:
        new = _settings_from(await r.json(), state.broker.settings, state.cfg.allow_remote_tws)
        save_broker_settings(new)
        await state.broker.reconfigure(new)
        state.events.add("info", f"Settings saved: {new.host}:{new.port} client {new.client_id}, auto sync {'every %d min' % new.sync_interval_minutes if new.auto_sync else 'off'}")
        return web.json_response(asdict(new))

    async def test_connection(r: web.Request) -> web.Response:
        body = await r.json() if r.can_read_body else {}
        s = _settings_from(body, state.broker.settings, state.cfg.allow_remote_tws)
        current = state.broker.settings
        if (s.host, s.port, s.client_id) == (current.host, current.port, current.client_id) and state.broker.connected:
            return web.json_response({"ok": True, "accounts": state.broker.accounts, "message": "Connected (read-only)"})
        # A separate, short-lived read-only connection; a different client id avoids clashing with the live one.
        probe_events = EventLog(10)
        probe = Broker(BrokerSettings(s.host, s.port, s.client_id + 1000 if s.client_id == current.client_id else s.client_id), probe_events, ib_factory or state.broker._ib_factory)
        try:
            await asyncio.wait_for(probe._connect_once(), timeout=15)
            return web.json_response({"ok": True, "accounts": probe.accounts, "message": f"Reached {s.host}:{s.port} read-only"})
        except Exception as e:  # noqa: BLE001
            return web.json_response({"ok": False, "error": Broker._describe(e)})
        finally:
            probe._disconnect()

    async def flex(_r: web.Request) -> web.Response:
        try:
            if state.cfg.mock:
                from mwt_ibkr.mock import MOCK_FLEX_XML
                data = parse_statement(MOCK_FLEX_XML)
            else:
                data = await import_flex(state.cfg.flex_token, state.cfg.flex_query_id)
        except FlexError as e:
            state.events.add("error", str(e))
            return web.json_response({"error": str(e)}, status=502)
        state.events.add("info", f"Flex import: {len(data['trades'])} trades, {len(data['cashTransactions'])} cash transactions, {len(data['conversionRates'])} FX rates")
        return web.json_response(data)

    async def logs(_r: web.Request) -> web.Response:
        return web.json_response(state.events.list())

    async def history(r: web.Request) -> web.Response:
        try:
            conid = int(r.query.get("conid", ""))
            years = int(r.query.get("years", "2"))
        except ValueError:
            return web.json_response({"error": "conid and years must be integers"}, status=400)
        if conid <= 0 or not 1 <= years <= 10:
            return web.json_response({"error": "conid must be positive and years 1-10"}, status=400)
        wait = state.history_pacer.check()
        if wait > 0:
            return web.json_response({"error": "IBKR historical-data pacing: try again later", "retryAfter": round(wait, 1)},
                                     status=429, headers={"Retry-After": str(max(1, int(wait + 0.999)))})
        state.history_pacer.take()
        try:
            data = await state.broker.history(conid, years)
        except LookupError as e:
            return web.json_response({"error": str(e)}, status=404)
        except Exception as e:  # noqa: BLE001
            return web.json_response({"error": f"history request failed: {Broker._describe(e)}"}, status=503)
        data["source"] = "mock" if state.cfg.mock else "ibkr"
        return web.json_response(data)

    app = web.Application(middlewares=[guard], client_max_size=64 * 1024)
    app.add_routes([
        web.get("/health", health), web.get("/snapshot", snapshot), web.post("/sync", sync),
        web.get("/config", get_config), web.put("/config", put_config), web.post("/test-connection", test_connection),
        web.post("/flex/import", flex), web.get("/logs", logs), web.get("/history", history),
    ])

    if state.cfg.mock:
        from .mock import MockIB

        async def mock_control(r: web.Request) -> web.Response:
            body = await r.json()
            MockIB.fail_connect = bool(body.get("failConnect", MockIB.fail_connect))
            MockIB.fail_snapshot = bool(body.get("failSnapshot", MockIB.fail_snapshot))
            if MockIB.fail_connect:
                state.broker._disconnect()
            state.broker._wake.set()
            return web.json_response({"failConnect": MockIB.fail_connect, "failSnapshot": MockIB.fail_snapshot})

        app.add_routes([web.post("/mock/control", mock_control)])
    return app
