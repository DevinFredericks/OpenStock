# Market Wizards Terminal: roadmap and architecture

Market Wizards Terminal is a personal, local-first investment terminal built on top of OpenStock. It runs on the
branch `market-wizards-terminal`; `upstream` is the original OpenStock repo.

## 1. Starting point (inspected 2026-12-10)

| Item | Value |
| --- | --- |
| Upstream commit | `78247c1` (OpenStock main, Dec 2026) |
| Phase 2 checkpoint | `e8426ba` (approved; Phase 3 starts here) |
| Framework | Next.js 15.5.28 (App Router, Turbopack), React 19, TypeScript `strict: true` |
| Auth | Better Auth 1.7 (email/password; Google/GitHub when keys are set), MongoDB adapter, 5-minute cookie cache |
| Database | MongoDB through Mongoose 8; models in `database/models`, bound with `modelOn()` so Cloudflare Workers also works |
| Market data | Finnhub (quotes, profiles, search, news), Yahoo Finance (Tadawul and Warsaw), TradingView widgets (charts, heatmaps, technicals) |
| Background jobs | Inngest (welcome email, price alerts, news digest) |
| AI | `lib/ai-provider.ts` (Gemini, MiniMax, Siray) used by Inngest prompts |
| i18n | next-intl, English, Arabic, Polish; `__tests__/messages.test.ts` keeps the three files in step |
| Tests | Vitest, 290 passing at the start |

### Reused, not rebuilt

- **Shell:** `components/shell/AppShell.tsx`, `Sidebar.tsx`, `TabBar.tsx`, the dark theme tokens and utility classes in `app/globals.css` (`hatch`, `card`, `page-head`, `data-table`, `pill`, `btn`, `empty-state`, `form-input`).
- **Layout parts:** `Panel`, `ChangePill`, `PriceFlash`, `DataFreshness`, `SearchCommand`.
- **Auth:** `requireUserId()` for writes (checked against the database), `requireUserIdForRead()` for reads.
- **Data:** `getQuote`, `getCompanyProfile` (Finnhub), `getYahooDailyQuotes`, `hasFinnhubQuotes`.
- **Pages kept as they were:** market dashboard (`/dashboard`), watchlist and named lists, alerts, stock pages (`/stocks/[symbol]`), profile.

## 2. Architectural decisions

1. **Market Overview stays at `/dashboard`.** Moving it would break `MarketSwitcher` links, the pinned tab and
   upstream merges. Only its label in the navigation changes. The signed-in landing page becomes `/command-center`.
2. **An instrument is not a ticker.** `Instrument` is identified per user by `assetType + symbol + exchange + currency`,
   with optional `isin`, `figi` and `ibkrConid` (reserved for the IBKR sync). `dataSymbol` is a separate field: the
   symbol a market-data provider prices it under (Finnhub `AAPL`, `SAP.DE`, Yahoo `2222.SR`). Two listings of the
   same company in different currencies are two instruments. `multiplier` covers options and futures.
3. **Plans and broker facts are separate collections.**
   - `InvestmentPlan`: what you intend (entry range, stop, target, thesis, timeframe, status). Always labelled *Planned*.
   - `Position`: what you actually hold. `source` is `manual` today, `ibkr` later. A position's protective stop is
     stored as `plannedStop` and labelled *Planned stop*, because it is not a broker order.
   - Broker orders and executions get their own collections in Phase 2 (`BrokerOrder`, `Execution`); nothing in
     Phase 1 pretends to be one.
4. **Accounts from day one.** Each position belongs to a `PortfolioAccount` (`type: 'manual' | 'ibkr'`) holding
   cash balances by currency. Phase 1 creates one manual account per user on first use. An IBKR account is later
   just another account row, so positions, totals and risk need no rewrite.
5. **Multi-currency.** Amounts are stored in the instrument's currency. Totals are converted to the user's base
   currency (Settings) with FX rates from Yahoo Finance (`EURUSD=X`), shown with their timestamp. When a rate is
   missing, that position is **left out of the total and listed** as unconverted; it is never converted at 1:1.
   Limitation: cost and value both use today's rate, so base-currency P&L excludes FX gains or losses. Phase 2
   (executions with trade-date FX) fixes this.
6. **No invented numbers.** Every price carries `asOf`, `source` and a status from `lib/terminal/freshness.ts`:
   `realtime`, `delayed`, `stale` or `unavailable`. Unpriced positions are excluded from market value and counted in a
   warning. A user-entered *manual mark* (for funds or bonds no feed covers) is allowed, labelled *Manual* and goes stale after 7 days.
