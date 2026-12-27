# Stuck or Not? Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship "Stuck or Not?", a Hevy Labs Insight entry: a Hevy user connects their account, picks a lift, and sees Stuck / Not stuck / Too early with the evidence and a next-session suggestion.

**Architecture:** One Cloudflare Worker (`src/worker.js`) serving a static single-page front end (`public/index.html`) and four routes (`/oauth/start`, `/oauth/callback`, `/api/lifts`, `/api/verdict`), with OAuth sessions in Workers KV. All plateau logic lives in a pure module (`src/rules.js`) tested with `node --test`.

**Tech Stack:** Cloudflare Workers + KV (wrangler 4.177), plain ES modules, single HTML file with inline CSS/JS, `node:test` + `node:assert` (Node 24). No dependencies, no framework, no build step.

**Spec:** `docs/superpowers/specs/2026-12-27-stuck-or-not-design.md`

## Global Constraints

- Repo: `C:\Users\edwar\Projects\stuck-or-not`, branch `main`. Node 24; run tests with `node --test`.
- Secrets come from bindings `env.HEVY_CLIENT_ID` and `env.HEVY_CLIENT_SECRET` only: locally from the gitignored `.env` via `npx wrangler dev --env-file .env`; deployed via `npx wrangler secret put HEVY_CLIENT_ID` / `HEVY_CLIENT_SECRET`. Never in `wrangler.jsonc`, the browser, git, or logs. Never `wrangler deploy --env-file`.
- OAuth scopes on the Hevy app: `read-workout`, `read-exercise` only. Authorize URL: `https://hevy.com/oauth/authorize?client_id=&redirect_uri=&state=`.
- Hevy API base `https://api.hevyapp.com`, header `Authorization: Bearer <token>`. Token endpoint `POST https://hevy.com/api/token`, `Content-Type: application/x-www-form-urlencoded`, `client_id` and `client_secret` in the body (no redirect_uri, no JSON).
- Rule constants: `WINDOW_DAYS = 21`, `MIN_RECENT_SESSIONS = 3`, `PROGRESS_RATIO = 1.02`, drop `0.10`; step/min `2.5` kg or `5` lb; `1 kg = 2.20462 lb`; e1RM = `weight_kg * (1 + reps / 30)`.
- Never read `rpe` or bodyweight. Exclude `set_type` `warmup` and `dropset`; keep `normal` and `failure`. Ignore rows with `reps == null || reps <= 0`.
- Cookies: `son_state` (Max-Age=600) and `son_sess` (Max-Age=5184000), both `HttpOnly; Secure; SameSite=Lax; Path=/`.
- KV binding `TOKENS`; key `sess:<id>`; value `{ access, refresh, exp, username }` (`exp` epoch ms).
- All `date` strings in `analyze()` output and headlines are UTC (`YYYY-MM-DD`; headlines say `Nov 22`).
- Exact copy strings in Tasks 2–3 must be copied verbatim (em dash `—`, `×`, `→`).
- **Gate: do not start Task 2 until Task 1's real Hevy login works end to end.**

## Review Focus

1. **Session rejected (401) or refresh fails** — the page must fall back to the Connect view with a Connect link, never a blank card or stuck spinner. (Task 4 refresh unit tests, Task 5 401 branch.)
2. **A user who trains in pounds** (Hevy stores 135 lb as `61.23` kg) — evidence shows `135 lb`, the suggestion is `120 lb` with a `5 lb` step; no `2.5 kg` number leaks into lb mode. (Task 3 tests.)
3. **Callback with a missing or wrong `state`** — 400 and no token exchange. (Task 1 curl check.)
4. **A lift with fewer than 3 recent sessions, no old history, or no sessions at all** — a `Too early` sentence with the count needed, never a crash or empty evidence card. (Task 2 tests, Task 5 walkthrough.)
5. **Accounts with more than 100 exercise templates** — every page is fetched, so later-alphabet lifts are still in the picker. (Task 4 count check.)

---

### Task 1: Login gate — scaffold, OAuth, `/api/me`

**Files:**
- Create: `.gitignore`, `.env.example`, `wrangler.jsonc`, `src/worker.js`, `public/index.html`

**Interfaces:**
- Produces: `wrangler.jsonc` `{ name: "stuck-or-not", main: "src/worker.js", compatibility_date: "2026-12-01", assets: { directory: "./public" }, kv_namespaces: [{ binding: "TOKENS", id: "<id>" }] }`.
- Produces: `src/worker.js` default export `{ async fetch(request, env) }` with `GET /oauth/start`, `GET /oauth/callback`, `GET /api/me`; KV entry `sess:<id>` = `{ access, refresh, exp, username }`; cookies as in Global Constraints.

