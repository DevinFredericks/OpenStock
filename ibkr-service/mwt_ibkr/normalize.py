"""Turn ib_async objects into plain JSON for the app. Pure functions: duck-typed, so tests use simple fakes.

Rules:
- IBKR marks unset numbers with sys.float_info.max / 2**31-1; those become None, never a number.
- Nothing is filled in. A missing value stays None and the app shows it as unavailable.
- Average cost is per unit (per share / per option premium); IBKR reports it per contract for derivatives.
"""

from __future__ import annotations

import math
import sys
from datetime import datetime, timezone
from typing import Any, Iterable

UNSET_DOUBLE = sys.float_info.max
UNSET_INTEGER = 2**31 - 1

# Order statuses in which an order can still execute.
ACTIVE_STATUSES = {"ApiPending", "PendingSubmit", "PreSubmitted", "Submitted", "PendingCancel"}

# Account tags we keep, in the account's base currency (currency "BASE" rows are skipped).
SUMMARY_TAGS = {
    "NetLiquidation": "netLiquidation",
    "TotalCashValue": "totalCash",
    "SettledCash": "settledCash",
    "BuyingPower": "buyingPower",
    "AvailableFunds": "availableFunds",
    "ExcessLiquidity": "excessLiquidity",
    "GrossPositionValue": "grossPositionValue",
    "UnrealizedPnL": "unrealizedPnl",
    "RealizedPnL": "realizedPnl",
    "AccruedCash": "accruedCash",
    "InitMarginReq": "initMarginReq",
    "MaintMarginReq": "maintMarginReq",
}


def num(v: Any) -> float | None:
    """A finite number, or None for unset / blank / NaN values."""
    if v is None or v == "":
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if math.isnan(f) or math.isinf(f) or f == UNSET_DOUBLE or abs(f) >= 1e300:
        return None
    return f


def integer(v: Any) -> int | None:
    if v is None or v == "" or v == UNSET_INTEGER:
        return None
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def text(v: Any) -> str | None:
    s = str(v).strip() if v is not None else ""
    return s or None


def iso(v: Any) -> str | None:
    if v is None or v == "":
        return None
    if isinstance(v, datetime):
        d = v if v.tzinfo else v.replace(tzinfo=timezone.utc)
        return d.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    return text(v)


def multiplier_of(contract: Any) -> float:
    m = num(getattr(contract, "multiplier", None))
    return m if m and m > 0 else 1.0


def contract_json(contract: Any, details: Any | None = None) -> dict[str, Any]:
    c = {
        "conid": integer(getattr(contract, "conId", None)),
        "secType": text(getattr(contract, "secType", None)),
        "symbol": text(getattr(contract, "symbol", None)),
        "localSymbol": text(getattr(contract, "localSymbol", None)),
        "exchange": text(getattr(contract, "exchange", None)),
        "primaryExchange": text(getattr(contract, "primaryExchange", None)),
        "currency": text(getattr(contract, "currency", None)),
        "multiplier": multiplier_of(contract),
        "expiry": text(getattr(contract, "lastTradeDateOrContractMonth", None)),
        "strike": num(getattr(contract, "strike", None)) or None,
        "right": text(getattr(contract, "right", None)),
        "tradingClass": text(getattr(contract, "tradingClass", None)),
    }
    if details is not None:
        c["longName"] = text(getattr(details, "longName", None))
        c["industry"] = text(getattr(details, "industry", None))
        c["category"] = text(getattr(details, "category", None))
        c["stockType"] = text(getattr(details, "stockType", None))
    return c


def account_summary(values: Iterable[Any], account: str) -> dict[str, Any]:
    """Base-currency summary, per-currency cash and the exchange rates IBKR uses."""
    summary: dict[str, float | None] = {v: None for v in SUMMARY_TAGS.values()}
    base_currency: str | None = None
    cash: dict[str, dict[str, Any]] = {}
    for v in values:
        if getattr(v, "account", account) != account:
            continue
        tag, cur, value = getattr(v, "tag", ""), getattr(v, "currency", "") or "", getattr(v, "value", None)
        if tag in SUMMARY_TAGS and cur and cur != "BASE":
            summary[SUMMARY_TAGS[tag]] = num(value)
            base_currency = base_currency or cur
        elif tag == "CashBalance" and cur and cur != "BASE":
            cash.setdefault(cur, {"currency": cur})["amount"] = num(value)
        elif tag == "ExchangeRate" and cur and cur != "BASE":
            cash.setdefault(cur, {"currency": cur})["rateToBase"] = num(value)
        elif tag == "Currency" and cur == "BASE":
            base_currency = text(value) or base_currency
    cash_rows = [
        {"currency": c, "amount": row.get("amount"), "rateToBase": row.get("rateToBase")}
        for c, row in sorted(cash.items())
        if row.get("amount") is not None
    ]
    rates = {c: row.get("rateToBase") for c, row in cash.items() if row.get("rateToBase") is not None}
    return {"baseCurrency": base_currency, "summary": summary, "cash": cash_rows, "fxRatesToBase": rates}


