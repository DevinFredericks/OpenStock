"""Read-only enforcement.

Three layers:
1. Every connection is opened with ib_async's ``readonly=True``.
2. ``lock_down`` replaces every order-writing method on the IB instance with one that raises, so no code path
   in this process can place, modify or cancel an order even by mistake.
3. The HTTP API has no endpoint that touches orders.
The user is also told to tick "Read-Only API" in TWS / IB Gateway, which makes the broker refuse orders too.
"""

from __future__ import annotations

from typing import Any


class ReadOnlyViolation(RuntimeError):
    """Raised when anything tries to send an order instruction to IBKR."""


# Methods on ib_async.IB that can create, change or cancel orders or exercise options.
FORBIDDEN_METHODS = (
    "placeOrder",
    "cancelOrder",
    "reqGlobalCancel",
    "exerciseOptions",
    "whatIfOrder",
    "whatIfOrderAsync",
    "bracketOrder",
    "oneCancelsAll",
)


def lock_down(ib: Any) -> Any:
    for name in FORBIDDEN_METHODS:
        if hasattr(ib, name):
            def _blocked(*_args: Any, _name: str = name, **_kwargs: Any) -> None:
                raise ReadOnlyViolation(f"{_name} is disabled: this service is read-only")

            setattr(ib, name, _blocked)
    # The low-level client too, in case something reaches past the IB facade.
    client = getattr(ib, "client", None)
    if client is not None:
        for name in ("placeOrder", "cancelOrder", "reqGlobalCancel", "exerciseOptions"):
            if hasattr(client, name):
                def _blocked_client(*_args: Any, _name: str = name, **_kwargs: Any) -> None:
                    raise ReadOnlyViolation(f"client.{_name} is disabled: this service is read-only")

                setattr(client, name, _blocked_client)
    return ib