7. **Pure calculations.** All money maths lives in `lib/terminal/calc.ts` (no I/O, no dates from the clock unless
   passed in) and is unit-tested in `__tests__/terminal-calc.test.ts`. Pages and actions only gather inputs.
8. **Data isolation.** Every new collection has `userId` and every query filters by the id from
   `requireUserId()`/`requireUserIdForRead()`; an instrument or account id sent by the client is re-checked to
   belong to that user before it is used.
9. **English-only for the new screens.** The terminal is personal; new UI strings are inline English instead of
   being added to the three locale files. Existing pages keep their translations.
10. **No new services.** Same MongoDB, same Finnhub/Yahoo sources, no new packages.
11. **New collections only.** Existing collections (`user`, `session`, `watchlists`, `watchlistlists`, `alerts`) are
    not modified, so existing user data is untouched. Watchlist columns join plans to watchlist rows by `dataSymbol`.

### Prepared for later phases

| Later need | Hook in Phase 1 |
| --- | --- |
| Read-only IBKR sync | `PortfolioAccount.type = 'ibkr'`, `Position.source`, `Position.externalId`, `Instrument.ibkrConid` |
| Interchangeable AI (Gemini, Ollama, ...) | Briefings and research records store `provider` and `model`; Phase 3 extends `lib/ai-provider.ts` with an `ollama` provider behind the same interface |
| Scheduled analysis | Inngest is already wired; new functions go in `lib/inngest/functions.ts` |
| Research history and knowledge base | `Briefing` model now; `ResearchRecord` and `JournalEntry` keyed by `instrumentId` in Phase 3/4 |
| Recommendation tracking | Plans keep `createdAt`, `lastAnalysisAt`, `status` history; Phase 4 snapshots them |

## 3. Phases

### Phase 1: Foundation (this branch)

- [x] Navigation: Command Center, Portfolio, Watchlists, Opportunities, Market Overview, AI Research, Daily Briefings, Investment Journal, Risk Management, Settings
- [x] Market Overview = existing dashboard
- [x] Command Center as the signed-in landing page
- [x] Portfolio: manual positions, add, edit, delete; cash balances
- [x] Instruments with asset type, exchange, currency, multiplier, optional ISIN
- [x] Watchlist: configurable plan columns
- [x] Investment Plan panel on stock pages
- [x] Planned levels visibly separate from positions
- [x] Models: `Instrument`, `PortfolioAccount`, `Position`, `InvestmentPlan`, `TerminalSettings`, `Briefing`
- [x] Pure calculations with unit tests
- [x] Risk Management: planned risk to stops per position and in total
- [x] Placeholder pages for Opportunities, AI Research, Daily Briefings, Investment Journal, saying which phase brings them

### Phase 2: Broker data (read-only IBKR) (this branch)

**Approved 2026-12-11** after paper-account integration tests via IB Gateway (results in the Phase 2 change log).
The Flex history import is **deferred**: the code, settings fields and mock tests stay in place, and it can be
configured later with a Flex token and query ID (`ibkr-service/README.md`).

### Phase 3: Deterministic analysis, screening and capital deployment (this branch)

Quantitative foundation for the Phase 4 AI analyst. No LLM output and no order placement in this phase.
Scope: historical OHLCV service with caching; technical indicators; configurable opportunity screeners; capital
deployment mandates; position sizing; strategy profiles; a programmable chart with plans, orders and executions;
scheduled screening; and a versioned investment context with stored snapshots. See the Phase 3 change log.

### Phase 4: AI analyst, journal, knowledge base, performance

Requirements carried forward:
- Feed models only `buildInvestmentContext(userId)` (`lib/terminal/context.server.ts`). It is server-side and
  structured, with a schema version, freshness, `gaps` and `caveats`. Never let a model fetch brokerage data itself.
- Refuse to brief, or say so prominently, when `freshness.broker.dataStatus` is not `fresh` or `demoData` is true.
- Keep recommendations separate from actual orders. The terminal stays read-only towards IBKR.
- Store each recommendation with the context snapshot id it was given, so it can be judged against what was known.
- Investment journal, searchable research memory, and tracking how past plans and recommendations performed.

## 4. Change log

### Phase 1 (2026-12-10)

**New files**