- [ ] **Step 1: One-time user setup.** In `~/Projects/stuck-or-not`:
  - `npx wrangler login` (user signs in to Cloudflare in the browser).
  - `npx wrangler kv namespace create TOKENS` → record the printed `id`.
  - User creates the OAuth app at `https://developers.hevy.com/apps`: scopes `read-workout` + `read-exercise`; redirect URIs `http://localhost:8787/oauth/callback` and `https://stuck-or-not.<subdomain>.workers.dev/oauth/callback` (add both if the portal allows several; otherwise the localhost one now, swap before deploy).
  - Write `.env` at repo root with `HEVY_CLIENT_ID=…` and `HEVY_CLIENT_SECRET=…` (user pastes the secret directly into the file; never into chat or code).

- [ ] **Step 2: Static config files.**
  - `.gitignore`: `.wrangler/`, `node_modules/`, `.env`
  - `.env.example`: `HEVY_CLIENT_ID=` and `HEVY_CLIENT_SECRET=`
  - `wrangler.jsonc` exactly as in Interfaces, with the real KV id.
  - Check: `git check-ignore .env` prints `.env`.

- [ ] **Step 3: `src/worker.js` OAuth routes.** No framework; plain `Request`/`Response`/`URL`/`cookie` header parsing.
  - `GET /oauth/start`: `state = crypto.randomUUID()`; `redirect_uri = new URL('/oauth/callback', request.url).href`; 302 to `https://hevy.com/oauth/authorize` with query `client_id`, `redirect_uri`, `state` (via `URLSearchParams`); `Set-Cookie: son_state=<state>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`.
  - `GET /oauth/callback`: query `error` present → 302 `/?denied=1`. Missing `code`, or query `state` ≠ `son_state` cookie (or cookie missing) → plain-text 400. Else `POST https://hevy.com/api/token` with `URLSearchParams({ grant_type: 'authorization_code', code, client_id: env.HEVY_CLIENT_ID, client_secret: env.HEVY_CLIENT_SECRET })`; non-2xx → 502. Parse JSON: `sid = crypto.randomUUID()`; `await env.TOKENS.put('sess:' + sid, JSON.stringify({ access: t.access_token, refresh: t.refresh_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000, username: t.username }))`; `Set-Cookie: son_sess=<sid>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=5184000`; 302 `/`.
  - `GET /api/me`: read `son_sess` cookie → `env.TOKENS.get('sess:' + sid, 'json')` → 200 `{ "username": sess.username }`, else 401 `{ "error": "unauthorized" }`.

- [ ] **Step 4: `public/index.html` (minimal).** `<title>Stuck or Not?</title>`; on load `fetch('/api/me')`: 200 → text `Connected as <username>`; otherwise `<a href="/oauth/start">Connect Hevy</a>`; when the URL has `denied=1`, also show `Access was declined.`

- [ ] **Step 5: Verify the real login (gate).**
  - `npx wrangler deploy --dry-run` → prints `Read 1 file from the assets directory` and `Total Upload` with no errors.
  - Start `npx wrangler dev --env-file .env` (keep running, port 8787).
  - `curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8787/api/me` → `401`.
  - `curl -s -o /dev/null -w '%{http_code}\n' 'http://localhost:8787/oauth/callback?code=x&state=y'` → `400`.
  - `curl -sI http://localhost:8787/oauth/start` → `302` with `location: https://hevy.com/oauth/authorize?...client_id=...&redirect_uri=http%3A%2F%2Flocalhost%3A8787%2Foauth%2Fcallback&state=...`.
  - Open `http://localhost:8787/oauth/start` in a browser and sign in with the user's Hevy account (user completes any Hevy login/2FA). Expect the page to show `Connected as <username>`; reload shows the same (cookie + KV work).
  - Report the username. **Do not start Task 2 until this passes.**

- [ ] **Step 6: Commit.**
  `git add .gitignore .env.example wrangler.jsonc src/worker.js public/index.html && git commit -m "OAuth login with Hevy, KV session, /api/me" -- .gitignore .env.example wrangler.jsonc src/worker.js public/index.html` then confirm `git ls-files | grep -cx .env` → `0`.

---

### Task 2: Rules — sessions, top sets, verdict, evidence

**Files:**
- Create: `src/rules.js`, `test/rules.test.js`