def cash_from_total(values: dict[str, Any]) -> bool:
    """Some accounts (seen on a new paper account) send TotalCashValue but no per-currency CashBalance rows.
    Without a row the account's cash would read as zero, so use IBKR's own total, in the base currency it is
    reported in, as a single row. Returns True when it did so (the caller adds a warning)."""
    total, base = values["summary"].get("totalCash"), values.get("baseCurrency")
    if values["cash"] or total is None or not base:
        return False
    values["cash"] = [{"currency": base, "amount": total, "rateToBase": 1.0}]
    values["fxRatesToBase"] = {**values["fxRatesToBase"], base: 1.0}
    return True


def position_json(item: Any, details: Any | None = None) -> dict[str, Any]:
    """A holding from a PortfolioItem (has market data) or a Position (quantity and cost only)."""
    contract = item.contract
    mult = multiplier_of(contract)
    avg_raw = num(getattr(item, "averageCost", getattr(item, "avgCost", None)))
    return {
        "account": text(getattr(item, "account", None)),
        "contract": contract_json(contract, details),
        "quantity": num(getattr(item, "position", None)),
        "avgCost": None if avg_raw is None else avg_raw / mult,
        "marketPrice": num(getattr(item, "marketPrice", None)),
        "marketValue": num(getattr(item, "marketValue", None)),
        "unrealizedPnl": num(getattr(item, "unrealizedPNL", None)),
        "realizedPnl": num(getattr(item, "realizedPNL", None)),
    }


def conditions_text(order: Any) -> str | None:
    conds = getattr(order, "conditions", None) or []
    if not conds:
        return None
    return "; ".join(type(c).__name__ + (f"({getattr(c, 'price', '')})" if hasattr(c, "price") else "") for c in conds)


def price_or_none(v: Any) -> float | None:
    x = num(v)
    return None if x is None or x == 0 else x


def order_json(trade: Any) -> dict[str, Any]:
    order, status, contract = trade.order, trade.orderStatus, trade.contract
    filled = num(getattr(status, "filled", None))
    total = num(getattr(order, "totalQuantity", None))
    remaining = num(getattr(status, "remaining", None))
    # Completed orders (reqCompletedOrders, seen live) carry no order status: totalQuantity is 0 and the amount
    # filled is in order.filledQuantity. A zero total there means "not reported", not a zero-share order.
    if filled is None:
        filled = num(getattr(order, "filledQuantity", None))
    if total == 0 and text(getattr(status, "status", None)) not in ACTIVE_STATUSES:
        total = filled if text(getattr(status, "status", None)) == "Filled" and filled else None
    if remaining is None and total is not None and filled is not None:
        remaining = max(total - filled, 0.0)
    return {
        "permId": integer(getattr(order, "permId", None)) or integer(getattr(status, "permId", None)),
        "orderId": integer(getattr(order, "orderId", None)),
        "clientId": integer(getattr(order, "clientId", None)),
        "parentId": integer(getattr(order, "parentId", None)) or None,
        "account": text(getattr(order, "account", None)),
        "contract": contract_json(contract),
        "action": text(getattr(order, "action", None)),
        "orderType": text(getattr(order, "orderType", None)),
        "totalQuantity": total,
        "filled": filled,
        "remaining": remaining,
        "avgFillPrice": num(getattr(status, "avgFillPrice", None)) or None,
        # IBKR sends 0 for price fields an order type does not use (seen live: "limit 0" on a stop, "stop 0" on a
        # limit), and copies the stop price into trailStopPrice on plain stops. Report those as not set.
        "lmtPrice": price_or_none(getattr(order, "lmtPrice", None)),
        "auxPrice": price_or_none(getattr(order, "auxPrice", None)),
        "trailStopPrice": price_or_none(getattr(order, "trailStopPrice", None)) if (text(getattr(order, "orderType", None)) or "").upper().startswith("TRAIL") else None,
        "trailingPercent": num(getattr(order, "trailingPercent", None)),
        "tif": text(getattr(order, "tif", None)),
        "goodTillDate": text(getattr(order, "goodTillDate", None)),
        "outsideRth": bool(getattr(order, "outsideRth", False)),
        "ocaGroup": text(getattr(order, "ocaGroup", None)),
        "ocaType": integer(getattr(order, "ocaType", None)) or None,
        "hasConditions": bool(getattr(order, "conditions", None)),
        "conditions": conditions_text(order),
        "orderRef": text(getattr(order, "orderRef", None)),
        "status": text(getattr(status, "status", None)),
        "whyHeld": text(getattr(status, "whyHeld", None)),
        "active": text(getattr(status, "status", None)) in ACTIVE_STATUSES,
    }


