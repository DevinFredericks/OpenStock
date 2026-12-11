"""A fake ib_async.IB for tests and for running the app without a brokerage connection (IBKR_MOCK=1).

Built from ib_async's real dataclasses so the Broker and normalizers run unchanged. Every number here is
DEMO DATA: the snapshot is tagged source="mock" and the app labels it as such.
"""

from __future__ import annotations

import asyncio
import sys
from datetime import datetime, timedelta, timezone
from typing import Any

from ib_async import (
    AccountValue,
    CommissionReport,
    Contract,
    ContractDetails,
    Execution,
    Fill,
    Order,
    OrderStatus,
    PortfolioItem,
    Position,
    PriceCondition,
    Trade,
)

UNSET = sys.float_info.max
ACCOUNT = "DU1234567"


def _stk(conid: int, symbol: str, exchange: str, currency: str = "USD") -> Contract:
    return Contract(secType="STK", conId=conid, symbol=symbol, exchange="SMART", primaryExchange=exchange, currency=currency, localSymbol=symbol)


AAPL = _stk(265598, "AAPL", "NASDAQ")
MSFT = _stk(272093, "MSFT", "NASDAQ")
TSLA = _stk(76792991, "TSLA", "NASDAQ")
SAP = _stk(14204, "SAP", "IBIS", "EUR")
VTI = _stk(12340001, "VTI", "ARCA")
NVDA = _stk(4815747, "NVDA", "NASDAQ")
AMD = _stk(4391, "AMD", "NASDAQ")
GOOG = _stk(208813720, "GOOG", "NASDAQ")
AAPL_C = Contract(secType="OPT", conId=700000001, symbol="AAPL", lastTradeDateOrContractMonth="20270115", strike=250.0, right="C",
                  multiplier="100", exchange="SMART", currency="USD", localSymbol="AAPL  270115C00250000", tradingClass="AAPL")

DETAILS = {
    AAPL.conId: ("Apple Inc", "Technology", "Computers", "COMMON"),
    MSFT.conId: ("Microsoft Corp", "Technology", "Software", "COMMON"),
    TSLA.conId: ("Tesla Inc", "Consumer, Cyclical", "Auto Manufacturers", "COMMON"),
    SAP.conId: ("SAP SE", "Technology", "Software", "COMMON"),
    VTI.conId: ("Vanguard Total Stock Market ETF", "Funds", "Equity Fund", "ETF"),
    AAPL_C.conId: ("Apple Inc", "Technology", "Computers", None),
}

# position, avgCost (per contract for options, as IBKR reports), marketPrice, realized today
HOLDINGS = [
    (AAPL, 100, 150.0, 230.0, 0.0),
    (MSFT, 50, 380.0, 420.0, 0.0),
    (TSLA, -10, 250.0, 260.0, 0.0),
    (SAP, 20, 180.0, 210.0, 0.0),
    (VTI, 30, 250.0, 275.0, 0.0),
    (AAPL_C, 2, 1250.0, 14.5, 0.0),  # avg cost 12.50 premium x 100
    (GOOG, 15, 150.0, 151.0, 0.0),   # from today's partial fill
]


def _order(order_id: int, perm_id: int, action: str, qty: float, order_type: str, *, lmt: float = UNSET, aux: float = UNSET,
           trail_stop: float = UNSET, trailing_pct: float = UNSET, tif: str = "GTC", oca: str = "", parent: int = 0,
           client_id: int = 0, conditions: list[Any] | None = None) -> Order:
    return Order(orderId=order_id, clientId=client_id, permId=perm_id, action=action, totalQuantity=qty, orderType=order_type,
                 lmtPrice=lmt, auxPrice=aux, trailStopPrice=trail_stop, trailingPercent=trailing_pct, tif=tif, ocaGroup=oca,
                 ocaType=1 if oca else 0, parentId=parent, account=ACCOUNT, conditions=conditions or [], transmit=True)