**Interfaces:**
- Produces: `export function analyze(rows, nowMs)` returning
  `{ verdict, mode, topSets, oldBest, recentBest, sessionsRecent, sessionsOld, hiddenSessions, headline }`:
  - `verdict`: `'stuck' | 'not_stuck' | 'too_early'`; `mode`: `'weighted' | 'reps_only'`.
  - `topSets`: chronological, last 10: `{ date: 'YYYY-MM-DD', weightKg: number|null, reps: number, e1rm: number|null, recent: boolean }`; `e1rm` rounded to 1 decimal.
  - `oldBest` / `recentBest`: `{ value, date }` or `null`; weighted `value` = e1RM in kg (1 decimal); rep-only `value` = reps.
  - `hiddenSessions`: `{ count, text }` — count of sessions of the other mode; `text` is `""` when count is 0, else
    weighted mode: `` `${n} bodyweight session${n === 1 ? '' : 's'} hidden — this verdict only compares weighted top sets.` ``
    rep-only mode: `` `${n} weighted session${n === 1 ? '' : 's'} hidden — this verdict only compares bodyweight/rep sets.` ``
  - `headline`: stuck `"No new best in 3 weeks"`; not stuck weighted `` `Best e1RM went ${old.toFixed(1)} → ${recent.toFixed(1)} kg since ${MonD(date)}` ``; not stuck rep-only `` `Top set went ${old} → ${recent} reps` ``; too early with recent < 3: `` `Need ${3 - recent} more session${3 - recent === 1 ? '' : 's'} on this lift` `` (this wins when both conditions hold); too early with no old and ≥ 3 recent: `"Needs a session from 3+ weeks back"`. `MonD` = UTC short month + day, e.g. `Nov 22`.
- Rule order: working sets → group by `workout_id` (session start = `workout_start_time`; skip sessions with no start) → session top set: among sets with `weight_kg > 0 && reps > 0` the highest e1RM, else among sets with `reps > 0` the most reps (`weightKg: null`, `e1rm: null`); drop sessions with no top set → mode = any recent session (start ≥ `nowMs - 21 d`) whose top set is weighted ? `'weighted'` : `'reps_only'` → analysed sessions = sessions whose top set matches mode; the rest are hidden → recent vs old split on analysed sessions → verdict compares max e1RM (weighted) or max reps (rep-only) of recent against old × 1.02 (weighted) or old (rep-only). Empty input → `too_early`, `mode: 'reps_only'`, headline `"Need 3 more sessions on this lift"`, `topSets: []`, `oldBest: null`, `recentBest: null`, `hiddenSessions: { count: 0, text: '' }`.

- [ ] **Step 1: Write failing tests in `test/rules.test.js`.**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/rules.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 27, 12); // 2026-12-27 12:00 UTC
const row = (daysAgo, weightKg, reps, set_type = 'normal', workout = `w${daysAgo}`) => ({
  workout_id: workout,
  workout_start_time: new Date(NOW - daysAgo * DAY).toISOString(),
  weight_kg: weightKg, reps, set_type,
});

test('flat 3 weeks is stuck', () => {
  const r = analyze([row(35, 60, 8), row(28, 60, 8), row(14, 60, 8), row(7, 60, 8), row(0, 60, 8)], NOW);
  assert.equal(r.verdict, 'stuck'); assert.equal(r.mode, 'weighted');
  assert.equal(r.sessionsRecent, 3); assert.equal(r.sessionsOld, 2);
  assert.equal(r.oldBest.value, 76); assert.equal(r.recentBest.value, 76);
  assert.equal(r.headline, 'No new best in 3 weeks');
  assert.deepEqual(r.hiddenSessions, { count: 0, text: '' });
});

test('weight gain -> not stuck', () => {
  const r = analyze([row(35, 60, 8), row(14, 62.5, 8), row(7, 62.5, 8), row(0, 62.5, 8)], NOW);
  assert.equal(r.verdict, 'not_stuck');
  assert.equal(r.recentBest.value, 79.2);
  assert.equal(r.oldBest.date, '2026-11-22');
  assert.equal(r.headline, 'Best e1RM went 76.0 → 79.2 kg since Nov 22');
});

test('rep gain at same weight -> not stuck', () => {
  const r = analyze([row(30, 60, 8), row(14, 60, 8), row(7, 60, 8), row(0, 60, 9)], NOW);
  assert.equal(r.verdict, 'not_stuck'); assert.equal(r.recentBest.value, 78);
});

test('heavier weight, fewer reps, same e1RM -> stuck', () => {
  const r = analyze([row(30, 60, 8), row(14, 62.5, 6), row(7, 62.5, 6), row(0, 62.5, 6)], NOW);
  assert.equal(r.verdict, 'stuck'); assert.equal(r.recentBest.value, 75);
});

