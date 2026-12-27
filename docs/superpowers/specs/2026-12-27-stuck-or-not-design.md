# Stuck or Not? — design

Date: 2026-12-27 · Hevy Labs, Insight category · submissions close 2027-01-16

## Intent

For a lift the user picks, say whether they have plateaued, show the evidence, and give
something concrete to do next session.

Hevy already has a plateau indicator, but only inside Hevy Trainer program workouts (no
weight/reps increase for 4 workouts, or 2 for beginners, and latest estimated 1RM ≤ the
1RM at the start of that window). Lifts in a user's own routines get no alarm. This app
fills that gap for any lift in the account.

Why Insight: a verdict, its evidence, and an action, from deterministic rules. No AI.

## Goals

- Connect with Hevy over OAuth, read-only (`read-workout`, `read-exercise`).
- Pick any lifted exercise from the account's templates and get `Stuck`, `Not stuck`, or
  `Too early`.
- Evidence on the same screen: the top working set per session (date, weight × reps,
  e1RM) and the two numbers the verdict compares.
- When stuck, two suggestions in fixed order: form reset (drop 10%) first, double
  progression second.
- Works for a stranger's account on first connect — the judges will use their own.
- Live at `https://stuck-or-not.<subdomain>.workers.dev`, repo on GitHub, three
  screenshots for the intake form.

## Non-goals

- No AI or LLM anywhere (Insight category, not AI and agents).
- No writes to the account: no workout/routine edits, no webhooks.
- No analysis of duration- or distance-only exercises (cardio, planks, carries) — the
  lift picker offers only rep-based exercise types.
- No own user accounts, no analytics, no stored workout data; history is fetched per
  request and only tokens are stored.
- No logout flow; a cleared/invalid session simply shows the Connect screen again.

## Constraints from the Hevy API (checked against the OpenAPI spec, 2026-12-27)

- OAuth app: client id and secret. Authorize:
  `https://hevy.com/oauth/authorize?client_id=…&redirect_uri=…&state=…` → back with
  `code` (one use, 10 minutes) → `POST https://hevy.com/api/token` from the server with
  `grant_type=authorization_code`, `code`, `client_id`, `client_secret` → JSON with
  `access_token` (1 hour), `refresh_token`, `user_id`, `username`, `profile_pic`.
- Refresh tokens are single-use: each refresh returns a new `refresh_token` and the old
  one stops working. Save the new one before using the new access token. Do not refresh
  the same token from two places at once.
- Scopes are chosen when the app is created in the developer portal (not passed on the
  authorize URL). Needed: `read-workout` (exercise history) and `read-exercise`
  (exercise templates).
- `GET /v1/exercise_history/{exerciseTemplateId}` → `{ exercise_history: [...] }`, one
  row per set, no pagination (optional `start_date`/`end_date`). Row fields:
  `workout_id`, `workout_title`, `workout_start_time`, `workout_end_time`,
  `exercise_template_id`, `weight_kg`, `reps`, `distance_meters`, `duration_seconds`,
  `rpe`, `custom_metric`, `set_type` (`warmup` | `normal` | `failure` | `dropset`).
- `GET /v1/exercise_templates?page=&pageSize=` → paginated, `pageSize` max 100. Item
  fields include `id`, `title`, `type`, `primary_muscle_group`, `equipment`, `is_custom`,
  `thumbnail_url`. `type` values: `weight_reps`, `reps_only`, `bodyweight_reps`,
  `bodyweight_assisted_reps`, `duration`, `weight_duration`, `distance_duration`,
  `short_distance_weight`.
- `rpe` is optional and often null; there is no bodyweight field. Neither the verdict
  nor the advice may depend on RPE or on bodyweight.
- 10 connected accounts work immediately, no review needed.
- Request details: API base `https://api.hevyapp.com`, header `Authorization: Bearer
  <access_token>`. Token endpoint `POST https://hevy.com/api/token`,
  `Content-Type: application/x-www-form-urlencoded` for both exchange and refresh,
  `client_id` and `client_secret` in the body (no `redirect_uri`, no basic auth, no
  JSON). Refresh: `grant_type=refresh_token`, `refresh_token`, `client_id`,
  `client_secret`. The refresh response carries `access_token`, `expires_in`,
  `refresh_token` (no username/profile_pic); `exp = now + expires_in * 1000`, fall back
  to 3600 s if `expires_in` is absent.

## Plateau rule (agreed with the user)

Constants: `WINDOW_DAYS = 21`, `MIN_RECENT_SESSIONS = 3`, `PROGRESS_RATIO = 1.02`,
`DROP_PCT = 0.10`, `STEP_KG = 2.5`.

1. Working sets only: drop `set_type === 'warmup'` and `set_type === 'dropset'`; keep
   `normal` and `failure`. Ignore rows with no reps. (Warmups are not a max effort;
   dropsets are back-off sets and would distort the top set.)