def _trade(contract: Contract, order: Order, status: str, filled: float = 0.0) -> Trade:
    return Trade(contract=contract, order=order,
                 orderStatus=OrderStatus(orderId=order.orderId, status=status, filled=filled, remaining=float(order.totalQuantity) - filled, permId=order.permId))


def open_trades() -> list[Trade]:
    return [
        # AAPL: two stops in one OCA group (only one can execute) + a profit-taking limit (not protection)
        _trade(AAPL, _order(11, 9001, "SELL", 60, "STP", aux=140.0, oca="AAPL-OCA"), "Submitted"),
        _trade(AAPL, _order(12, 9002, "SELL", 100, "STP", aux=135.0, oca="AAPL-OCA"), "Submitted"),
        _trade(AAPL, _order(13, 9003, "SELL", 100, "LMT", lmt=300.0), "Submitted"),
        # MSFT: trailing stop (TWS order, client 0) + a conditional stop that must not count as protection
        _trade(MSFT, _order(0, 9004, "SELL", 50, "TRAIL", aux=20.0, trail_stop=400.0, client_id=0), "Submitted"),
        _trade(MSFT, _order(14, 9005, "SELL", 50, "STP", aux=300.0,
                            conditions=[PriceCondition(price=410.0, conId=MSFT.conId, exch="SMART", isMore=False)]), "PreSubmitted"),
        # TSLA short protected by a buy stop
        _trade(TSLA, _order(15, 9006, "BUY", 10, "STP", aux=300.0), "Submitted"),
        # SAP stop-limit (fill not guaranteed below the limit)
        _trade(SAP, _order(16, 9007, "SELL", 20, "STP LMT", aux=170.0, lmt=168.0), "Submitted"),
        # NVDA bracket: entry not filled yet, so its stop protects nothing today
        _trade(NVDA, _order(17, 9008, "BUY", 20, "LMT", lmt=100.0, tif="DAY"), "Submitted"),
        _trade(NVDA, _order(18, 9009, "SELL", 20, "STP", aux=90.0, parent=17), "PreSubmitted"),
        # AMD limit buy: capital committed to a pending purchase
        _trade(AMD, _order(19, 9010, "BUY", 30, "LMT", lmt=120.0), "Submitted"),
        # GOOG: partially filled limit buy (15 of 40)
        _trade(GOOG, _order(20, 9011, "BUY", 40, "LMT", lmt=150.0, tif="DAY", client_id=3), "Submitted", filled=15),
    ]


def fills() -> list[Fill]:
    t = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(hours=1)
    rows = [(GOOG, "0001f4e8.6720a1b2.01.01", 9011, "BOT", 10, 150.0, 1.0), (GOOG, "0001f4e8.6720a1b3.01.01", 9011, "BOT", 5, 150.0, 1.0)]
    return [
        Fill(contract=c, execution=Execution(execId=eid, time=t, acctNumber=ACCOUNT, exchange="NASDAQ", side=side, shares=q, price=px,
                                             permId=perm, clientId=3, orderId=20, cumQty=q, avgPrice=px),
             commissionReport=CommissionReport(execId=eid, commissionAndFees=fee, currency="USD", realizedPNL=UNSET), time=t)
        for c, eid, perm, side, q, px, fee in rows
    ]


def account_values() -> list[AccountValue]:
    v = lambda tag, value, cur="USD": AccountValue(account=ACCOUNT, tag=tag, value=str(value), currency=cur, modelCode="")  # noqa: E731
    return [
        v("NetLiquidation", 101_245.0), v("TotalCashValue", 26_300.0), v("SettledCash", 24_100.0), v("BuyingPower", 404_980.0),
        v("AvailableFunds", 61_000.0), v("ExcessLiquidity", 64_000.0), v("GrossPositionValue", 74_945.0),
        v("UnrealizedPnL", 17_900.0), v("RealizedPnL", 0.0), v("AccruedCash", 12.5),
        v("CashBalance", 23_000.0), v("CashBalance", 3_000.0, "EUR"), v("CashBalance", 26_300.0, "BASE"),
        v("ExchangeRate", 1.0), v("ExchangeRate", 1.1, "EUR"), v("Currency", "USD", "BASE"),
    ]


