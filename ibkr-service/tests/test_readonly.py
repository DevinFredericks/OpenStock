import pytest

from mwt_ibkr.mock import MockIB
from mwt_ibkr.readonly import ReadOnlyViolation, lock_down


def test_mock_order_methods_blocked():
    ib = lock_down(MockIB())
    for call in (lambda: ib.placeOrder(None, None), lambda: ib.cancelOrder(None), lambda: ib.reqGlobalCancel(), lambda: ib.client.placeOrder(1, None, None)):
        with pytest.raises(ReadOnlyViolation):
            call()


def test_real_ib_instance_blocked_without_connection():
    from ib_async import IB, Contract, MarketOrder

    ib = lock_down(IB())
    with pytest.raises(ReadOnlyViolation):
        ib.placeOrder(Contract(symbol="AAPL"), MarketOrder("BUY", 1))
    with pytest.raises(ReadOnlyViolation):
        ib.cancelOrder(MarketOrder("BUY", 1))
    with pytest.raises(ReadOnlyViolation):
        ib.client.placeOrder(1, Contract(), MarketOrder("BUY", 1))