test('too early: fewer than 3 recent sessions', () => {
  const r = analyze([row(30, 60, 8), row(14, 60, 8), row(0, 60, 8)], NOW);
  assert.equal(r.verdict, 'too_early');
  assert.equal(r.headline, 'Need 1 more session on this lift');
});

test('too early: no history older than 3 weeks', () => {
  const r = analyze([row(14, 60, 8), row(7, 60, 8), row(0, 60, 8)], NOW);
  assert.equal(r.verdict, 'too_early');
  assert.equal(r.headline, 'Needs a session from 3+ weeks back');
});

test('empty history', () => {
  const r = analyze([], NOW);
  assert.equal(r.verdict, 'too_early'); assert.equal(r.mode, 'reps_only');
  assert.equal(r.headline, 'Need 3 more sessions on this lift');
  assert.equal(r.oldBest, null); assert.equal(r.recentBest, null);
});

test('warmups and dropsets excluded, failure kept', () => {
  const rows = [row(30, 60, 8), row(14, 60, 8), row(7, 60, 8),
    row(0, 100, 5, 'warmup'), row(0, 60, 8), row(0, 40, 12, 'dropset'), row(0, 70, 5, 'failure')];
  const r = analyze(rows, NOW);
  assert.equal(r.topSets.at(-1).weightKg, 70);
  assert.equal(r.topSets.at(-1).reps, 5);
});

test('rep-only lift: stuck and progressing', () => {
  const flat = analyze([row(30, null, 10), row(14, null, 10), row(7, null, 10), row(0, null, 10)], NOW);
  assert.equal(flat.mode, 'reps_only'); assert.equal(flat.verdict, 'stuck');
  const up = analyze([row(30, null, 10), row(14, null, 10), row(7, null, 10), row(0, null, 12)], NOW);
  assert.equal(up.verdict, 'not_stuck');
  assert.equal(up.headline, 'Top set went 10 → 12 reps');
});

test('mixed lift: hidden bodyweight sessions counted and explained', () => {
  const rows = [row(30, 60, 8), row(14, 60, 8), row(7, 60, 8), row(0, 60, 8), row(10, null, 15), row(3, null, 16)];
  const r = analyze(rows, NOW);
  assert.equal(r.mode, 'weighted'); assert.equal(r.sessionsRecent, 3);
  assert.deepEqual(r.hiddenSessions, { count: 2, text: '2 bodyweight sessions hidden — this verdict only compares weighted top sets.' });
});

test('only old weighted sessions -> rep-only, weighted sessions hidden', () => {
  const r = analyze([row(30, 60, 8), row(14, null, 8), row(7, null, 9), row(0, null, 9)], NOW);
  assert.equal(r.mode, 'reps_only'); assert.equal(r.verdict, 'too_early');
  assert.deepEqual(r.hiddenSessions, { count: 1, text: '1 weighted session hidden — this verdict only compares bodyweight/rep sets.' });
});