class MockIB:
    """Implements the slice of ib_async.IB the Broker uses."""

    fail_connect = False
    fail_snapshot = False

    def __init__(self) -> None:
        self._connected = False
        self.client = type("Client", (), {"placeOrder": lambda *a: None, "cancelOrder": lambda *a: None})()

    # orders would be sent with these on a real IB; lock_down must replace them
    def placeOrder(self, *a: Any) -> None: ...
    def cancelOrder(self, *a: Any) -> None: ...
    def reqGlobalCancel(self, *a: Any) -> None: ...

    async def connectAsync(self, host: str, port: int, clientId: int, timeout: float, readonly: bool) -> "MockIB":
        if not readonly:
            raise AssertionError("must connect read-only")
        if MockIB.fail_connect:
            raise ConnectionRefusedError("mock: TWS not running")
        await asyncio.sleep(0)
        self._connected = True
        return self

    def isConnected(self) -> bool:
        return self._connected and not MockIB.fail_connect

    def disconnect(self) -> None:
        self._connected = False

    def managedAccounts(self) -> list[str]:
        return [ACCOUNT]

    async def reqCurrentTimeAsync(self) -> datetime:
        if MockIB.fail_connect:
            raise ConnectionError("mock: socket closed")
        return datetime.now(timezone.utc)

    def _check(self) -> None:
        if MockIB.fail_snapshot:
            raise TimeoutError("mock: request timed out")

    async def reqAllOpenOrdersAsync(self) -> list[Order]:
        self._check()
        return [t.order for t in open_trades()]

    async def reqCompletedOrdersAsync(self, apiOnly: bool) -> list[Trade]:
        return []

    async def reqExecutionsAsync(self) -> list[Fill]:
        self._check()
        return fills()

    async def reqPositionsAsync(self) -> list[Position]:
        self._check()
        return [Position(account=ACCOUNT, contract=c, position=q, avgCost=avg) for c, q, avg, _px, _r in HOLDINGS]

    async def reqAccountUpdatesAsync(self, account: str) -> None:
        self._check()

    def accountValues(self, account: str = "") -> list[AccountValue]:
        return account_values()

    def portfolio(self, account: str = "") -> list[PortfolioItem]:
        out = []
        for c, q, avg, px, realized in HOLDINGS:
            mult = float(c.multiplier or 1)
            out.append(PortfolioItem(contract=c, position=q, marketPrice=px, marketValue=q * px * mult, averageCost=avg,
                                     unrealizedPNL=q * px * mult - q * avg, realizedPNL=realized, account=ACCOUNT))
        return out

    def openTrades(self) -> list[Trade]:
        return open_trades()

    async def reqContractDetailsAsync(self, contract: Contract) -> list[ContractDetails]:
        d = DETAILS.get(contract.conId)
        if not d:
            return []
        long_name, industry, category, stock_type = d
        full = CONTRACTS.get(contract.conId, contract)
        cd = ContractDetails(contract=full, longName=long_name, industry=industry, category=category, timeZoneId="US/Eastern" if full.currency == "USD" else "MET")
        if hasattr(cd, "stockType"):
            cd.stockType = stock_type or ""
        return [cd]


    async def reqHistoricalDataAsync(self, contract: Contract, **_kw: Any) -> list[Any]:
        self._check()
        return demo_daily_bars(contract.conId)


CONTRACTS = {c.conId: c for c in (AAPL, MSFT, TSLA, SAP, VTI, AAPL_C)}