| Area | Files |
| --- | --- |
| Calculations (pure) | `lib/terminal/calc.ts`, `lib/terminal/freshness.ts`, `lib/terminal/types.ts`, `lib/terminal/format.ts`, `lib/terminal/watchlist-columns.ts` |
| Server data | `lib/terminal/market.server.ts` (prices + FX with timestamps), `lib/terminal/portfolio.server.ts` (load, value, summarise) |
| Writes | `lib/actions/terminal.actions.ts` (positions, cash, plans, settings, watchlist columns) |
| Models | `database/models/{instrument,portfolio-account,position,investment-plan,terminal-settings,briefing}.model.ts` |
| Pages | `app/(root)/{command-center,portfolio,watchlist*,opportunities,research,briefings,journal,risk,settings}` (*existing, extended) |
| Components | `components/terminal/*` |
| Tests | `__tests__/terminal-calc.test.ts` (28 tests) |

**Changed upstream files** (kept small, for easy merges from `upstream`)

- `components/shell/Sidebar.tsx`: the ten-item navigation; logo goes to the Command Center.
- `components/watchlist/WatchlistTable.tsx`: optional `plans` and `columns` props; without them the table is unchanged.
- `app/(root)/watchlist/page.tsx`: loads plans and column settings; adds the Columns picker.
- `app/(root)/stocks/[symbol]/page.tsx`: Investment Plan panel at the top of the right column.
- `app/(auth)/layout.tsx`, `sign-in`, `sign-up`, `lib/actions/auth.actions.ts`: land on `/command-center`.
- `middleware.ts` (+ its test in `__tests__/public-seo.test.ts`): the new pages require a session.
- `lib/yahoo.ts`: Yahoo quotes now carry their last-trade time.
- `app/globals.css`: a few `tm-*` form and badge styles.

**How it was verified**

- `npx tsc --noEmit`: clean. `npx eslint` on changed files: no errors.
- `npx vitest run`: 318 passed (290 existing + 28 new).
- Browser: headless Chrome (Playwright) against `npm run dev`, 47 checks: every nav item, empty states with no
  invented numbers, adding a USD stock, an EUR fund with a manual mark, an unpriceable position and a closed one;
  editing and deleting; realized P&L; partial-total warning; FX conversion; status and timestamp labels; creating a
  plan on a stock page with live R:R and persistence; watchlist plan columns and the column picker; Opportunities;
  Risk; base-currency switch to EUR; Market Overview and Profile still load; a second user sees none of the first
  user's data; signed-out access redirects to sign-in. Test users were deleted afterwards.

**Known limitations (Phase 1)**

- Base-currency P&L uses today's FX for cost and value, so it leaves out FX gains/losses (fixed by executions in Phase 2).
- A partial sale is recorded by editing the quantity and adding a closed position for the part sold.
- New screens are English-only.
- TradingView embed scripts log `Cannot read properties of null (reading 'querySelector')` when a stock page
  re-renders. This also happens with OpenStock's own star button on an unmodified page; it is upstream, not Phase 1.

### Phase 2 (2026-12-10)

**Architecture decisions**

- **TWS API through a local Python service, not the Client Portal Web API.** The Web API needs a gateway with browser
  re-login and sessions that expire. The socket API works with TWS or IB Gateway, which the user already runs.
  ib_async 3.1 was checked for compatibility by inspecting the installed package and testing against it: it needs
  Python 3.11+, and uv manages 3.13. The service is in `ibkr-service/`, independent of Next.js. It binds to localhost,
  uses a bearer token and checks the Host header. Read-only is enforced three ways: `readonly=True`, order methods
  disabled on the client (tested), and TWS *Read-Only API*.
- **The service pulls, the app imports.** The service keeps the last good snapshot. After each successful sync it
  calls `POST /api/ibkr/hook` with the token, and the app then pulls `/snapshot` itself, so the hook carries no data.
  The app also has a manual *Sync now*.
- **Orders from every source.** The service uses `reqAllOpenOrders` (TWS, mobile, web and other API clients) plus
  `reqCompletedOrders(apiOnly=False)`. Each snapshot reports counts by client id. In the mock, orders from client 0 (TWS)
  and client 3 are both verified visible.
- **Failed sync ≠ empty portfolio.** The service raises, instead of returning a snapshot, if positions or every account
  summary fail. The app validates every snapshot strictly (`lib/ibkr/snapshot.ts`). Positions close only when that
  account's position list is marked complete. Orders are deactivated only when the order list is complete.
- **Idempotent and order-safe.** Snapshots no newer than the last one applied are skipped. Positions are keyed by
  `account:conid`, orders by `permId` (with a per-order `lastSnapshotAt` guard), executions by `execId` (the same id
  in API and Flex, so the two merge), cash transactions by `transactionID`, and FX rates by date and pair.
  Portfolio snapshots are kept one per account per hour.