test('rows without reps ignored; sessions unordered in; topSets capped at 10', () => {
  const rows = [row(1, null, null, 'normal', 'dur')];
  for (let d = 91; d >= 0; d -= 7) rows.push(row(d, 60, 8));
  const r = analyze(rows.reverse(), NOW);
  assert.equal(r.topSets.length, 10);
  assert.equal(r.sessionsRecent, 4);
  assert.equal(r.topSets[0].date < r.topSets.at(-1).date, true);
});
```

- [ ] **Step 2: Run `node --test` — expect FAIL** (`Cannot find module .../src/rules.js`).
- [ ] **Step 3: Implement `analyze(rows, nowMs)` in `src/rules.js`** per the Interfaces block. Use `Date.UTC` for date strings (`toISOString().slice(0, 10)`) and `toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })` for `MonD`.
- [ ] **Step 4: Run `node --test` — expect all PASS.**
- [ ] **Step 5: Commit.** `git add src/rules.js test/rules.test.js && git commit -m "Plateau rule: sessions, top sets, verdict, evidence" -- src/rules.js test/rules.test.js`

---

### Task 3: Advice — anchor, units, form reset

**Files:**
- Modify: `src/rules.js`
- Test: `test/rules.test.js` (append)

**Interfaces:**
- Produces: `analyze(rows, nowMs, unit)` — `unit` is `'kg'`, `'lb'` or `undefined`. Result gains `unit` (`'kg' | 'lb'`), `anchor` (`{ date, weightKg, reps, e1rm } | null`) and `advice` (`string[]`); every other field unchanged.
- Unit: explicit `'kg'`/`'lb'` wins; otherwise, when `mode === 'weighted'`, take the median `weightKg` of the analysed top sets, convert to lb (`× 2.20462`), and pick `'lb'` if `Math.abs(lb - 5 * Math.round(lb / 5)) <= 0.3`, else `'kg'`; rep-only or no analysed sessions → `'kg'`.
- Anchor: among the last 3 analysed sessions (chronological), weighted: highest e1RM, tie → most recent; rep-only: most reps, tie → most recent; `null` when there are no analysed sessions.
- Advice only when `verdict === 'stuck'` (otherwise `[]`):
  - weighted: `aW` = displayed anchor weight (`Math.round(anchor.weightKg * 2.20462)` in lb, else `anchor.weightKg`); `step` = 5 (lb) or 2.5 (kg); `reset = Math.max(step, Math.round(0.9 * aW / step) * step)`.
    - `reset < aW`: line 1 `` `Form check: drop to ${reset} ${unit} for 3×${reps} with clean reps. Add ${step} ${unit} back each week you keep the reps clean, until you are past ${aW} ${unit}.` ``
    - otherwise line 1 `` `Form check: keep ${aW} ${unit} and do 3×${Math.max(1, reps - 2)} slow, strict reps. Add a rep each week until ${reps} clean, then chase ${reps + 1}.` `` — the suggested rep count is **floored at 1** (`Math.max(1, reps - 2)`), so top sets of 1, 2 or 3 reps all suggest `3×1`.
    - line 2, always: `` `If your form is fine at ${aW} ${unit}: hold the weight and chase ${reps + 1} on the top set. When every working set hits ${reps + 2}, add ${step} ${unit}.` ``
  - rep-only: one line `` `Form check: take the easier step of the variation (or add assistance) and rebuild 3×${reps} clean. If form is fine: chase ${reps + 1} on the top set.` ``
- Headline for `not_stuck` in weighted mode: `oldBest.value` / `recentBest.value` stay in kg; the headline converts them for display with `f = unit === 'lb' ? 2.20462 : 1`: `` `Best e1RM went ${(oldBest.value * f).toFixed(1)} → ${(recentBest.value * f).toFixed(1)} ${unit} since ${MonD(oldBest.date)}` `` (kg mode output identical to Task 2).

- [ ] **Step 1: Append failing tests.**

```js
test('advice anchor is best of last 3 analysed sessions, not the latest', () => {
  const r = analyze([row(30, 60, 8), row(21, 62.5, 6), row(14, 60, 8), row(7, 60, 7), row(0, 60, 6)], NOW);
  assert.equal(r.verdict, 'stuck');
  assert.equal(r.anchor.date, '2026-12-13'); assert.equal(r.anchor.reps, 8);
  assert.deepEqual(r.advice, [
    'Form check: drop to 55 kg for 3×8 with clean reps. Add 2.5 kg back each week you keep the reps clean, until you are past 60 kg.',
    'If your form is fine at 60 kg: hold the weight and chase 9 on the top set. When every working set hits 10, add 2.5 kg.',
  ]);
});

test('reset rounds to 2.5 kg: 100 -> 90, 20 -> 17.5', () => {
  for (const [w, reset] of [[100, 90], [20, 17.5]]) {
    const r = analyze([row(30, w, 8), row(14, w, 8), row(7, w, 8), row(0, w, 8)], NOW, 'kg');
    assert.match(r.advice[0], new RegExp(`^Form check: drop to ${reset} kg for 3×8 `));
  }
});

test('no lower weight possible -> rep-change reset (2.5 kg)', () => {
  const r = analyze([row(30, 2.5, 8), row(14, 2.5, 8), row(7, 2.5, 8), row(0, 2.5, 8)], NOW);
  assert.equal(r.unit, 'kg');
  assert.equal(r.advice[0], 'Form check: keep 2.5 kg and do 3×6 slow, strict reps. Add a rep each week until 8 clean, then chase 9.');
});

test('rep-change reset never suggests fewer than 1 rep (top sets of 1, 2, 3 reps)', () => {
  for (const reps of [1, 2, 3]) {
    const r = analyze([row(30, 2.5, reps), row(14, 2.5, reps), row(7, 2.5, reps), row(0, 2.5, reps)], NOW);
    assert.equal(r.verdict, 'stuck');
    assert.equal(r.advice[0],
      `Form check: keep 2.5 kg and do 3×1 slow, strict reps. Add a rep each week until ${reps} clean, then chase ${reps + 1}.`);
  }
});

test('pounds inferred from 135 lb weights stored as kg; 5 lb step', () => {
  const w = 135 / 2.20462;
  const r = analyze([row(30, w, 8), row(14, w, 8), row(7, w, 8), row(0, w, 8)], NOW);
  assert.equal(r.unit, 'lb');
  assert.deepEqual(r.advice, [
    'Form check: drop to 120 lb for 3×8 with clean reps. Add 5 lb back each week you keep the reps clean, until you are past 135 lb.',
    'If your form is fine at 135 lb: hold the weight and chase 9 on the top set. When every working set hits 10, add 5 lb.',
  ]);
});

