import os
import tempfile

import pytest

# Keep tests away from the real data/ directory
os.environ.setdefault("IBKR_SERVICE_DATA_DIR", tempfile.mkdtemp(prefix="mwt-ibkr-test-"))


@pytest.fixture(autouse=True)
def reset_mock():
    from mwt_ibkr.mock import MockIB

    MockIB.fail_connect = False
    MockIB.fail_snapshot = False
    yield
    MockIB.fail_connect = False
    MockIB.fail_snapshot = False
