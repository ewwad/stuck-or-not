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
- **Advice anchor** = the best top set among the last 3 analysed sessions (the analysed
  mode's sessions, chronological; weighted: highest e1RM, tie → most recent; rep-only:
  most reps, tie → most recent). `anchorWeight`, `anchorReps` and `anchorDate` in the
  advice all come from that set, never from a session's raw latest set.
- **Hidden sessions**: sessions excluded by the mode filter are counted, not silently
  dropped. "2 bodyweight sessions hidden — this verdict only compares weighted top sets."
  (or "1 weighted session hidden — this verdict only compares bodyweight/rep sets"). The
  count is 0 and the line hidden when nothing was dropped.
- **Units**: Hevy stores kg only. The page has a `kg | lb` toggle; default is inferred
  from the lift — lb if the median of the analysed top-set weights is within 0.3 lb of a
  5-lb multiple, else kg — and the toggle overrides it for the session. In lb mode all
  displayed weights and advice numbers are converted (`1 kg = 2.20462 lb`): evidence
  weights to the nearest 1 lb, e1RM to 1 decimal, the plate step is `5 lb` and the
  minimum is `5 lb`; in kg mode the step and minimum are `2.5 kg`. Rounding happens in
  the display unit. The not-stuck headline converts its two e1RM numbers too.
- **Form-reset weight** = `0.9 × anchorWeight` rounded to the nearest step in the
  display unit (halves rounding up), minimum one step. It is used only if it is
  strictly below `anchorWeight`. If it can't be (e.g. anchor 2.5 kg, 5 kg, 5 lb or
  10 lb, where rounding lands back on the anchor), advice line 1 becomes a rep-change
  reset instead: keep the weight, do `3 × max(1, anchorReps − 2)` slow, strict reps, and
  add a rep each week until `anchorReps` is clean.

## Evidence and advice (agreed with the user)

`analyze(rows, nowMs, unit)` returns exactly this shape (`unit` is `"kg"` or `"lb"`,
default `"kg"`):

```
{
  verdict: "stuck" | "not_stuck" | "too_early",
  mode: "weighted" | "reps_only",
  unit: "kg" | "lb",
  topSets: [{ date, weightKg, reps, e1rm, recent }],  // chronological, last 10 shown
  oldBest:   { value, date },      // e1RM (weighted) or reps (rep-only); null if none
  recentBest:{ value, date },
  anchor:    { date, weightKg, reps, e1rm },  // best of last 3 analysed sessions
  sessionsRecent, sessionsOld,
  hiddenSessions: { count, text }, // sessions excluded by the mode filter; text "" if 0
  headline: "…",                   // one line
  note: "…",                       // partial-plateau note; "" when none
  advice: ["…", "…"]               // empty unless stuck
}
```

Headlines: stuck — "No new best in 3 weeks"; not stuck — "Best e1RM went 74.0 → 76.0 kg
since Dec 5" (or for rep-only, "Top set went 8 → 9 reps"); too early — "Need N more
sessions on this lift" or "Needs a session from 3+ weeks back".

Advice when **stuck**, weighted, in this order (all numbers in the display unit, from
the anchor set):

1. Form reset. `reset = roundToStep(0.9 × anchorWeight)`, step 2.5 kg / 5 lb, minimum
   one step; used only when `reset < anchorWeight` (strictly).
   - when it is: "Form check: drop to [reset] [unit] and work in the 6–10 rep range with clean form. Add [step] back each week you keep the reps clean, until you are past [anchorWeight] [unit]."
   - when it isn't: "Form check: keep [anchorWeight] [unit] and work in the 6–10 rep range with slow, strict reps. Add a rep each week from there."
2. Double progression.
   "If your form is fine at [anchorWeight] [unit]: hold the weight and chase
   [anchorReps + 1] on the top set. When every working set hits [anchorReps + 2], add
   [step]."

e.g. anchor 60 kg × 8 → reset 55 kg (0.9 × 60 = 54 → nearest 2.5). Anchor 135 lb × 8 →
reset 120 lb (0.9 × 135 = 121.5 → nearest 5). Anchor 10 lb × 8 → reset 10 lb is not
below 10 → rep-change reset at 3×6.

Advice when stuck, rep-only: "Form check: take the easier step of the variation (or add assistance) and rebuild in the 6–10 rep range clean. If form is fine: chase [anchorReps + 1] on the top set."