test('pounds: 10 lb anchor cannot drop a step -> rep-change reset', () => {
  const w = 10 / 2.20462;
  const r = analyze([row(30, w, 8), row(14, w, 8), row(7, w, 8), row(0, w, 8)], NOW);
  assert.equal(r.unit, 'lb');
  assert.equal(r.advice[0], 'Form check: keep 10 lb and do 3×6 slow, strict reps. Add a rep each week until 8 clean, then chase 9.');
});

test('explicit unit overrides inference', () => {
  const r = analyze([row(30, 60, 8), row(14, 60, 8), row(7, 60, 8), row(0, 60, 8)], NOW, 'lb');
  assert.equal(r.unit, 'lb');
  assert.equal(r.advice[0], 'Form check: drop to 120 lb for 3×8 with clean reps. Add 5 lb back each week you keep the reps clean, until you are past 132 lb.');
});

test('rep-only advice', () => {
  const r = analyze([row(30, null, 8), row(14, null, 8), row(7, null, 8), row(0, null, 8)], NOW);
  assert.deepEqual(r.advice, ['Form check: take the easier step of the variation (or add assistance) and rebuild 3×8 clean. If form is fine: chase 9 on the top set.']);
});

test('lb mode converts the not-stuck headline too', () => {
  const r = analyze([row(35, 60, 8), row(14, 62.5, 8), row(7, 62.5, 8), row(0, 62.5, 8)], NOW, 'lb');
  assert.equal(r.headline, 'Best e1RM went 167.6 → 174.6 lb since Nov 22');
});

test('not stuck and too early carry no advice', () => {
  assert.deepEqual(analyze([row(30, 60, 8), row(14, 70, 8), row(7, 70, 8), row(0, 70, 8)], NOW).advice, []);
  assert.deepEqual(analyze([], NOW).advice, []);
  assert.equal(analyze([], NOW).anchor, null);
});
```

- [ ] **Step 2: Run `node --test` — expect the new tests FAIL.**
- [ ] **Step 3: Implement** the anchor/unit/advice pieces in `src/rules.js`; extend the signature to `analyze(rows, nowMs, unit)` (default `undefined`).
- [ ] **Step 4: Run `node --test` — expect all PASS.**
- [ ] **Step 5: Commit.** `git add src/rules.js test/rules.test.js && git commit -m "Advice: anchor set, kg/lb units, form reset with rep fallback" -- src/rules.js test/rules.test.js`

---

### Task 4: API routes — `/api/lifts`, `/api/verdict`, token refresh

**Files:**
- Modify: `src/worker.js`
- Create: `test/worker.test.js`

**Interfaces:**
- Consumes: `analyze(rows, nowMs, unit)` from `src/rules.js`; KV session `{ access, refresh, exp, username }`.
- Produces (named export from `src/worker.js`): `export async function refreshIfNeeded(env, sid, sess)` → `Promise<string | null>`: returns `sess.access` when `sess.exp > Date.now() + 60_000`; else `POST https://hevy.com/api/token` form `grant_type=refresh_token`, `refresh_token`, `client_id`, `client_secret`; non-2xx → `await env.TOKENS.delete('sess:' + sid)` and return `null`; ok → `env.TOKENS.put('sess:' + sid, JSON.stringify({ access: t.access_token, refresh: t.refresh_token ?? sess.refresh, exp: Date.now() + (t.expires_in ?? 3600) * 1000, username: sess.username }))` and return `t.access_token`.
- Produces: `GET /api/lifts` → 200 `[{ id, title, type }]` for templates whose `type` contains `reps` (fetch `https://api.hevyapp.com/v1/exercise_templates?page=<p>&pageSize=100`, stop when a page has fewer than 100 `exercise_templates`, max 20 pages); 401 `{ "error": "unauthorized" }` when no session/refresh fails.
- Produces: `GET /api/verdict?id=<templateId>&unit=kg|lb` → id must match `/^[A-Za-z0-9_-]{1,64}$/` else 400 `{ "error": "bad id" }`; unknown/missing `unit` → pass `undefined`; fetch `https://api.hevyapp.com/v1/exercise_history/<id>`; non-2xx → 502; 200 JSON is `analyze(json.exercise_history ?? [], Date.now(), unit)`.

- [ ] **Step 1: Write `test/worker.test.js`.**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshIfNeeded } from '../src/worker.js';