- **Instruments matched by conid first**, then by the Phase 1 identity (type + symbol + exchange + currency), whose conid
  is then filled in. Quote symbols are derived for US and major international listings (e.g. IBIS → `.DE`). Options
  use the OCC local symbol and the multiplier.
- **User-owned fields are never written by sync.** These are planned stop, target, notes, plans and theses. Broker
  positions are read-only in the UI; only planned levels and notes are editable (`saveBrokerPositionPlan`).
- **Reconciliation is explicit.** Matches are proposed as exact, likely or weak, and the user links them. The
  manual record is kept with `mergedIntoId`, excluded from totals, and can be unlinked. Planned levels and notes move
  to the broker record only where it has none.
- **Stop coverage** (`lib/ibkr/coverage.ts`) counts as protection only active, unconditional stop-type orders on the
  closing side. Stops of brackets whose entry hasn't filled are excluded. Each OCA group counts once (the stop that
  triggers first). Stops are allocated nearest-first and capped at the position size, and over-coverage is flagged.
  Stop-limits get a warning that they may not fill. A trailing trigger is estimated if IBKR didn't report one.
- **Capital.** Committed capital is pending purchases at their limit, or trigger or price if estimated, using the
  remaining quantity, one per OCA group, excluding covers of shorts and conditional orders (shown separately).
  Uncommitted cash = all cash − committed. Buying power is shown separately and never added.
- **FX.** Base-currency P&L uses each FIFO lot at its trade-date FX (`fxRateToBase` from Flex), split into price and
  currency effects. Where history doesn't reconstruct the current quantity, the reason is shown instead of a number.
- **Performance** is between stored snapshots, net of deposits and withdrawals (Modified Dietz). It warns if Flex
  cash flows haven't been imported.
- **Linking.** An IBKR account can be linked to one app user (unique index), and only accounts the connected session
  reports can be linked. Unlinking hides data without deleting it.

**Delivered**

- `ibkr-service/`:
  - connection with backoff and 30 s health checks, scheduler (5 min default), and settings persisted with 0600
    permissions;
  - endpoints `/health`, `/snapshot`, `/sync`, `/config`, `/test-connection`, `/flex/import`, `/logs`;
  - mock mode with labelled demo data and a demo Flex statement.
- `lib/ibkr/`: snapshot validation, mapping, coverage, orders and committed capital, history (FIFO FX, flows,
  original risk), sync planning, reconciliation, service client, import, sync, and the view loader.
- Models: `BrokerConnection`, `BrokerOrder` (order history with a status trail and initial trigger), `Execution`,
  `CashTransaction`, `FxRate`, `PortfolioSnapshot`, `SyncLog` (30-day TTL). Existing models gained optional fields
  only: broker summary, broker fields and `mergedIntoId`, `sector`, and price source `ibkr`.
- **Settings › Interactive Brokers:**
  - status for the service, TWS, paper/live and the last sync;
  - host, port and client ID, with test connection;
  - automatic sync and interval;
  - link and unlink accounts;
  - Sync now and Flex import;
  - app sync log and service log.
- **Command Center:**
  - net liquidation, IBKR cash (settled shown), buying power ("includes margin: not cash");
  - capital committed to buy orders, uncommitted cash;
  - risk to broker stops and unprotected exposure;
  - pending orders;
  - attention flags for missing or partial broker stops and upcoming earnings;
  - connection status, last sync and stale flag.
- **Portfolio:**
  - IBKR or Manual badge per position, broker stop per position;
  - reconciliation panel, working orders (with origin: TWS/mobile/web or API client);
  - IBKR cash (read-only) separate from manual cash;
  - performance net of deposits, cash flows (deposits, withdrawals, dividends, tax, interest, fees);
  - recent executions.
- **Risk:**
  - broker vs planned stops, coverage (full, partial, none), and what was excluded and why;
  - risk to stop, P&L at stop, unprotected quantity and value;
  - risk to planned stops on the uncovered part, original trade risk;
  - concentration, sector (IBKR industry, else Finnhub) and currency exposure;
  - earnings within 14 days (Finnhub calendar, US listings);
  - pending orders and the estimate caveat.
- `lib/terminal/context.server.ts`: `buildInvestmentContext` for Phase 3. It covers positions, cash, orders,
  watchlist, plans, daily SMAs, risk, freshness and gaps. It makes no recommendations.

**Test results (2026-12-10)**

