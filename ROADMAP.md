# Market Wizards Terminal: roadmap and architecture

Market Wizards Terminal is a personal, local-first investment terminal built on top of OpenStock. It runs on the
branch `market-wizards-terminal`; `upstream` is the original OpenStock repo.

## 1. Starting point (inspected 2026-12-10)

| Item | Value |
| --- | --- |
| Upstream commit | `78247c1` (OpenStock main, Dec 2026) |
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

### Phase 2: Broker data (read-only IBKR)

IBKR Client Portal Web API or Flex queries; accounts, positions, cash, executions and open orders, imported read-only into
`PortfolioAccount`, `Position`, `Execution` and `BrokerOrder`. Trade-date FX for P&L.

### Phase 3: AI research and briefings

Provider interface with Gemini and Ollama; research records per instrument; scheduled daily briefing (Inngest);
opportunity screening against plans.

### Phase 4: Journal, knowledge base, performance

Investment journal, searchable research memory, and tracking how past plans and recommendations performed.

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