const fakeKV = () => { const m = new Map(); return { m,
  get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async k => { m.delete(k); } }; };

test('valid access token is returned without a network call', async () => {
  const env = { TOKENS: fakeKV() }, calls = [];
  globalThis.fetch = async (...a) => { calls.push(a); return new Response('{}'); };
  assert.equal(await refreshIfNeeded(env, 's1', { access: 'a1', refresh: 'r1', exp: Date.now() + 3_600_000 }), 'a1');
  assert.equal(calls.length, 0);
});

test('expiring token refreshes once, stores the rotated refresh token', async () => {
  const env = { TOKENS: fakeKV(), HEVY_CLIENT_ID: 'cid', HEVY_CLIENT_SECRET: 'cs' };
  let req;
  globalThis.fetch = async (url, init) => { req = { url, init };
    return new Response(JSON.stringify({ access_token: 'a2', refresh_token: 'r2', expires_in: 3600 }), { status: 200 }); };
  assert.equal(await refreshIfNeeded(env, 's1', { access: 'a1', refresh: 'r1', exp: Date.now() - 1, username: 'jane' }), 'a2');
  assert.equal(req.url, 'https://hevy.com/api/token');
  assert.equal(req.init.method, 'POST');
  assert.match(req.init.body.toString(), /grant_type=refresh_token/);
  const saved = JSON.parse(env.TOKENS.m.get('sess:s1'));
  assert.equal(saved.refresh, 'r2'); assert.equal(saved.access, 'a2'); assert.equal(saved.username, 'jane');
});

