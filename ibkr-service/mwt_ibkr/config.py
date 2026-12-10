"""Configuration: secrets from the environment, editable settings in a local JSON file (mode 0600)."""

from __future__ import annotations

import json
import os
import stat
from dataclasses import asdict, dataclass, field
from pathlib import Path

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}

DATA_DIR = Path(os.environ.get("IBKR_SERVICE_DATA_DIR", Path(__file__).resolve().parent.parent / "data"))
CONFIG_FILE = DATA_DIR / "config.json"


class ConfigError(ValueError):
    pass


@dataclass
class BrokerSettings:
    """Settings the app may change through PUT /config. No secrets here."""

    host: str = "127.0.0.1"
    # 7497 TWS paper, 7496 TWS live, 4002 Gateway paper, 4001 Gateway live
    port: int = 7497
    client_id: int = 17
    auto_sync: bool = True
    sync_interval_minutes: int = 5

    def validate(self, allow_remote_tws: bool) -> "BrokerSettings":
        if not allow_remote_tws and self.host not in LOCAL_HOSTS:
            raise ConfigError("TWS/Gateway host must be on this machine (127.0.0.1)")
        if not (1 <= int(self.port) <= 65535):
            raise ConfigError("port must be 1-65535")
        if not (0 <= int(self.client_id) <= 2_147_483_647):
            raise ConfigError("client id must be a non-negative integer")
        if not (1 <= int(self.sync_interval_minutes) <= 1440):
            raise ConfigError("sync interval must be 1-1440 minutes")
        self.port, self.client_id, self.sync_interval_minutes = int(self.port), int(self.client_id), int(self.sync_interval_minutes)
        self.auto_sync = bool(self.auto_sync)
        return self

    @staticmethod
    def guess_environment(port: int) -> str:
        return {7497: "paper", 4002: "paper", 7496: "live", 4001: "live"}.get(port, "unknown")


@dataclass
class ServiceConfig:
    token: str
    bind_host: str = "127.0.0.1"
    bind_port: int = 8787
    app_hook_url: str | None = None
    allow_remote_tws: bool = False
    flex_token: str | None = field(default=None, repr=False)
    flex_query_id: str | None = None
    mock: bool = False
    broker: BrokerSettings = field(default_factory=BrokerSettings)

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> "ServiceConfig":
        e = dict(os.environ if env is None else env)
        token = e.get("IBKR_SERVICE_TOKEN", "")
        if len(token) < 32:
            raise ConfigError("IBKR_SERVICE_TOKEN must be set to at least 32 random characters")
        bind_host = e.get("IBKR_SERVICE_HOST", "127.0.0.1")
        if bind_host not in LOCAL_HOSTS and e.get("IBKR_SERVICE_ALLOW_PUBLIC_BIND") != "1":
            raise ConfigError("refusing to listen on a non-local address; brokerage access must stay on this machine")
        cfg = cls(
            token=token,
            bind_host=bind_host,
            bind_port=int(e.get("IBKR_SERVICE_PORT", "8787")),
            app_hook_url=e.get("IBKR_APP_HOOK_URL") or None,
            allow_remote_tws=e.get("IBKR_ALLOW_REMOTE_TWS") == "1",
            flex_token=e.get("IBKR_FLEX_TOKEN") or None,
            flex_query_id=e.get("IBKR_FLEX_QUERY_ID") or None,
            mock=e.get("IBKR_MOCK") == "1",
        )
        cfg.broker = load_broker_settings(BrokerSettings(
            host=e.get("IBKR_HOST", "127.0.0.1"),
            port=int(e.get("IBKR_PORT", "7497")),
            client_id=int(e.get("IBKR_CLIENT_ID", "17")),
        )).validate(cfg.allow_remote_tws)
        return cfg


def load_broker_settings(defaults: BrokerSettings, path: Path = CONFIG_FILE) -> BrokerSettings:
    if not path.exists():
        return defaults
    data = json.loads(path.read_text())
    merged = {**asdict(defaults), **{k: v for k, v in data.items() if k in asdict(defaults)}}
    return BrokerSettings(**merged)


def save_broker_settings(settings: BrokerSettings, path: Path = CONFIG_FILE) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(path.parent, stat.S_IRWXU)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(asdict(settings), indent=2))
    os.chmod(tmp, stat.S_IRUSR | stat.S_IWUSR)
    tmp.replace(path)