Not stuck and too early: `advice` is empty.

Every stuck verdict also ends with a third advice line: "Also worth trying: put this lift
earlier in your session." (exercise-order lever from The Incredible Bulk's TikTok on
plateaus). No set count and no rep block in this line — all rep guidance says 6–10.

**Partial-plateau note** (weighted only, from the same video): each session's back-off set
is its second-highest-e1RM working set. When the verdict is Not stuck but the best back-off
in the last 21 days did not beat the best back-off before by more than 2% (`≤ 1.02 ×`),
`note` = "Top set is moving, but your back-off sets are flat over 3 weeks. Try dropping a
set or adding a rest day — later sets stalling usually means volume is outrunning
recovery."; otherwise `note` = "".

The page shows `note` under the headline, and under the advice list: "The numbers can't
see your form, sleep or food — check those too."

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
  2 bodyweight sessions hidden — this verdict only compares weighted top sets.
                                                  [kg | lb]

What to do next session
  1. Form check: drop to 55 kg for 3×8 with clean reps. Add 2.5 kg back each week you
     keep the reps clean, until you are past 60 kg.
  2. If your form is fine at 60 kg: hold the weight and chase 9 on the top set. When
     every working set hits 10, add 2.5 kg.
```

## Architecture (approach A, chosen by the user)

Repo at `C:\Users\edwar\Projects\stuck-or-not`:

```
wrangler.jsonc      name stuck-or-not, main src/worker.js, assets ./public, KV binding TOKENS
                    (HEVY_CLIENT_ID + HEVY_CLIENT_SECRET come from env: .env locally,
                    Worker secrets when deployed — never in this file)