def execution_json(fill: Any) -> dict[str, Any]:
    ex, cr = fill.execution, getattr(fill, "commissionReport", None)
    # ib_async 3.x renamed CommissionReport.commission to commissionAndFees; accept either.
    commission = None
    if cr is not None:
        raw = getattr(cr, "commissionAndFees") if hasattr(cr, "commissionAndFees") else getattr(cr, "commission", None)
        commission = num(raw)
    return {
        "execId": text(getattr(ex, "execId", None)),
        "permId": integer(getattr(ex, "permId", None)),
        "orderId": integer(getattr(ex, "orderId", None)),
        "clientId": integer(getattr(ex, "clientId", None)),
        "account": text(getattr(ex, "acctNumber", None)),
        "contract": contract_json(fill.contract),
        "side": text(getattr(ex, "side", None)),  # BOT / SLD
        "shares": num(getattr(ex, "shares", None)),
        "price": num(getattr(ex, "price", None)),
        "cumQty": num(getattr(ex, "cumQty", None)),
        "avgPrice": num(getattr(ex, "avgPrice", None)),
        "time": iso(getattr(ex, "time", None) or getattr(fill, "time", None)),
        "exchange": text(getattr(ex, "exchange", None)),
        "orderRef": text(getattr(ex, "orderRef", None)),
        "commission": commission,
        "commissionCurrency": text(getattr(cr, "currency", None)) if cr is not None else None,
        "realizedPnl": num(getattr(cr, "realizedPNL", None)) if cr is not None else None,
    }


def environment_for(accounts: list[str], port: int) -> str:
    """Paper accounts start with D (DU1234567). Falls back to the conventional ports."""
    if accounts and all(a.upper().startswith("D") for a in accounts):
        return "paper"
    if accounts and all(a.upper().startswith(("U", "F", "I")) for a in accounts):
        return "live"
    return {7497: "paper", 4002: "paper", 7496: "live", 4001: "live"}.get(port, "unknown")


def merge_positions(portfolio_items: list[dict[str, Any]], positions: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[str]]:
    """Holdings from two requests: reqPositions is the authoritative list of what is held, portfolio items add
    market values. A holding missing from either is kept and reported, never dropped."""
    warnings: list[str] = []
    by_key: dict[tuple[str | None, int | None], dict[str, Any]] = {}
    for p in positions:
        by_key[(p["account"], p["contract"]["conid"])] = dict(p)
    for item in portfolio_items:
        key = (item["account"], item["contract"]["conid"])
        base = by_key.get(key)
        if base is None:
            if item["quantity"]:
                warnings.append(f"{item['contract']['symbol']} in portfolio updates but not in positions")
            by_key[key] = item
            continue
        for f in ("marketPrice", "marketValue", "unrealizedPnl", "realizedPnl"):
            base[f] = item[f]
        if item["contract"].get("primaryExchange") and not base["contract"].get("primaryExchange"):
            base["contract"]["primaryExchange"] = item["contract"]["primaryExchange"]
    for key, p in by_key.items():
        if p.get("marketPrice") is None and p.get("quantity"):
            warnings.append(f"{p['contract']['symbol']}: no market price from IBKR (market data subscription?)")
    # Zero-quantity rows are closed positions IBKR still lists today; they carry realized P&L only.
    return [p for p in by_key.values() if p.get("quantity") is not None], warnings
