# mwt-ibkr: read-only Interactive Brokers bridge

A small local Python service (ib_async + aiohttp) that connects to **TWS or IB Gateway on this Mac**, reads
accounts, balances, positions, open and completed orders, executions and commissions, and serves them to the
Market Wizards Terminal app as a JSON snapshot.

**It is read-only by construction:**

- It connects with `readonly=True`, so TWS refuses order calls.
- Before connecting it replaces every order method on the client (`placeOrder`, `cancelOrder`, `reqGlobalCancel`,
  `exerciseOptions`, `whatIfOrder`, `bracketOrder`, `oneCancelsAll`) with a function that raises. This is in
  `mwt_ibkr/readonly.py` and is tested against a real `ib_async.IB` object.
- It has no endpoint that writes to IBKR.
- Set *Read-Only API* in TWS as well (step 3 below). That way IBKR enforces read-only too.

## Security

- The service binds to `127.0.0.1:8787`. It refuses to start on a non-local address unless you set
  `IBKR_SERVICE_ALLOW_PUBLIC_BIND=1`. Don't set it.
- Every request needs `Authorization: Bearer <IBKR_SERVICE_TOKEN>`. The token is 32 or more random characters,
  kept in `ibkr-service/.env` and the app's `.env`, both gitignored. It never reaches the browser.
- Requests whose `Host` header isn't local are refused (403). This protects against DNS rebinding.
- TWS / Gateway must also be on this machine. Remote hosts are refused unless `IBKR_ALLOW_REMOTE_TWS=1`.
- Your IBKR username and password are never given to this service. You log in to TWS / IB Gateway yourself.
- Saved settings live in `ibkr-service/data/config.json` (file mode 0600, gitignored).

## 1. Install (once)

```bash
brew install uv            # if you don't have it: https://docs.astral.sh/uv/
cd ibkr-service
uv sync                    # creates .venv with Python 3.12+ and ib_async
cp .env.example .env       # skip if .env already exists (it was generated for you)
```

`IBKR_SERVICE_TOKEN` in `ibkr-service/.env` must equal `IBKR_SERVICE_TOKEN` in the app's `.env`. To create a new one:

```bash
python3 -c "import secrets;print(secrets.token_urlsafe(36))"
```

## 2. Install TWS or IB Gateway

Download **IB Gateway** (lighter; recommended for an always-on bridge) or **Trader Workstation** from
interactivebrokers.com → Trading → Platforms. Use the *Stable* or *Latest* macOS build. Log in with your
**paper trading** username first. A paper login gives a `DU…` account.

## 3. Enable the API (read-only)

In **TWS**, go to *Global Configuration → API → Settings*. In **IB Gateway**, go to *Configure → Settings → API → Settings*.

1. Tick **Enable ActiveX and Socket Clients**.
2. Tick **Read-Only API**.
3. Set **Socket port**:

   | | Paper | Live |
   |---|---|---|
   | TWS | 7497 | 7496 |
   | IB Gateway | 4002 | 4001 |

4. Tick **Allow connections from localhost only**. If that option isn't shown, add `127.0.0.1` under
   *Trusted IPs*.
5. Optional: set **Master API client ID** to the client ID you use here (default `17`). The service then also sees
   orders placed by other API clients. Orders placed in TWS, IBKR Mobile and the web portal are always included,
   because the service requests *all* open orders (`reqAllOpenOrders`) and completed orders.
6. Click Apply / OK. For an unattended Gateway, also set *Lock and Exit → Auto restart* so it survives the daily
   restart.

## 4. Run

```bash
cd ibkr-service
uv run python -m mwt_ibkr
```

You should see a log line like `Connected to 127.0.0.1:7497 as client 17 (read-only); accounts: DU…`. Then, in the
app, go to **Settings → Interactive Brokers**. You can:

- check the status and use **Test connection**;
- change the port or client ID (saved by the service);
- tick your account and click **Link selected**;
- click **Sync now**.

After that the service syncs every 5 minutes by default (configurable in Settings) and notifies the app through
`IBKR_APP_HOOK_URL`. If TWS closes, the service reconnects with backoff (1 s, 2 s, 4 s … up to 60 s). The app keeps
showing the last successful sync, marked as stale.

Without TWS, run with demo data:

```bash
IBKR_MOCK=1 uv run python -m mwt_ibkr
```

Everything is then labelled **Demo data (mock service)**.

## 5. History: Flex Queries (optional, recommended)

The live API only returns today's executions. For full history, use Flex. It provides trades with trade-date FX rates,
deposits and withdrawals, dividends, withholding tax and interest, so performance can exclude deposits.

1. Client Portal → *Performance & Reports → Flex Queries → Activity Flex Query → +*.
2. Sections:
   - **Trades:** options *Execution* only. Include at least Account ID, Currency, FX Rate To Base, Asset Class,
     Symbol, Conid, Listing Exchange, Multiplier, Date/Time, Trade Date, Buy/Sell, Quantity, Trade Price,
     IB Commission, IB Commission Currency, FIFO P/L Realized, IB Execution ID, IB Order ID, Open/Close, Level of
     Detail.
   - **Cash Transactions:** Detail. Types: Deposits/Withdrawals, Dividends, Withholding Tax, Broker Interest,
     Other Fees.
   - **Conversion Rates.**
3. Format **XML**. Period: up to 365 days (run it again for older years; repeats never duplicate).
4. Save and note the **Query ID**. Then go to *Flex Web Service Configuration* and enable it to get a **token**.
5. Put both in `ibkr-service/.env` (`IBKR_FLEX_TOKEN`, `IBKR_FLEX_QUERY_ID`) and restart the service.
6. In the app, go to *Settings → Interactive Brokers → Import history (Flex)*.

The token stays in the service. Errors are redacted so it never appears in logs or responses.

## Tests

```bash
uv run pytest -q
```

The tests use mocked broker objects only.
