import logging

from mwt_ibkr.broker import EventLog
from mwt_ibkr.redact import RedactingFilter, mask_account, redact


def test_masks_account_ids_and_secrets():
    assert mask_account("DU1234567") == "DU…67"
    assert mask_account("U7654321") == "U…21"
    out = redact("accounts DU1234567, DUR123456 token=12345678901234567890 key sk-ant-abcdefghijklmnopqrstuv")  # privacy-allow gitleaks:allow (synthetic)
    assert "1234567" not in out and "123456" not in out
    assert "12345678901234567890" not in out and "abcdefghijklmnop" not in out
    assert "DU…67" in out and "DUR…56" in out


def test_event_log_and_library_logs_are_redacted(caplog):
    events = EventLog(5)
    events.add("info", "Connected; accounts: DU1234567")
    assert events.list()[0]["message"] == "Connected; accounts: DU…67"
    logger = logging.getLogger("ib_async.test")
    caplog.handler.addFilter(RedactingFilter())
    logger.warning("position update for %s", "U7654321")
    assert "U7654321" not in caplog.text and "U…21" in caplog.text
