"""Connection to TWS / IB Gateway and snapshots of the account. Read-only throughout (see readonly.py)."""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any, Callable

from . import normalize as n
from .config import BrokerSettings
from .readonly import lock_down

from .redact import mask_account, redact

log = logging.getLogger("mwt_ibkr")

SNAPSHOT_SCHEMA_VERSION = 1


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def backoff_delays(base: float = 1.0, factor: float = 2.0, cap: float = 60.0):
    """1, 2, 4, ... capped at 60 seconds."""
    delay = base
    while True:
        yield delay
        delay = min(delay * factor, cap)


class EventLog:
    """Recent events for the Settings page. Messages are redacted (account ids masked, credential-like strings
    removed) before they are stored or logged; the service never holds the broker password."""

    def __init__(self, size: int = 200) -> None:
        self._items: deque[dict[str, Any]] = deque(maxlen=size)

    def add(self, level: str, message: str, **extra: Any) -> None:
        message = redact(message)
        self._items.append({"at": now_iso(), "level": level, "message": message, **extra})
        getattr(log, "warning" if level == "warn" else level if level in ("info", "error") else "info")(message)

    def list(self) -> list[dict[str, Any]]:
        return list(reversed(self._items))


class Broker:
    def __init__(self, settings: BrokerSettings, events: EventLog, ib_factory: Callable[[], Any] | None = None) -> None:
        self.settings = settings
        self.events = events
        self._ib_factory = ib_factory or self._default_factory
        self.ib: Any = None
        self.connected_at: str | None = None
        self.last_error: str | None = None
        self.last_heartbeat: str | None = None
        self.accounts: list[str] = []
        self._task: asyncio.Task | None = None
        self._stop = asyncio.Event()
        self._wake = asyncio.Event()
        self._details_cache: dict[int, Any] = {}
        self.attempts = 0

    @staticmethod
    def _default_factory() -> Any:
        from ib_async import IB

        return IB()

    # ---- connection ----

    @property
    def connected(self) -> bool:
        return bool(self.ib is not None and self.ib.isConnected())

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stop.clear()
            self._task = asyncio.create_task(self._run(), name="ibkr-connection")

    async def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._task:
            await asyncio.wait([self._task], timeout=5)
        self._disconnect()

    async def reconfigure(self, settings: BrokerSettings) -> None:
        changed = (settings.host, settings.port, settings.client_id) != (self.settings.host, self.settings.port, self.settings.client_id)
        self.settings = settings
        if changed:
            self.events.add("info", f"Connection settings changed; reconnecting to {settings.host}:{settings.port}")
            self._disconnect()
            self._wake.set()

    def _disconnect(self) -> None:
        if self.ib is not None:
            try:
                self.ib.disconnect()
            except Exception:  # noqa: BLE001 - best effort
                pass
        self.ib = None
        self.connected_at = None

    async def _connect_once(self) -> None:
        ib = lock_down(self._ib_factory())
        s = self.settings
        await ib.connectAsync(s.host, s.port, clientId=s.client_id, timeout=10, readonly=True)
        self.ib = ib
        self.accounts = list(ib.managedAccounts())
        self.connected_at = now_iso()
        self.last_error = None
        self.attempts = 0
        self.events.add("info", f"Connected to {s.host}:{s.port} as client {s.client_id} (read-only); accounts: {', '.join(mask_account(a) for a in self.accounts) or 'none'}")

    async def _run(self) -> None:
        delays = backoff_delays()
        while not self._stop.is_set():
            if not self.connected:
                self.attempts += 1
                try:
                    self._disconnect()
                    await self._connect_once()
                    delays = backoff_delays()
                except Exception as e:  # noqa: BLE001
                    self.last_error = self._describe(e)
                    delay = next(delays)
                    self.events.add("warn", f"Connection attempt {self.attempts} failed: {self.last_error}; retrying in {delay:.0f}s")
                    await self._sleep(delay)
                    continue
            # Health check: a cheap round trip. A dead socket shows up here even if isConnected() lies.
            try:
                t = await asyncio.wait_for(self.ib.reqCurrentTimeAsync(), timeout=10)
                self.last_heartbeat = n.iso(t) or now_iso()
            except Exception as e:  # noqa: BLE001
                self.last_error = f"Health check failed: {self._describe(e)}"
                self.events.add("warn", self.last_error)
                self._disconnect()
                continue
            await self._sleep(30)

    async def _sleep(self, seconds: float) -> None:
        self._wake.clear()
        try:
            await asyncio.wait_for(self._wake.wait(), timeout=seconds)
        except asyncio.TimeoutError:
            pass

    @staticmethod
    def _describe(e: BaseException) -> str:
        msg = str(e) or type(e).__name__
        if isinstance(e, ConnectionRefusedError) or "refused" in msg.lower():
            return "connection refused: is TWS / IB Gateway running with the API enabled on this port?"
        if isinstance(e, (asyncio.TimeoutError, TimeoutError)):
            return "timed out: check the port, and that this client id is not already in use"
        return msg

    # ---- snapshot ----

    async def _details(self, contract: Any) -> Any | None:
        conid = getattr(contract, "conId", None)
        if not conid:
            return None
        if conid not in self._details_cache:
            try:
                from ib_async import Contract

                found = await asyncio.wait_for(self.ib.reqContractDetailsAsync(Contract(conId=conid)), timeout=10)
                self._details_cache[conid] = found[0] if found else None
            except Exception:  # noqa: BLE001 - details are optional enrichment
                self._details_cache[conid] = None
        return self._details_cache[conid]

    async def history(self, conid: int, years: int = 2) -> dict[str, Any]:
        """Daily TRADES bars for one contract (split-adjusted, dividends not adjusted), regular hours only.
        Read-only: a historical-data request. Pacing is enforced by the caller (HistoryPacer)."""
        if not self.connected:
            raise RuntimeError(self.last_error or "not connected to TWS / IB Gateway")
        from ib_async import Contract

        details = await asyncio.wait_for(self.ib.reqContractDetailsAsync(Contract(conId=conid)), timeout=15)
        if not details:
            raise LookupError(f"IBKR knows no contract {conid}")
        d = details[0]
        contract = d.contract
        bars = await asyncio.wait_for(
            self.ib.reqHistoricalDataAsync(contract, endDateTime="", durationStr=f"{max(1, min(years, 10))} Y", barSizeSetting="1 day",
                                           whatToShow="TRADES", useRTH=True, formatDate=1),
            timeout=60,
        )
        out = []
        for b in bars or []:
            o, h, l, c = (n.num(getattr(b, k, None)) for k in ("open", "high", "low", "close"))
            if None in (o, h, l, c) or min(o, h, l, c) <= 0:  # type: ignore[type-var]
                continue
            v = n.num(getattr(b, "volume", None))
            out.append({"d": str(b.date)[:10], "o": o, "h": h, "l": l, "c": c, "v": v if v is not None and v >= 0 else None})
        return {
            "conid": conid,
            "symbol": getattr(contract, "symbol", None),
            "localSymbol": getattr(contract, "localSymbol", None),
            "secType": getattr(contract, "secType", None),
            "currency": getattr(contract, "currency", None),
            "primaryExchange": getattr(contract, "primaryExchange", None) or getattr(contract, "exchange", None),
            "timeZoneId": getattr(d, "timeZoneId", None) or None,
            "whatToShow": "TRADES",
            "bars": out,
        }

    async def snapshot(self) -> dict[str, Any]:
        """Everything the app needs, from several requests cross-checked against each other.
        Raises if not connected: a failed snapshot must never look like an empty account."""
        if not self.connected:
            raise RuntimeError(self.last_error or "not connected to TWS / IB Gateway")
        ib, started = self.ib, time.monotonic()
        warnings: list[str] = []
        accounts = list(ib.managedAccounts()) or self.accounts

        # Orders: reqAllOpenOrders returns orders from every API client and TWS (and so mobile / web orders that
        # TWS shows), not just this client's. openTrades() then holds them all. Completed orders give today's
        # fills and cancellations for order history.
        orders_complete = True
        try:
            await asyncio.wait_for(ib.reqAllOpenOrdersAsync(), timeout=20)
        except Exception as e:  # noqa: BLE001
            orders_complete = False
            warnings.append(f"open orders request failed: {self._describe(e)}")
        completed: list[Any] = []
        try:
            completed = list(await asyncio.wait_for(ib.reqCompletedOrdersAsync(apiOnly=False), timeout=20))
        except Exception as e:  # noqa: BLE001
            warnings.append(f"completed orders request failed: {self._describe(e)}")

        # Executions since midnight (up to 7 days if TWS is set to keep them)
        fills: list[Any] = []
        executions_complete = True
        try:
            fills = list(await asyncio.wait_for(ib.reqExecutionsAsync(), timeout=20))
        except Exception as e:  # noqa: BLE001
            executions_complete = False
            warnings.append(f"executions request failed: {self._describe(e)}")

        # Positions: authoritative list across all accounts
        raw_positions: list[Any] = []
        positions_ok = True
        try:
            raw_positions = list(await asyncio.wait_for(ib.reqPositionsAsync(), timeout=20))
        except Exception as e:  # noqa: BLE001
            positions_ok = False
            warnings.append(f"positions request failed: {self._describe(e)}")

        out_accounts = []
        for account in accounts:
            summary_ok = True
            # ib_async subscribes to account updates on connect, and IBKR keeps those values streaming. Asking
            # again for an account already subscribed gets no "download end" from IB Gateway, so the request
            # would time out: only subscribe when nothing is cached for this account yet.
            if not _has_net_liquidation(ib.accountValues(account)):
                try:
                    # Subscribes this account's updates: portfolio (market values, P&L) and account values (cash by currency)
                    await asyncio.wait_for(ib.reqAccountUpdatesAsync(account), timeout=20)
                except Exception as e:  # noqa: BLE001
                    summary_ok = False
                    warnings.append(f"{account}: account updates failed: {self._describe(e)}")
            values = n.account_summary(ib.accountValues(account), account)
            if n.cash_from_total(values):
                warnings.append(f"{account}: IBKR sent no per-currency cash balances; cash shown as total cash in {values['baseCurrency']}")
            if values["summary"]["netLiquidation"] is None:
                summary_ok = False
                warnings.append(f"{account}: net liquidation not reported")
            portfolio = [n.position_json(p) for p in ib.portfolio(account)]
            mine = [p for p in raw_positions if getattr(p, "account", None) == account]
            merged, w = n.merge_positions(portfolio, [n.position_json(p) for p in mine])
            warnings.extend(f"{account}: {x}" for x in w)
            for p in merged:
                contract = next((x.contract for x in mine if x.contract.conId == p["contract"]["conid"]), None)
                details = await self._details(contract) if contract is not None else None
                if details is not None:
                    p["contract"] = {**p["contract"], **{k: v for k, v in n.contract_json(contract, details).items() if v is not None}}
            out_accounts.append({
                "accountId": account,
                **values,
                "positions": merged,
                "complete": {"summary": summary_ok, "positions": positions_ok and summary_ok},
            })

        # Without the holdings list or any account summary the snapshot would understate the account: fail it,
        # so the previous good snapshot stays in place. Missing orders or executions only mark those parts incomplete.
        if not positions_ok or not any(a["complete"]["summary"] for a in out_accounts):
            raise RuntimeError("snapshot incomplete: " + "; ".join(warnings[:4]))

        open_orders = [n.order_json(t) for t in ib.openTrades()] if orders_complete else []
        completed_orders = [n.order_json(t) for t in completed]
        snap = {
            "schemaVersion": SNAPSHOT_SCHEMA_VERSION,
            "snapshotId": str(uuid.uuid4()),
            "takenAt": now_iso(),
            "source": "ibkr",
            "environment": n.environment_for(accounts, self.settings.port),
            "readOnly": True,
            "accounts": out_accounts,
            "openOrders": open_orders,
            "completedOrders": completed_orders,
            "ordersComplete": orders_complete,
            "executions": [n.execution_json(f) for f in fills],
            "executionsComplete": executions_complete,
            # Lets you check orders from TWS / mobile / other API clients are visible: counts by client id
            "orderSources": _count_by(open_orders, "clientId"),
            "warnings": warnings,
            "durationMs": int((time.monotonic() - started) * 1000),
        }
        return snap


