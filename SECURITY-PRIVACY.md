# Privacy and secret handling

This is a public fork. Nothing private may be committed: no credentials, no brokerage account identifiers (paper
accounts included), and no balances, positions, orders, fills, statements or research about the owner's portfolio.

## Guards

| Layer | What it does | Blocks? |
| --- | --- | --- |
| `pre-commit` hook (`.githooks/pre-commit`) | Scans the added lines of the staged diff and the staged file names | Yes, the commit fails |
| `pre-push` hook (`.githooks/pre-push`) | Scans every commit being pushed: added lines, file names and commit messages. Catches commits made with `--no-verify` | Yes, the push fails |
| CI (`.github/workflows/privacy.yml`) | The same check over the whole tree, plus Gitleaks over the pushed commits | Fails the run (cannot un-publish; it is the backstop) |
| App logs (`lib/redact.ts`, `ibkr-service/mwt_ibkr/redact.py`) | Every server console call and Python log record is redacted: account ids become `DU…67`, credential-like strings are removed | n/a |
| AI requests (`lib/ai/privacy.ts`) | The request is refused before sending if it contains an account id, the user's name or email, or credential-like text | Yes, nothing is sent |

Install the hooks once per clone:

```sh
npm run privacy:install   # git config core.hooksPath .githooks
npm run privacy:check     # scan the whole working tree by hand
```

The check (`scripts/privacy-check.mjs`) looks for IBKR account ids, API keys (OpenAI, Anthropic, Google, GitHub,
AWS, Slack), private keys, database URLs with real passwords, Flex tokens, `.env` files, key/certificate files and
statement exports (OFX/QFX, Flex and activity reports).

Exact private values (your real account ids, name, email) go in `.git/info/privacy-denylist`, one per line. That file
sits inside `.git`, so it is never committed; the hooks match it case-insensitively. CI cannot see it, so CI relies on
the patterns only.

### Synthetic data only

Tests, mocks, fixtures, documentation and code comments use synthetic values only. The reserved synthetic account
ids are `DU1234567`, `DUR123456`, `DF1234567`, `U1234567` and `U7654321`; any other id-shaped value is blocked.
Synthetic credentials in tests carry a `privacy-allow` comment on the same line and are listed in `.gitleaks.toml`.
Never paste real figures from a paper or live account into docs, even to record a successful verification: describe
what was checked instead.

## Incident log

### 2026-12-11: paper account identifier in a code comment

- **What:** a real IBKR paper-trading account identifier was written into a code comment in `lib/ai/privacy.ts` and
  pushed to `market-wizards-terminal`. A pre-commit grep flagged it, but the command did not stop on the finding.
  It was an account number only: no credentials, balances or positions. A paper account cannot move real money.
- **Also found in the review:** the Phase 2 and 3 change logs in `ROADMAP.md` recorded the paper account's activity
  (symbols traded, realized P&L, committed capital, stop distances). These were replaced with descriptions of what
  was verified.
- **Remediation:**
  1. The two affected commits were squashed into one clean commit and pushed with `--force-with-lease` pinned to the
     expected remote commit.
  2. Verified: the identifier is absent from every reachable commit, branch and tag in the fork (`git log --all -S`
     and `git grep` over `git rev-list --all`), and the local reflog was expired and garbage-collected.
  3. Full history scanned for credentials (API keys, tokens, database URLs with passwords, private keys): only
     placeholders and synthetic test values were found. No `.env` file has ever been committed.
  4. Blocking pre-commit and pre-push hooks, CI secret scanning, log redaction and the synthetic-data rule (above)
     were added.
- **Residual exposure:** GitHub keeps unreachable commits and can serve them to anyone who knows their full hash.
  Removing them needs a GitHub Support request (Settings → Support → "Remove cached data / sensitive data") naming the
  repository and the two orphaned commit hashes. Until then the identifier exists only in that cache.
- **Open item:** the paper-account activity removed from `ROADMAP.md` (symbols, realized P&L, committed capital) is
  still in earlier reachable commits from Phase 2 onwards. It contains no identifiers or credentials. Removing it
  needs a wider history rewrite (Phase 2–3 commits and their approval tags) and is awaiting the owner's decision.
