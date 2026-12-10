"""IBKR Flex Web Service: historical trades, cash transactions (deposits, withdrawals, dividends, fees) and the
FX rates IBKR used. Read-only by nature. The Flex token is a secret and only ever lives in this process's env.

Trades carry ``ibExecID``, the same id the TWS API reports as ``execId``, so API executions and Flex trades
deduplicate against each other. Cash transactions are keyed by ``transactionID``.
"""

from __future__ import annotations

import asyncio
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime
from typing import Any

from .normalize import num, text

FLEX_BASE = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService"
# 1019: statement generation in progress; 1018: too many requests. Both mean "try again shortly".
RETRY_CODES = {"1019", "1018", "1021"}


class FlexError(RuntimeError):
    pass


def _flex_datetime(value: str | None, fallback_date: str | None = None) -> str | None:
    """'20240102;093015' or '2024-01-02 09:30:15' or '20240102' -> ISO 8601 (timezone as reported: IBKR uses
    the account's local time for Flex, which we record as-is without guessing an offset)."""
    v = (value or fallback_date or "").strip()
    if not v:
        return None
    for fmt in ("%Y%m%d;%H%M%S", "%Y-%m-%d;%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y%m%d %H%M%S", "%Y%m%d", "%Y-%m-%d"):
        try:
            return datetime.strptime(v, fmt).isoformat()
        except ValueError:
            continue
    return None


def _cash_kind(type_: str, amount: float | None) -> str:
    t = (type_ or "").lower()
    if "deposit" in t or "withdraw" in t:
        if amount is None:
            return "transfer"
        return "deposit" if amount > 0 else "withdrawal"
    if "withholding" in t:
        return "withholding_tax"
    if "dividend" in t or "in lieu" in t:
        return "dividend"
    if "interest" in t:
        return "interest"
    if "fee" in t or "commission" in t:
        return "fee"
    return "other"


def parse_statement(xml_text: str) -> dict[str, Any]:
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError as e:
        raise FlexError(f"Flex statement is not valid XML: {e}") from e
    if root.tag == "FlexStatementResponse":
        raise FlexError(f"Flex error {root.findtext('ErrorCode')}: {root.findtext('ErrorMessage')}")

    statements, trades, cash, rates = [], [], [], []
    for st in root.iter("FlexStatement"):
        account = st.get("accountId")
        statements.append({"account": account, "fromDate": st.get("fromDate"), "toDate": st.get("toDate"), "generatedAt": st.get("whenGenerated")})
        for t in st.iter("Trade"):
            # Only executions: ORDER and CLOSED_LOT rows summarise the same fills and would double count.
            level = t.get("levelOfDetail")
            if level and level.upper() != "EXECUTION":
                continue
            exec_id = text(t.get("ibExecID")) or text(t.get("tradeID"))
            if not exec_id:
                continue
            mult = num(t.get("multiplier")) or 1.0
            trades.append({
                "execId": exec_id,
                "account": t.get("accountId") or account,
                "conid": int(t.get("conid")) if (t.get("conid") or "").isdigit() else None,
                "symbol": text(t.get("symbol")),
                "assetCategory": text(t.get("assetCategory")),
                "listingExchange": text(t.get("listingExchange")),
                "currency": text(t.get("currency")),
                "multiplier": mult,
                "side": "BOT" if (t.get("buySell") or "").upper().startswith("BUY") else "SLD",
                "shares": abs(num(t.get("quantity")) or 0.0),
                "price": num(t.get("tradePrice")),
                "time": _flex_datetime(t.get("dateTime"), t.get("tradeDate")),
                "commission": num(t.get("ibCommission")),
                "commissionCurrency": text(t.get("ibCommissionCurrency")),
                "fxRateToBase": num(t.get("fxRateToBase")),
                "realizedPnl": num(t.get("fifoPnlRealized")),
                "openClose": text(t.get("openCloseIndicator")),
                "permId": int(t.get("ibOrderID")) if (t.get("ibOrderID") or "").isdigit() else None,
            })
        for c in st.iter("CashTransaction"):
            # Summary rows (levelOfDetail=SUMMARY) repeat the detail rows.
            if (c.get("levelOfDetail") or "DETAIL").upper() != "DETAIL":
                continue
            tx = text(c.get("transactionID"))
            if not tx:
                continue
            amount = num(c.get("amount"))
            cash.append({
                "transactionId": tx,
                "account": c.get("accountId") or account,
                "kind": _cash_kind(c.get("type") or "", amount),
                "type": text(c.get("type")),
                "amount": amount,
                "currency": text(c.get("currency")),
                "fxRateToBase": num(c.get("fxRateToBase")),
                "time": _flex_datetime(c.get("dateTime"), c.get("settleDate")),
                "description": text(c.get("description")),
                "conid": int(c.get("conid")) if (c.get("conid") or "").isdigit() else None,
                "symbol": text(c.get("symbol")),
            })
        for r in st.iter("ConversionRate"):
            rate = num(r.get("rate"))
            if rate is None or rate <= 0:
                continue
            rates.append({"date": _flex_datetime(r.get("reportDate")), "from": r.get("fromCurrency"), "to": r.get("toCurrency"), "rate": rate})
    return {"statements": statements, "trades": trades, "cashTransactions": cash, "conversionRates": rates}


def _get(url: str, timeout: float = 30) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "mwt-ibkr-service/0.1"})
    with urllib.request.urlopen(req, timeout=timeout) as res:  # noqa: S310 - fixed https host
        return res.read().decode("utf-8")


def _redact(message: str, token: str) -> str:
    return message.replace(token, "***") if token else message


def fetch_statement(token: str, query_id: str, *, get=_get, sleep=time.sleep, max_wait_s: float = 300) -> str:
    """SendRequest, then poll GetStatement until it is ready. Raises FlexError with the token redacted."""
    try:
        q = urllib.parse.urlencode({"t": token, "q": query_id, "v": "3"})
        root = ET.fromstring(get(f"{FLEX_BASE}/SendRequest?{q}"))
        if root.findtext("Status") != "Success":
            raise FlexError(f"Flex request refused ({root.findtext('ErrorCode')}): {root.findtext('ErrorMessage')}")
        ref = root.findtext("ReferenceCode")
        url = root.findtext("Url") or f"{FLEX_BASE}/GetStatement"
        waited, delay = 0.0, 5.0
        while True:
            body = get(f"{url}?{urllib.parse.urlencode({'t': token, 'q': ref, 'v': '3'})}")
            if body.lstrip().startswith("<FlexStatementResponse"):
                r = ET.fromstring(body)
                code = r.findtext("ErrorCode") or ""
                if code in RETRY_CODES and waited < max_wait_s:
                    sleep(delay)
                    waited += delay
                    delay = min(delay * 1.5, 30)
                    continue
                raise FlexError(f"Flex statement failed ({code}): {r.findtext('ErrorMessage')}")
            return body
    except FlexError as e:
        raise FlexError(_redact(str(e), token)) from None
    except Exception as e:  # network errors etc.; never echo the URL (it contains the token)
        raise FlexError(_redact(f"Flex download failed: {type(e).__name__}", token)) from None


async def import_flex(token: str | None, query_id: str | None) -> dict[str, Any]:
    if not token or not query_id:
        raise FlexError("Flex Query is not configured (IBKR_FLEX_TOKEN and IBKR_FLEX_QUERY_ID)")
    xml_text = await asyncio.to_thread(fetch_statement, token, query_id)
    return parse_statement(xml_text)
