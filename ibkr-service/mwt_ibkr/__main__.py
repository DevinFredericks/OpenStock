"""Run the service: uv run python -m mwt_ibkr"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
from pathlib import Path

from aiohttp import web

from . import redact
from .broker import Broker, EventLog
from .config import ConfigError, ServiceConfig
from .server import State, build_app, notify_app, scheduler, take_snapshot


def load_dotenv(path: Path) -> None:
    """Minimal .env reader (KEY=VALUE lines) so no extra dependency is needed. Existing env wins."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    redact.install()
    load_dotenv(Path(__file__).resolve().parent.parent / ".env")
    try:
        cfg = ServiceConfig.from_env()
    except ConfigError as e:
        print(f"Configuration error: {e}", file=sys.stderr)
        sys.exit(2)

    events = EventLog()
    factory = None
    if cfg.mock:
        from .mock import MockIB

        factory = MockIB
        events.add("warn", "MOCK MODE: serving demo data, not connected to Interactive Brokers")
    broker = Broker(cfg.broker, events, factory)
    state = State(cfg, broker, events)
    broker.start()

    runner = web.AppRunner(build_app(state, factory), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, cfg.bind_host, cfg.bind_port).start()
    events.add("info", f"Listening on http://{cfg.bind_host}:{cfg.bind_port} (read-only bridge)")

    # First snapshot as soon as the connection is up, then on the schedule
    async def first_sync() -> None:
        for _ in range(60):
            if broker.connected:
                await notify_app(state, await take_snapshot(state))
                return
            await asyncio.sleep(1)

    await asyncio.gather(first_sync(), scheduler(state))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