src/worker.js       fetch handler: OAuth + JSON API. No framework.
src/rules.js        pure analyze(rows, nowMs, unit); imports nothing
test/rules.test.js  node:test + node:assert fixtures
public/index.html   single page, inline CSS and JS, no build step
README.md           what it is, local checks, deploy + Hevy app setup
.gitignore          .wrangler, node_modules, .env
.env.example        HEVY_CLIENT_ID=, HEVY_CLIENT_SECRET=  (real .env is gitignored)
```

The client secret is server-side only: locally it lives in the gitignored `.env`
(loaded with `npx wrangler dev --env-file .env`), and deployed as the Worker secret
`HEVY_CLIENT_SECRET` (`npx wrangler secret put`). It is never written into
`wrangler.jsonc`, the browser or git.

Worker routes:

- `GET /oauth/start` → new `state` (crypto.randomUUID()), set cookie `son_state`
  (HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age=600), 302 to the Hevy authorize URL.
  `redirect_uri` = `new URL('/oauth/callback', request.url)`.
- `GET /oauth/callback` → 400 unless `state` equals the cookie and `code` is present;
  POST the token exchange with client id and secret; create session id
  `crypto.randomUUID()`, KV put `sess:<id>` = `{ refresh, access, exp }`, set cookie
  `son_sess` (HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age=60 days), 302 to `/`.
  `error=access_denied` → 302 to `/?denied=1` and the page says access was declined.
- `GET /api/lifts` → session → access token → pages of `/v1/workouts?pageSize=10` until
  `page_count` (cap 100 pages), collecting `exercise_template_id` + `title` from each
  workout's exercises, newest-used first, deduplicated → `[{ id, title }]` — only the
  lifts the user actually logs.
- `GET /api/verdict?id=<templateId>&unit=kg|lb` → id must match `/^[A-Za-z0-9_-]{1,64}$/`
  → fetch `/v1/exercise_history/{id}` → `analyze(rows, Date.now(), unit)` → JSON (an
  absent/unknown `unit` falls back to the inferred unit for the lift).
- No session, unknown session, or failed refresh → 401 JSON; the page returns to the
  Connect state.

Access tokens: read KV entry; if `exp` is within 60 s, refresh, save the returned
`refresh_token` and `access_token` + new `exp`, then call the API. A refresh rejected by
Hevy deletes the KV entry and returns 401.

`shortcut: two tabs refreshing at the same moment can invalidate each other's refresh
token; upgrade to a per-user Durable Object lock only if a user hits it.`

Front-end, one page, three states: Connect (says it reads workouts and exercise
templates, read-only; one "Connect Hevy" button) → lift picker (search box over the list)
→ result (verdict badge, headline, evidence table with date / top set / e1RM grouped by
"Before" / "Last 3 weeks" divider rows, old vs recent best, advice block). Loading and error states. Mobile-first width.
Hevy app look (from the Hevy screens on Vibecode's Design Library — Exercise detail
Summary/History, Logging a workout, History): white background, #0B0B0B text,
#8E8E93 secondary, 1px #E5E5EA hairlines, iOS blue #007AFF accent (active pill, links,
numbers, solid-blue primary button with 12px radius), grey #F2F2F7 pill
chips/controls, nav bar with blue "‹ Lifts" back and centred 17px semibold title, big
bold headings, sentence-case bold section headers with hairline tables, two-column stat
rows with blue value, and a full-width hero verdict card at the top of the result — big
36px 800-weight word in the soft tint (orange stuck, green not stuck, grey too early)
with the one-line headline underneath. SF-style system font stack; no web fonts, no
external requests. Dark mode option:
`data-theme="dark"` on `<html>` swaps to iOS dark vars (bg #000, text #FFF, muted #98989F,
sep #38383A, fill #2C2C2E, blue #0A84FF, tinted chips), defaults to the system
`prefers-color-scheme`, and the nav-bar moon/sun button toggles it and stores the choice in
localStorage (`stuck-theme`).

Security: the client secret stays server-side — in the gitignored `.env` for local dev
and as the Worker secret `HEVY_CLIENT_SECRET` when deployed, never in `wrangler.jsonc`,
the browser or git; tokens never reach the browser; cookies HttpOnly/Secure/SameSite=Lax;
`state` checked; `id` validated; no tokens logged; `/api/*` returns only computed
numbers.

## Testing and verification

- **The real Hevy login comes first.** Before any rule or UI work: run the Worker locally
  with `npx wrangler dev --env-file .env`, open `http://localhost:8787/oauth/start` in a
  browser, sign in with the user's own Hevy account, and see the session come back
  (the callback stores a KV session and the page shows the connected username). Only
  then build the rest. The login is re-verified on the deployed URL before submission.
- `node --test test/rules.test.js` with fixtures: flat 3 weeks → stuck + both advice lines
  with the right numbers; e1RM up by weight → not stuck; e1RM up by reps only → not
  stuck; weight up and reps down at the same e1RM → stuck; 2 recent sessions → too early;
  no old sessions → too early; warmup and dropset rows excluded, failure included;
  rep-only lift stuck and progressing; advice anchor = best of the last 3 analysed
  sessions (not the latest session); reset weight rounding (60 → 55, 100 → 90,
  20 → 17.5); reset weight that can't go below the anchor (2.5 kg, 10 lb) → rep-change
  reset; lb mode (135 lb → 120 lb, step 5 lb, evidence converted); unit inference from
  lb-plate weights; mixed-lift hidden count and text; rows with null weight or reps
  ignored.
- After deploy: `npx wrangler deploy --dry-run` reports 1 asset from `./public`;
  `curl -sI …/oauth/start` is a 302 to hevy.com carrying client_id, redirect_uri and
  state; `/api/lifts` and `/api/verdict` without a cookie are 401; connecting with a real
  Hevy account returns a lift list and a verdict on a lift with 3+ sessions over 3+
  weeks.

## One-time setup that needs the user

1. `npx wrangler login` and `npx wrangler kv namespace create TOKENS` → put the id in
   `wrangler.jsonc`.
2. Create the OAuth app at developers.hevy.com/apps with scopes `read-workout` +
   `read-exercise`, and redirect URIs `http://localhost:8787/oauth/callback` (local dev)
   and `https://stuck-or-not.<subdomain>.workers.dev/oauth/callback` (production; add
   both if the portal allows several, otherwise dev first and swap before deploy). Put
   client id and secret in the gitignored `.env` for local dev
   (`HEVY_CLIENT_ID=…`, `HEVY_CLIENT_SECRET=…`).
3. Create the public GitHub repo and push (the submission needs a repo link).
4. `npx wrangler secret put HEVY_CLIENT_ID`, `npx wrangler secret put HEVY_CLIENT_SECRET`
   and `npx wrangler deploy` (not `deploy --env-file`, which would upload the secret as
   a plain var); test the live login, then one friend's account.
5. Three screenshots of the working app for the intake form.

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
