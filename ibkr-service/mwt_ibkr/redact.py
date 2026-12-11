"""Redaction for anything written to logs or the event list. Account ids are masked to their prefix and last two
characters (e.g. DU…67); credential-like strings are removed."""

from __future__ import annotations

import logging
import re

_ACCOUNT = re.compile(r"\b((?:DU|DF)[A-Z]?|U)(\d{5,8})\b")
_SECRETS = [
    re.compile(r"\b(sk-(?:ant-|proj-)?)[A-Za-z0-9_-]{16,}"),
    re.compile(r"\b(AIza)[0-9A-Za-z_-]{30,}"),
    re.compile(r"(?i)\b(token|password|passwd|secret|api[_-]?key)(\s*[=:]\s*)\S+"),
]


def mask_account(account: str) -> str:
    m = _ACCOUNT.fullmatch(account.strip())
    return f"{m.group(1)}…{m.group(2)[-2:]}" if m else "account"


def redact(text: str) -> str:
    text = _ACCOUNT.sub(lambda m: f"{m.group(1)}…{m.group(2)[-2:]}", text)
    text = _SECRETS[0].sub(lambda m: f"{m.group(1)}[redacted]", text)
    text = _SECRETS[1].sub(lambda m: f"{m.group(1)}[redacted]", text)
    return _SECRETS[2].sub(lambda m: f"{m.group(1)}{m.group(2)}[redacted]", text)


class RedactingFilter(logging.Filter):
    """Applied to every handler, so third-party loggers (ib_async) are redacted too."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
        except Exception:  # noqa: BLE001 - never let logging crash the service
            return True
        record.msg = redact(msg)
        record.args = None
        if record.exc_text:
            record.exc_text = redact(record.exc_text)
        return True


def install() -> None:
    root = logging.getLogger()
    for h in root.handlers:
        if not any(isinstance(f, RedactingFilter) for f in h.filters):
            h.addFilter(RedactingFilter())