def _count_by(rows: list[dict[str, Any]], key: str) -> dict[str, int]:
    out: dict[str, int] = {}
    for r in rows:
        k = str(r.get(key))
        out[k] = out.get(k, 0) + 1
    return out


def _has_net_liquidation(values: list[Any]) -> bool:
    return any(getattr(v, "tag", None) == "NetLiquidation" and getattr(v, "value", None) not in (None, "") for v in values)


class HistoryPacer:
    """IBKR allows about 60 historical-data requests per 10 minutes. Stay under it: at most `max_in_window` in the
    window and `min_interval` seconds apart. `check()` returns seconds to wait (0 = go) without blocking, so the
    HTTP layer can answer 429 with Retry-After instead of holding a request open."""

    def __init__(self, max_in_window: int = 50, window: float = 600.0, min_interval: float = 2.0, clock: Callable[[], float] = time.monotonic) -> None:
        self.max_in_window, self.window, self.min_interval, self.clock = max_in_window, window, min_interval, clock
        self.recent: deque[float] = deque()

    def check(self) -> float:
        now = self.clock()
        while self.recent and self.recent[0] <= now - self.window:
            self.recent.popleft()
        waits = [0.0]
        if self.recent:
            waits.append(self.recent[-1] + self.min_interval - now)
        if len(self.recent) >= self.max_in_window:
            waits.append(self.recent[0] + self.window - now)
        return max(waits)

    def take(self) -> None:
        self.recent.append(self.clock())
