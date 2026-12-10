import pytest

from mwt_ibkr.flex import FlexError, fetch_statement, parse_statement

STATEMENT = """<FlexQueryResponse queryName="mwt" type="AF"><FlexStatements count="1">
<FlexStatement accountId="DU1234567" fromDate="20260101" toDate="20261209" whenGenerated="20261210;080000">
<Trades>
<Trade accountId="DU1234567" currency="EUR" fxRateToBase="1.08" assetCategory="STK" symbol="SAP" conid="14204" listingExchange="IBIS" multiplier="1" tradeDate="20260310" dateTime="20260310;101500" buySell="BUY" quantity="20" tradePrice="180" ibCommission="-3" ibCommissionCurrency="EUR" fifoPnlRealized="0" ibExecID="0000e1.01.01" ibOrderID="777" levelOfDetail="EXECUTION" openCloseIndicator="O"/>
<Trade accountId="DU1234567" currency="EUR" fxRateToBase="1.08" assetCategory="STK" symbol="SAP" conid="14204" buySell="BUY" quantity="20" tradePrice="180" levelOfDetail="ORDER" ibExecID=""/>
<Trade accountId="DU1234567" currency="USD" fxRateToBase="1" assetCategory="OPT" symbol="AAPL  270115C00250000" conid="700000001" multiplier="100" dateTime="20260401;150000" buySell="SELL" quantity="-1" tradePrice="15" ibCommission="-0.7" ibCommissionCurrency="USD" fifoPnlRealized="249.3" ibExecID="0000e2.01.01" levelOfDetail="EXECUTION"/>
</Trades>
<CashTransactions>
<CashTransaction accountId="DU1234567" currency="USD" fxRateToBase="1" type="Deposits/Withdrawals" amount="50000" dateTime="20260102" transactionID="T1" description="CASH RECEIPTS" levelOfDetail="DETAIL"/>
<CashTransaction accountId="DU1234567" currency="USD" fxRateToBase="1" type="Deposits/Withdrawals" amount="-2000" dateTime="20260601" transactionID="T2" levelOfDetail="DETAIL"/>
<CashTransaction accountId="DU1234567" currency="EUR" fxRateToBase="1.09" type="Dividends" amount="44" dateTime="20260515" transactionID="T3" conid="14204" symbol="SAP" levelOfDetail="DETAIL"/>
<CashTransaction accountId="DU1234567" currency="EUR" fxRateToBase="1.09" type="Withholding Tax" amount="-11.6" dateTime="20260515" transactionID="T4" levelOfDetail="DETAIL"/>
<CashTransaction accountId="DU1234567" currency="USD" type="Dividends" amount="44" levelOfDetail="SUMMARY" transactionID=""/>
</CashTransactions>
<ConversionRates><ConversionRate reportDate="20260310" fromCurrency="EUR" toCurrency="USD" rate="1.08"/></ConversionRates>
</FlexStatement></FlexStatements></FlexQueryResponse>"""


def test_parse_keeps_executions_only_and_classifies_cash():
    d = parse_statement(STATEMENT)
    assert [t["execId"] for t in d["trades"]] == ["0000e1.01.01", "0000e2.01.01"]
    sap = d["trades"][0]
    assert sap["side"] == "BOT" and sap["shares"] == 20 and sap["fxRateToBase"] == 1.08 and sap["time"] == "2026-03-10T10:15:00"
    opt = d["trades"][1]
    assert opt["side"] == "SLD" and opt["shares"] == 1 and opt["multiplier"] == 100 and opt["realizedPnl"] == 249.3
    kinds = {c["transactionId"]: c["kind"] for c in d["cashTransactions"]}
    assert kinds == {"T1": "deposit", "T2": "withdrawal", "T3": "dividend", "T4": "withholding_tax"}
    assert d["conversionRates"] == [{"date": "2026-03-10T00:00:00", "from": "EUR", "to": "USD", "rate": 1.08}]


def test_error_response_raises():
    with pytest.raises(FlexError):
        parse_statement("<FlexStatementResponse><Status>Fail</Status><ErrorCode>1012</ErrorCode><ErrorMessage>Token expired</ErrorMessage></FlexStatementResponse>")


def test_fetch_retries_while_generating_and_redacts_token():
    calls = []

    def fake_get(url):
        calls.append(url)
        if "SendRequest" in url:
            return "<FlexStatementResponse><Status>Success</Status><ReferenceCode>R1</ReferenceCode><Url>https://x/GetStatement</Url></FlexStatementResponse>"
        if len(calls) < 4:
            return "<FlexStatementResponse><Status>Warn</Status><ErrorCode>1019</ErrorCode><ErrorMessage>generating</ErrorMessage></FlexStatementResponse>"
        return STATEMENT

    assert fetch_statement("SECRET-TOKEN", "123", get=fake_get, sleep=lambda s: None).startswith("<FlexQueryResponse")
    assert len(calls) == 4

    def failing(url):
        raise OSError(f"cannot reach {url}")

    with pytest.raises(FlexError) as e:
        fetch_statement("SECRET-TOKEN", "123", get=failing, sleep=lambda s: None)
    assert "SECRET-TOKEN" not in str(e.value)


def test_mock_flex_statement_parses():
    from mwt_ibkr.mock import MOCK_FLEX_XML
    d = parse_statement(MOCK_FLEX_XML)
    assert {t["execId"] for t in d["trades"]} >= {"demo.sap.01", "0001f4e8.6720a1b2.01.01"}
    assert [c["kind"] for c in d["cashTransactions"]] == ["deposit", "withdrawal", "dividend", "withholding_tax"]
