# Stuck or Not?

Hevy Labs entry (Insight category): pick a lift, see whether you have plateaued, the evidence, and what to do next session.

Hevy Trainer shows a plateau indicator only for Trainer-program workouts; lifts in your own routines get nothing. Stuck or Not? applies a documented rule to any lift in your Hevy history.

## How the verdict works

- Working sets only (no warmups, no dropsets), grouped by workout. Each session's top set is the set with the highest Epley e1RM (`weight × (1 + reps/30)`); bodyweight lifts compare top-set reps.
- **Stuck** — your best top-set e1RM in the last 3 weeks did not beat your best from before those 3 weeks by more than 2%, with at least 3 sessions in the window.
- **Not stuck** — it beat it. **Too early** — fewer than 3 recent sessions, or no history 3+ weeks back.
- Advice is anchored on the best top set of the last 3 sessions: a form reset (about −10%, rounded to 2.5 kg or 5 lb) and double progression. kg or lb.

Full design: `docs/superpowers/specs/2026-12-27-stuck-or-not-design.md`.

## Local dev

```
cp .env.example .env        # fill HEVY_CLIENT_ID, HEVY_CLIENT_SECRET
npx wrangler dev --env-file .env
```

Needs a Hevy OAuth app (https://developers.hevy.com/apps) with scopes `read-workout` + `read-exercise` and redirect URI `http://localhost:8787/oauth/callback`. `.env` is gitignored; never commit it.

## Tests

```
node --test
```

## Deploy (Cloudflare Workers)

```
npx wrangler kv namespace create TOKENS   # put the id in wrangler.jsonc
npx wrangler secret put HEVY_CLIENT_ID
npx wrangler secret put HEVY_CLIENT_SECRET
npx wrangler deploy
```

Add the production redirect URI `https://<worker>.<subdomain>.workers.dev/oauth/callback` to the Hevy app. Use `wrangler secret put`, not `wrangler deploy --env-file` (that uploads values as plain vars).

## Hevy Labs submission checklist

- Live link (workers.dev URL) that judges can connect their own Hevy account to
- Public repo link
- Three screenshots in `docs/screenshots/`
- Intake form: https://developers.hevy.com/labs