def demo_daily_bars(conid: int, days: int = 400) -> list[Any]:
    """DEMO daily bars for mock mode: a deterministic gentle uptrend with a weekly wiggle, ending at the demo
    holding's mark. Not market data; the service labels the response source "mock"."""
    from types import SimpleNamespace

    end_price = next((px for c, _q, _avg, px, _r in HOLDINGS if c.conId == conid), 100.0)
    out: list[Any] = []
    day = datetime(2026, 12, 9).date()
    while len(out) < days:
        if day.weekday() < 5:
            i = len(out)
            base = end_price * (1 - 0.3 * i / days)  # i counts back from the newest bar
            wiggle = 1 + 0.01 * (((i + 2) % 5) - 2)  # 0 on the newest bar
            c = round(base * wiggle, 2)
            out.append(SimpleNamespace(date=day, open=round(c * 0.995, 2), high=round(c * 1.01, 2), low=round(c * 0.985, 2), close=c, volume=1_000_000 + 10_000 * (i % 7)))
        day -= timedelta(days=1)
    return list(reversed(out))


# DEMO Flex statement for mock mode. Matches the demo holdings above: SAP bought at a different EUR/USD rate than
# today's (so historical FX cost can be shown), AAPL bought in one lot, and one GOOG fill that the API also
# reports (same execId, so the two sources merge instead of duplicating).
MOCK_FLEX_XML = f"""<FlexQueryResponse queryName="mwt-demo" type="AF"><FlexStatements count="1">
<FlexStatement accountId="{ACCOUNT}" fromDate="20260101" toDate="20261209" whenGenerated="20261210;080000">
<Trades>
<Trade accountId="{ACCOUNT}" currency="EUR" fxRateToBase="1.08" assetCategory="STK" symbol="SAP" conid="14204" listingExchange="IBIS" multiplier="1" dateTime="20260310;101500" buySell="BUY" quantity="20" tradePrice="180" ibCommission="-3" ibCommissionCurrency="EUR" fifoPnlRealized="0" ibExecID="demo.sap.01" ibOrderID="7001" levelOfDetail="EXECUTION"/>
<Trade accountId="{ACCOUNT}" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" conid="265598" listingExchange="NASDAQ" multiplier="1" dateTime="20260115;143000" buySell="BUY" quantity="100" tradePrice="150" ibCommission="-1" ibCommissionCurrency="USD" fifoPnlRealized="0" ibExecID="demo.aapl.01" ibOrderID="7002" levelOfDetail="EXECUTION"/>
<Trade accountId="{ACCOUNT}" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="GOOG" conid="208813720" listingExchange="NASDAQ" multiplier="1" dateTime="20261209;150000" buySell="BUY" quantity="10" tradePrice="150" ibCommission="-1" ibCommissionCurrency="USD" fifoPnlRealized="0" ibExecID="0001f4e8.6720a1b2.01.01" ibOrderID="9011" levelOfDetail="EXECUTION"/>
</Trades>
<CashTransactions>
<CashTransaction accountId="{ACCOUNT}" currency="USD" fxRateToBase="1" type="Deposits/Withdrawals" amount="100000" dateTime="20260102" transactionID="demo.dep.1" description="DEMO DEPOSIT" levelOfDetail="DETAIL"/>
<CashTransaction accountId="{ACCOUNT}" currency="USD" fxRateToBase="1" type="Deposits/Withdrawals" amount="-5000" dateTime="20260801" transactionID="demo.wd.1" description="DEMO WITHDRAWAL" levelOfDetail="DETAIL"/>
<CashTransaction accountId="{ACCOUNT}" currency="EUR" fxRateToBase="1.09" type="Dividends" amount="44" dateTime="20260515" transactionID="demo.div.1" conid="14204" symbol="SAP" levelOfDetail="DETAIL"/>
<CashTransaction accountId="{ACCOUNT}" currency="EUR" fxRateToBase="1.09" type="Withholding Tax" amount="-11.6" dateTime="20260515" transactionID="demo.wht.1" conid="14204" symbol="SAP" levelOfDetail="DETAIL"/>
</CashTransactions>
<ConversionRates><ConversionRate reportDate="20260310" fromCurrency="EUR" toCurrency="USD" rate="1.08"/></ConversionRates>
</FlexStatement></FlexStatements></FlexQueryResponse>"""