- Vitest: 356 passed, 4 skipped (26 files). This includes 38 new brokerage-logic tests:
  - stop coverage: OCA, conditional, bracket, partial fill, shorts, multipliers, trailing, stop-limit, over-coverage;
  - committed capital;
  - FIFO FX and flips;
  - flows and Modified Dietz;
  - sync planning: out-of-order, incomplete, duplicate;
  - mapping, snapshot validation, reconciliation, original risk.
- Python: 24 passed, covering:
  - read-only lockdown on a real `ib_async.IB`;
  - normalisation, Flex parsing and token redaction;
  - reconnect after failure, and a failed sync keeping the previous snapshot;
  - auth, the Host check and config validation.
- `tsc --noEmit` is clean. ESLint is clean on all changed files; the 5 errors left are in untouched upstream files.
- Chrome (headless, against the **mock** service), 51/51:
  - Link, sync and reconcile, with no duplicate and planned levels carried over.
  - Broker fields are read-only.
  - Coverage numbers checked by hand, e.g. AAPL OCA → partial 60/100, risk $5,400, P&L at stop −$600.
  - Committed capital is $9,350.
  - Flex import is idempotent (2 new + 1 merged, then 0).
  - Hook auth returns 401 without the token.
  - A failed sync keeps the data and is flagged.
  - Stale flag, service offline with the app still usable, user isolation (a second user cannot see or link the
    account), and no console errors.
- Phase 1 Chrome regression: 47/47. Test users removed afterwards.
- **Paper account via IB Gateway (2026-12-11), partly verified.**
  - Verified: connection (read-only, port 4002), linking, sync and the hook. NLV, cash, buying power and uncommitted
    cash all match IBKR.
  - Two bugs found and fixed:
    - Re-subscribing to account updates timed out on the live Gateway, so every sync failed safely.
    - A new paper account sends only `TotalCashValue`, so its cash would have read $0.
  - Verified live with paper trades (a round trip, a protective stop, a bracket order and a resting limit order):
    - NLV, cash, cost basis, unrealized P&L and per-fill realized P&L all match IBKR.
    - Committed capital equals the sum of the working buy orders' quantity × limit; uncommitted cash = cash − committed.
    - Stop coverage and risk to stop match a hand calculation.
    - Orders placed in TWS / mobile (client 0) are visible.
  - More live-data bugs found and fixed:
    - Completed orders report totalQuantity 0; the amount filled is in filledQuantity.
    - Unused price fields arrive as 0 ("Limit 0.0000" on a stop), and plain stops repeat their stop price as
      trailStopPrice.
    - Bracket children placed in TWS reach the API with no parentId, so `whyHeld: "child"` is the only sign. These
      were labelled "Entry" and could have counted as protection before their entry filled.
    - Fields IBKR clears between syncs (such as that `child` flag) were never removed from stored orders.
  - Not yet verified live: Flex history import.
  - Not tested on a live (real-money) account.

**Known limitations (Phase 2)**

- Positions and orders are unverified on live data until paper trades are synced. Expect field-level surprises, e.g.
  accounts where `reqPositions` and `portfolio` disagree. These are reported as sync warnings.
- A page loaded during a sync can show part of the import, e.g. some of a batch of executions. It is complete on
  the next load, and the sync time updates only when the import has finished.
- When IBKR sends no per-currency cash balances, cash shows as IBKR's total in the base currency, with a sync warning.
  Currency exposure for that cash then shows as base currency only.
- The API gives only today's executions. Older history, deposits and trade-date FX need Flex, up to 365 days per
  query.
- Closed IBKR positions show no exit price. Their realized P&L comes from executions (FIFO realized, from Flex).
- Performance needs two hourly snapshots. Without a Flex import it can't tell deposits from gains, and says so.
- Original trade risk needs fills back to the start of the holding period and a stop seen by a sync after entry.
  Otherwise it shows "Not enough history".
- Earnings dates cover US listings only (Finnhub free calendar). Sector falls back to Finnhub for US stocks; others are
  "Unclassified".
- Prices for IBKR positions are IBKR's mark at the last sync, always labelled Delayed, unless the app's own feed is
  newer and real-time.
- The app converts IBKR cash at Yahoo FX, so its cash total can differ slightly from IBKR's own `TotalCashValue`. Both
  are shown.
- One service serves one IBKR login. The first app user to link an account owns it.
- In development, restart `npm run dev` after changing schema fields or the sync import (`lib/ibkr/*.server.ts`).
  Hot reload keeps the old Mongoose model, which silently drops new fields. It also kept running the old import code
  for the service hook: seen live, where a fix showed no effect until a restart.