2. Group rows by `workout_id` into sessions, ordered by `workout_start_time`; keep the
   API's order of rows within a workout.
3. A session's **top set**:
   - If any working set has `weight_kg > 0` and `reps > 0`: the set with the highest
     Epley e1RM = `weight_kg × (1 + reps / 30)`.
   - Else (rep-only / bodyweight): the set with the most reps; e1RM is null.
   - A session with no qualifiable set is skipped.
4. `now` is the request time. **recent** = sessions starting at or after `now − 21 days`;
   **old** = the rest.
5. Verdict:
   - **Too early** — fewer than 3 recent sessions, or no old sessions. The response says
     which is missing (sessions still needed, or that history from 3+ weeks back is
     needed).
   - **Stuck** — weighted lift: max e1RM in recent ≤ 1.02 × max e1RM in old.
     Rep-only lift: max reps in recent ≤ max reps in old.
   - **Not stuck** — otherwise.
6. A lift is judged as rep-only when no session in recent has a weighted top set
   (`weight_kg > 0`). Weighted and rep-only are judged separately.

Settled edge cases (builder check, 2026-12-27):

- **Mixed lifts** (pull-ups logged bodyweight one week and loaded the next): in weighted
  mode, only sessions whose top set has `weight_kg > 0` are counted and shown; rep-only
  sessions are dropped before step 4. Rep-only mode is the mirror: only sessions with a
  rep-only top set. So a weighted lift whose only weighted session is 4 weeks ago is
  `Too early` (no weighted history 3+ weeks back), not a crash.
- A lift with no sessions at all is `Too early`, mode reported as `reps_only`, headline
  "Need 3 more sessions on this lift".
- Too-early precedence: fewer than 3 recent sessions wins ("Need N more sessions on this
  lift"); only when that is satisfied and `old` is empty does it say "Needs a session
  from 3+ weeks back".
- `latestTopSetWeight` / `topSetReps` for the advice = the most recent session's top set
  *in the analysed mode's sessions* (i.e. the most recent weighted top set in weighted
  mode).
- Reset rounding: nearest `2.5` kg, halves rounding up, minimum `2.5` kg.

## Evidence and advice (agreed with the user)

`analyze(rows, nowMs)` returns exactly this shape:

```
{
  verdict: "stuck" | "not_stuck" | "too_early",
  mode: "weighted" | "reps_only",
  topSets: [{ date, weightKg, reps, e1rm, recent }],  // chronological, last 10 shown
  oldBest:   { value, date },      // e1RM (weighted) or reps (rep-only); null if none
  recentBest:{ value, date },
  sessionsRecent, sessionsOld,
  headline: "…",                   // one line
  advice: ["…", "…"]               // empty unless stuck
}
```

Headlines: stuck — "No new best in 3 weeks"; not stuck — "Best e1RM went 74.0 → 76.0 kg
since Dec 5" (or for rep-only, "Top set went 8 → 9 reps"); too early — "Need N more
sessions on this lift" or "Needs a session from 3+ weeks back".

Advice when **stuck**, weighted, in this order:

1. Form reset. `resetKg = max(STEP_KG, round(0.9 × latestTopSetWeight / 2.5) × 2.5)`
   (60 → 55, 100 → 90, 20 → 17.5, never below 2.5).
   "Form check: drop to [resetKg] kg for 3×[topSetReps] with clean reps. Add 2.5 kg back
   each week you keep the reps clean, until you are past [latestTopSetWeight] kg."
2. Double progression.
   "If your form is fine at [latestTopSetWeight] kg: hold the weight and chase
   [topSetReps + 1] on the top set. When every working set hits [topSetReps + 2], add
   2.5 kg."

`topSetReps` / `latestTopSetWeight` come from the most recent session's top set.

Advice when stuck, rep-only: "Form check: take the easier step of the variation (or add
assistance) and rebuild 3×[reps] clean. If form is fine: chase [reps + 1] on the top
set."

Not stuck and too early: `advice` is empty.

Screen sketch:

```
Stuck or Not?                      [Bench Press (Barbell) ▾]

STUCK — no new best in 3 weeks

Top set each session
  Dec 04   60 kg × 8      e1RM 76.0
  Dec 11   60 kg × 8      e1RM 76.0
  Dec 18   62.5 kg × 6    e1RM 75.0
  Dec 26   60 kg × 8      e1RM 76.0
  Best last 3 wks 76.0  vs  76.0 before  →  flat

What to do next session
  1. Form check: drop to 55 kg for 3×8 with clean reps. Add 2.5 kg back each week you
     keep the reps clean, until you are past 60 kg.
  2. If your form is fine at 60 kg: hold the weight and chase 9 on the top set. When
     every working set hits 10, add 2.5 kg.
```

## Architecture (approach A, chosen by the user)

Repo at `C:\Users\edwar\Projects\stuck-or-not`:

```
wrangler.jsonc      name stuck-or-not, assets ./public, KV binding TOKENS, var HEVY_CLIENT_ID
src/worker.js       fetch handler: OAuth + JSON API. No framework.
src/rules.js        pure analyze(rows, nowMs); imports nothing
test/rules.test.js  node:test + node:assert fixtures
public/index.html   single page, inline CSS and JS, no build step
README.md           what it is, local checks, deploy + Hevy app setup
.gitignore          .wrangler, node_modules
```

Worker routes:

- `GET /oauth/start` → new `state` (crypto.randomUUID()), set cookie `son_state`
  (HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age=600), 302 to the Hevy authorize URL.
  `redirect_uri` = `new URL('/oauth/callback', request.url)`.
- `GET /oauth/callback` → 400 unless `state` equals the cookie and `code` is present;
  POST the token exchange with client id and secret; create session id
  `crypto.randomUUID()`, KV put `sess:<id>` = `{ refresh, access, exp }`, set cookie
  `son_sess` (HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age=60 days), 302 to `/`.
  `error=access_denied` → 302 to `/?denied=1` and the page says access was declined.
- `GET /api/lifts` → session → access token → `/v1/exercise_templates` pages of 100 until
  a page returns fewer than 100 → `[{ id, title, type }]` filtered to types containing
  `reps`. All templates are returned; search happens in the browser.
- `GET /api/verdict?id=<templateId>` → id must match `/^[A-Za-z0-9_-]{1,64}$/` → fetch
  `/v1/exercise_history/{id}` → `analyze(rows, Date.now())` → JSON.
- No session, unknown session, or failed refresh → 401 JSON; the page returns to the
  Connect state.

Access tokens: read KV entry; if `exp` is within 60 s, refresh, save the returned
`refresh_token` and `access_token` + new `exp`, then call the API. A refresh rejected by
Hevy deletes the KV entry and returns 401.

`shortcut: two tabs refreshing at the same moment can invalidate each other's refresh
token; upgrade to a per-user Durable Object lock only if a user hits it.`

Front-end, one page, three states: Connect (says it reads workouts and exercise
templates, read-only; one "Connect Hevy" button) → lift picker (search box over the list)
→ result (verdict badge, headline, evidence table with date / top set / e1RM / recent
marker, old vs recent best, advice block). Loading and error states. Mobile-first width.
No external assets, system fonts.

Security: the client secret exists only as the Worker secret `HEVY_CLIENT_SECRET`;
tokens never reach the browser; cookies HttpOnly/Secure/SameSite=Lax; `state` checked;
`id` validated; no tokens logged; `/api/*` returns only computed numbers.

## Testing and verification

- `node --test test/rules.test.js` with fixtures: flat 3 weeks → stuck + both advice lines
  with the right numbers; e1RM up by weight → not stuck; e1RM up by reps only → not
  stuck; weight up and reps down at the same e1RM → stuck; 2 recent sessions → too early;
  no old sessions → too early; warmup and dropset rows excluded, failure included;
  rep-only lift stuck and progressing; reset weight rounding (60 → 55, 100 → 90,
  20 → 17.5, 2.5 → 2.5); rows with null weight or reps ignored.
- After deploy: `npx wrangler deploy --dry-run` reports 1 asset from `./public`;
  `curl -sI …/oauth/start` is a 302 to hevy.com carrying client_id, redirect_uri and
  state; `/api/lifts` and `/api/verdict` without a cookie are 401; connecting with a real
  Hevy account returns a lift list and a verdict on a lift with 3+ sessions over 3+
  weeks.

## One-time setup that needs the user

1. `npx wrangler login`.
2. `npx wrangler kv namespace create TOKENS` → put the id in `wrangler.jsonc`.
3. Create the OAuth app at developers.hevy.com/apps, scopes `read-workout` +
   `read-exercise`, redirect URI `https://stuck-or-not.<subdomain>.workers.dev/oauth/callback`
   → client id into `wrangler.jsonc`, client secret via `npx wrangler secret put HEVY_CLIENT_SECRET`.
4. Create a public GitHub repo and push (the submission needs a repo link).
5. `npx wrangler deploy`, then test with the user's account and one friend's account.
6. Three screenshots of the working app for the intake form.

## Approaches considered

- **A (chosen)** — single Cloudflare Worker with static assets in `public/`, KV for
  sessions, plugin-free JS. One deploy, no framework, same GitHub + Cloudflare flow as the
  user's other sites.
- **B** — Next.js on Vercel. Same behaviour, a framework and a build step and another
  account for one page and four endpoints.
- **C (dropped)** — static page calling Hevy from the browser. Not possible: token
  exchange needs the client secret, the docs show no public-client flow, and a personal
  API key only serves the author's own account while the judges must connect theirs.

## What's left to the builder

Visual design (layout, colour, type), copy wording beyond the required numbers and lines
above, whether to draw a small sparkline from `topSets` (a table is enough), and README
wording.
