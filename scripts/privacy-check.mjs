#!/usr/bin/env node
// Blocks commits and pushes that would publish secrets or private account data.
//
//   node scripts/privacy-check.mjs --staged   pre-commit: lines added in the staged diff, and staged file names
//   node scripts/privacy-check.mjs --push     pre-push: every commit being pushed (added lines and messages)
//   node scripts/privacy-check.mjs --all      CI: every tracked file in the working tree
//
// Exact private values (your account ids, name, email, ...) go in .git/info/privacy-denylist, one per line. That
// file lives inside .git and is never committed. MWT_PRIVACY_DENYLIST can point to another file.
// A line containing `privacy-allow` is skipped: use it only for synthetic test values.
// Exit code 1 blocks the git operation.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Reserved synthetic account ids for tests, mocks and docs. Sequential digits, never real. Use only these.
export const SYNTHETIC_ACCOUNT_IDS = new Set(['DU1234567', 'DUR123456', 'DF1234567', 'U1234567', 'U7654321']);

export const PATTERNS = [
    { name: 'IBKR account id', re: /\b(?:DU|DF)[A-Z]?\d{5,8}\b|\bU\d{7,8}\b/g, placeholder: (m) => SYNTHETIC_ACCOUNT_IDS.has(m[0]) },
    { name: 'OpenAI-style API key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g },
    { name: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
    { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
    { name: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{30,}/g },
    { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/g },
    { name: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
    { name: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
    { name: 'database URL with a password', re: /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis):\/\/[^\s:/@"'`]+:([^\s@"'`]+)@[^\s"'`]+/g, placeholder: (m) => /^(pass(word)?|change-?me|example|secret|<[^>]+>|\$\{?\w+\}?|\*+|xxx+|user)$/i.test(m[1]) },
    { name: 'IBKR Flex token', re: /\bFLEX_TOKEN\s*=\s*['"]?\d{15,}/g },
];

const BLOCKED_FILES = [
    { re: /(^|\/)\.env(\.[\w-]+)?$/, allow: /\.example$/, why: 'environment file (secrets belong only in local .env)' },
    { re: /\.(pem|p12|pfx|key)$/i, why: 'key or certificate file' },
    { re: /(^|\/)credentials[^/]*\.json$/i, why: 'credentials file' },
    { re: /\.(ofx|qfx)$/i, why: 'bank or brokerage statement export' },
    { re: /(^|\/)[^/]*(statement|flex[-_]?query|activity[-_]?report)[^/]*\.(xml|csv|pdf)$/i, why: 'brokerage statement or Flex report' },
];

export function loadDenylist(root = '.') {
    const paths = [process.env.MWT_PRIVACY_DENYLIST, `${root}/.git/info/privacy-denylist`].filter(Boolean);
    const out = [];
    for (const p of paths) if (existsSync(p)) for (const l of readFileSync(p, 'utf8').split('\n')) { const v = l.trim(); if (v && !v.startsWith('#') && v.length >= 3) out.push(v); }
    return out;
}

const mask = (v) => (v.length <= 6 ? '***' : `${v.slice(0, 3)}…${v.slice(-2)} (${v.length} chars)`);

// Returns findings for one piece of text. Values are masked so the report itself does not leak them.
export function scanText(text, where, denylist = []) {
    const findings = [];
    const lines = text.split('\n');
    lines.forEach((line, i) => {
        if (/privacy-allow|gitleaks:allow/.test(line)) return;
        for (const p of PATTERNS) {
            for (const m of line.matchAll(p.re)) {
                if (p.placeholder && p.placeholder(m)) continue;
                findings.push({ where: `${where}:${i + 1}`, what: p.name, value: mask(m[0]) });
            }
        }
        const lower = line.toLowerCase();
        for (const d of denylist) if (lower.includes(d.toLowerCase())) findings.push({ where: `${where}:${i + 1}`, what: 'denylisted private value', value: mask(d) });
    });
    return findings;
}

export function checkFileName(path) {
    for (const b of BLOCKED_FILES) if (b.re.test(path) && !(b.allow && b.allow.test(path))) return { where: path, what: b.why, value: '' };
    return null;
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

// Added lines of a unified diff, keyed by file
function addedLines(diff) {
    const out = [];
    let file = '';
    for (const line of diff.split('\n')) {
        if (line.startsWith('+++ ')) file = line.slice(4).replace(/^b\//, '');
        else if (line.startsWith('+') && !line.startsWith('+++')) out.push({ file, text: line.slice(1) });
    }
    return out;
}

function scanDiff(diff, label, denylist) {
    const findings = [];
    for (const { file, text } of addedLines(diff)) findings.push(...scanText(text, `${label} ${file}`, denylist).map((f) => ({ ...f, where: `${label} ${file}` })));
    return findings;
}

function run(mode) {
    const denylist = loadDenylist();
    const findings = [];
    if (mode === '--staged') {
        for (const f of git('diff', '--cached', '--name-only', '--diff-filter=ACMR').split('\n').filter(Boolean)) { const b = checkFileName(f); if (b) findings.push(b); }
        findings.push(...scanDiff(git('diff', '--cached', '-U0', '--no-color', '--diff-filter=ACMR'), 'staged', denylist));
    } else if (mode === '--push') {
        const input = readFileSync(0, 'utf8').trim();
        for (const line of input.split('\n').filter(Boolean)) {
            const [, localSha, , remoteSha] = line.split(/\s+/);
            if (!localSha || /^0+$/.test(localSha)) continue; // deleting a ref
            const range = /^0+$/.test(remoteSha) ? [localSha, '--not', '--remotes'] : [`${remoteSha}..${localSha}`];
            for (const sha of git('rev-list', ...range).split('\n').filter(Boolean)) {
                const short = sha.slice(0, 7);
                findings.push(...scanText(git('log', '-1', '--format=%B', sha), `commit ${short} message`, denylist));
                for (const f of git('diff-tree', '--no-commit-id', '--name-only', '-r', '--diff-filter=ACMR', sha).split('\n').filter(Boolean)) { const b = checkFileName(f); if (b) findings.push({ ...b, where: `commit ${short} ${f}` }); }
                findings.push(...scanDiff(git('show', '--format=', '-U0', '--no-color', '--diff-filter=ACMR', sha), `commit ${short}`, denylist));
            }
        }
    } else if (mode === '--all') {
        for (const f of git('ls-files').split('\n').filter(Boolean)) {
            const b = checkFileName(f);
            if (b) { findings.push(b); continue; }
            if (/\.(png|jpe?g|gif|ico|webp|woff2?|ttf|pdf|zip|lock)$|package-lock\.json$/i.test(f) || !existsSync(f)) continue;
            findings.push(...scanText(readFileSync(f, 'utf8'), f, denylist));
        }
    } else {
        console.error('usage: privacy-check.mjs --staged | --push | --all');
        process.exit(2);
    }
    if (findings.length) {
        console.error(`\nPrivacy check FAILED: ${findings.length} finding(s). Nothing was ${mode === '--push' ? 'pushed' : mode === '--staged' ? 'committed' : 'approved'}.\n`);
        for (const f of findings.slice(0, 50)) console.error(`  ${f.where}: ${f.what}${f.value ? ` ${f.value}` : ''}`);
        console.error('\nRemove the value (use synthetic data in tests and docs). For a synthetic test value only, add `privacy-allow` on that line.\n');
        process.exit(1);
    }
    console.log(`Privacy check passed (${mode.slice(2)}${denylist.length ? `, ${denylist.length} denylisted value(s)` : ', no local denylist'}).`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) run(process.argv[2]);