test('rejected refresh deletes the session and returns null', async () => {
  const env = { TOKENS: fakeKV(), HEVY_CLIENT_ID: 'cid', HEVY_CLIENT_SECRET: 'cs' };
  env.TOKENS.m.set('sess:s1', '{}');
  globalThis.fetch = async () => new Response('{}', { status: 400 });
  assert.equal(await refreshIfNeeded(env, 's1', { access: 'a1', refresh: 'r1', exp: 0 }), null);
  assert.equal(env.TOKENS.m.has('sess:s1'), false);
});
```

- [ ] **Step 2: Run `node --test` — expect FAIL** (`refreshIfNeeded` not exported).
- [ ] **Step 3: Implement** `refreshIfNeeded` and the two API routes in `src/worker.js` per Interfaces; use a small `getSession(request, env)` helper for cookie → KV, and return 401 `{ "error": "unauthorized" }` whenever the token is null.
- [ ] **Step 4: Run `node --test` — expect all PASS.**
- [ ] **Step 5: Verify against the live dev server** (`npx wrangler dev --env-file .env`, signed-in browser tab from Task 1):
  - `curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8787/api/lifts` → `401`.
  - In the signed-in browser tab open `http://localhost:8787/api/lifts` → a JSON array; count the entries (browser console `fetch('/api/lifts').then(r=>r.json()).then(a=>console.log(a.length))`) → **more than 100** (Hevy has ~400 templates, so pagination ran).
  - Open `http://localhost:8787/api/verdict?id=bad%20id` → `{"error":"bad id"}`; open `/api/verdict?id=<a template id from /api/lifts>` → a verdict object with `verdict`, `mode`, `topSets`, `advice`.
  - Pick a lift id from `/api/lifts` that the user has trained 3+ times over 3+ weeks (from the user's history) and open its verdict URL → a `stuck` or `not_stuck` verdict with an `anchor`.
- [ ] **Step 6: Commit.** `git add src/worker.js test/worker.test.js && git commit -m "API: lifts list, verdict endpoint, token refresh" -- src/worker.js test/worker.test.js`

---

### Task 5: Front end — picker, result, unit toggle

**Files:**
- Modify: `public/index.html`

**Interfaces:**
- Consumes: `GET /api/me` → `{ username }` | 401; `GET /api/lifts` → `[{ id, title, type }]`; `GET /api/verdict?id=&unit=` → Task 3 result.

- [ ] **Step 1: Build the three views in `public/index.html`** (inline CSS + JS, no external requests, system font stack, content max-width 560px, mobile first):
  - **Connect** (on `/api/me` 401): one line on what it reads (workouts and exercise templates, read-only), `<a href="/oauth/start">Connect Hevy</a>`; if `location.search` has `denied=1`, show `Access was declined.`
  - **Picker** (`/api/me` 200): `Connected as <username>`, a search `<input>`, and the filtered list of lift titles from `/api/lifts` as buttons (case-insensitive `includes`, scrollable list).
  - **Result**: fetch `/api/verdict?id=<id>` (no `unit` the first time). Render:
    - verdict badge text: `STUCK`, `NOT STUCK`, `TOO EARLY` (from `verdict`) and the `headline`;
    - evidence table from `topSets` (newest last): `date`, top set as `<weight> kg|lb × <reps>` (lb = `Math.round(weightKg * 2.20462) + ' lb'`; kg = `weightKg + ' kg'`), `e1RM <value> <unit>` (lb = kg e1RM × 2.20462, 1 decimal; `—` when `e1rm` is null), `(new)` marker on `recent` rows;
    - the line `Best last 3 weeks: <recentBest.value> vs <oldBest.value> before` (units: kg e1RM 1 decimal in kg, lb e1RM × 2.20462 1 decimal in lb, rep-only = reps);
    - `hiddenSessions.text` as a muted line only when non-empty;
    - a `kg | lb` toggle (buttons) that re-fetches `/api/verdict?id=<id>&unit=<other>` and re-renders, current `unit` highlighted;
    - **What to do next session** list from `advice` when non-empty;
    - a `← change lift` button back to the picker.
  - Any `/api/*` 401 → back to the Connect view. Any non-200 → one visible error line (`Could not load: <status>`), no alert().
- [ ] **Step 2: Walk through in the browser** (dev server + real session):
  - Pick a lift with 3+ sessions over 3+ weeks → verdict card, evidence table, advice or "not stuck" headline; `(new)` markers on recent rows.
  - Click `lb` → all weights/advice numbers switch to lb with 5 lb steps; click `kg` → back.
  - Pick a lift with fewer than 3 recent sessions → `TOO EARLY` + "Need N more sessions…", no table crash.
  - Search box narrows the picker list; `← change lift` returns and re-fetches.
  - A lift with mixed bodyweight/weighted sessions shows the hidden-sessions line with the count.
- [ ] **Step 3: Commit.** `git add public/index.html && git commit -m "Page: lift picker, verdict, evidence, unit toggle, advice" -- public/index.html`

---

### Task 6: Deploy, GitHub, README, screenshots

**Files:**
- Create: `README.md`, `docs/screenshots/01-picker.png`, `02-stuck.png`, `03-advice.png` (names may vary)

- [ ] **Step 1: Write `README.md`**: one-paragraph what/why (Insight entry; gap in Hevy Trainer's plateau indicator); link to the spec; local dev (`npx wrangler dev --env-file .env`); tests (`node --test`); secrets (`.env` locally, `npx wrangler secret put HEVY_CLIENT_ID` and `HEVY_CLIENT_SECRET` for deploy — never `wrangler deploy --env-file`); Hevy app settings (scopes `read-workout` + `read-exercise`; redirect URIs `http://localhost:8787/oauth/callback`, `https://stuck-or-not.<subdomain>.workers.dev/oauth/callback`); deploy `npx wrangler deploy`; submission checklist (live link, public repo, 3 screenshots, intake form `https://developers.hevy.com/labs`).
- [ ] **Step 2: Secret hygiene check.** `git ls-files | grep -x .env` → empty; `git log --all --oneline -- .env` → empty; `grep -rn "HEVY_CLIENT_SECRET=" --include='*.jsonc' --include='*.js' --include='*.html' .` → no real value.
- [ ] **Step 3: GitHub.** `gh repo create stuck-or-not --public --source=. --push` → then `git rev-parse HEAD origin/main` matches.
- [ ] **Step 4: Deploy.** Confirm the production redirect URI is registered on the Hevy OAuth app, then:
  `npx wrangler secret put HEVY_CLIENT_ID`, `npx wrangler secret put HEVY_CLIENT_SECRET`, `npx wrangler deploy`.
  - `curl -sI https://stuck-or-not.<subdomain>.workers.dev/oauth/start | head -4` → `302` + `location: https://hevy.com/oauth/authorize?...client_id=...&redirect_uri=https%3A%2F%2Fstuck-or-not...&state=...`.
  - Open the live URL in a browser, sign in with the real Hevy account, get a verdict on a real lift.
- [ ] **Step 5: Screenshots.** Capture 3 into `docs/screenshots/`: picker with a lift selected, a STUCK verdict with its evidence table, and the advice block (advice can be in the same shot as the verdict if it fits; then use a NOT STUCK or TOO EARLY shot as the third).
- [ ] **Step 6: Commit and push.** `git add README.md docs/screenshots && git commit -m "README, deploy notes, submission screenshots" -- README.md docs/screenshots && git push`; confirm `git rev-parse HEAD origin/main` match.

---

## Out of scope (deliberately not built)

AI/LLM advice, logout, account storage beyond the KV token, cardio/distance lifts, webhooks, charts beyond the evidence table, and the intake-form submission itself (user does that).
