import sys
from types import SimpleNamespace as NS

from ib_async import AccountValue, Contract

from mwt_ibkr import normalize as n
from mwt_ibkr.mock import AAPL_C, MockIB, open_trades, fills

UNSET = sys.float_info.max


def test_unset_values_become_none():
    assert n.num(UNSET) is None
    assert n.num("") is None
    assert n.num(float("nan")) is None
    assert n.num("12.5") == 12.5
    assert n.integer(2**31 - 1) is None
    assert n.integer(0) == 0


def test_option_average_cost_is_per_unit():
    item = NS(contract=AAPL_C, position=2, averageCost=1250.0, marketPrice=14.5, marketValue=2900.0, unrealizedPNL=400.0, realizedPNL=0.0, account="DU1")
    p = n.position_json(item)
    assert p["avgCost"] == 12.5
    assert p["contract"]["multiplier"] == 100
    assert p["contract"]["localSymbol"] == "AAPL  270115C00250000"


def test_stock_multiplier_defaults_to_one():
    assert n.multiplier_of(Contract(secType="STK", multiplier="")) == 1.0


def test_account_summary_reads_base_and_per_currency_cash():
    s = n.account_summary(MockIB().accountValues(), "DU1234567")
    assert s["baseCurrency"] == "USD"
    assert s["summary"]["netLiquidation"] == 101245.0
    assert s["summary"]["buyingPower"] == 404980.0
    assert s["summary"]["settledCash"] == 24100.0
    assert {c["currency"]: c["amount"] for c in s["cash"]} == {"USD": 23000.0, "EUR": 3000.0}
    assert s["fxRatesToBase"]["EUR"] == 1.1


def test_account_summary_missing_tags_stay_none():
    s = n.account_summary([AccountValue("DU1", "NetLiquidation", "1000", "USD", "")], "DU1")
    assert s["summary"]["buyingPower"] is None
    assert s["cash"] == []


def test_orders_normalised_with_conditions_oca_and_partial_fill():
    orders = {o["permId"]: o for o in (n.order_json(t) for t in open_trades())}
    stp = orders[9001]
    assert stp["orderType"] == "STP" and stp["auxPrice"] == 140.0 and stp["lmtPrice"] is None and stp["ocaGroup"] == "AAPL-OCA"
    cond = orders[9005]
    assert cond["hasConditions"] is True and "PriceCondition" in cond["conditions"]
    trail = orders[9004]
    assert trail["trailStopPrice"] == 400.0 and trail["clientId"] == 0
    child = orders[9009]
    assert child["parentId"] == 17
    partial = orders[9011]
    assert partial["filled"] == 15 and partial["remaining"] == 25 and partial["active"] is True


def test_execution_uses_commission_and_fees_and_unset_realized():
    e = n.execution_json(fills()[0])
    assert e["commission"] == 1.0 and e["commissionCurrency"] == "USD"
    assert e["realizedPnl"] is None  # opening fill: IBKR sends the unset marker
    assert e["execId"] and e["time"].endswith("Z")


def test_environment_detection():
    assert n.environment_for(["DU123"], 7496) == "paper"
    assert n.environment_for(["U123"], 7497) == "live"
    assert n.environment_for([], 4002) == "paper"


def test_merge_positions_keeps_holdings_missing_from_portfolio_updates():
    pos = [{"account": "A", "contract": {"conid": 1, "symbol": "X"}, "quantity": 5.0, "avgCost": 10.0, "marketPrice": None, "marketValue": None, "unrealizedPnl": None, "realizedPnl": None}]
    merged, warnings = n.merge_positions([], pos)
    assert len(merged) == 1 and merged[0]["quantity"] == 5.0
    assert any("no market price" in w for w in warnings)


def test_total_cash_used_when_no_per_currency_rows():
    # Seen live on a new paper account: TotalCashValue only, no CashBalance rows
    s = n.account_summary([AccountValue("DU1", "NetLiquidation", "1000000", "USD", ""),
                           AccountValue("DU1", "TotalCashValue", "1000000", "USD", "")], "DU1")
    assert n.cash_from_total(s) is True
    assert s["cash"] == [{"currency": "USD", "amount": 1000000.0, "rateToBase": 1.0}]


def test_total_cash_not_used_when_rows_exist_or_total_missing():
    s = n.account_summary(MockIB().accountValues(), "DU1234567")
    rows = list(s["cash"])
    assert n.cash_from_total(s) is False and s["cash"] == rows
    empty = n.account_summary([AccountValue("DU1", "NetLiquidation", "1000", "USD", "")], "DU1")
    assert n.cash_from_total(empty) is False and empty["cash"] == []


def test_completed_order_quantity_from_filled_quantity():
    # Seen live: a completed order has totalQuantity 0, no order status fill, and filledQuantity 100
    from ib_async import Order, OrderStatus, Stock, Trade
    filled = Trade(contract=Stock("ACME", "SMART", "USD"),
                   order=Order(permId=1, action="BUY", orderType="LMT", totalQuantity=0, filledQuantity=100, lmtPrice=101.25),
                   orderStatus=OrderStatus(status="Filled"))
    o = n.order_json(filled)
    assert o["totalQuantity"] == 100 and o["filled"] == 100 and o["remaining"] == 0 and o["active"] is False
    cancelled = Trade(contract=Stock("ACME", "SMART", "USD"),
                      order=Order(permId=2, action="BUY", orderType="LMT", totalQuantity=0, lmtPrice=99),
                      orderStatus=OrderStatus(status="Cancelled"))
    c = n.order_json(cancelled)
    assert c["totalQuantity"] is None and c["filled"] is None  # unknown, not zero


def test_unused_order_prices_are_none():
    # Seen live: a STP has lmtPrice 0 and trailStopPrice = its stop; a LMT has auxPrice 0
    from ib_async import Order, OrderStatus, Stock, Trade
    stp = n.order_json(Trade(contract=Stock("ACME", "SMART", "USD"),
                             order=Order(permId=1, action="SELL", orderType="STP", totalQuantity=100, lmtPrice=0, auxPrice=95, trailStopPrice=95),
                             orderStatus=OrderStatus(status="PreSubmitted", whyHeld="trigger")))
    assert stp["lmtPrice"] is None and stp["auxPrice"] == 95 and stp["trailStopPrice"] is None
    lmt = n.order_json(Trade(contract=Stock("MSFT", "SMART", "USD"),
                             order=Order(permId=2, action="BUY", orderType="LMT", totalQuantity=100, lmtPrice=120, auxPrice=0),
                             orderStatus=OrderStatus(status="Submitted")))
    assert lmt["lmtPrice"] == 120 and lmt["auxPrice"] is None
