// Stuck or Not? — plateau rule. Pure functions; no imports.

const DAY = 86_400_000;
export const WINDOW_DAYS = 21;
export const MIN_RECENT_SESSIONS = 3;
export const PROGRESS_RATIO = 1.02;

const round1 = (x) => Math.round(x * 10) / 10;
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const monD = (iso) => new Date(`${iso}T00:00:00Z`)
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function topSetOf(sets) {
  const weighted = sets.filter((s) => s.weight_kg > 0);
  if (weighted.length) {
    let best = null;
    for (const s of weighted) {
      const e1rm = s.weight_kg * (1 + s.reps / 30);
      if (!best || e1rm > best.e1rm) best = { weightKg: s.weight_kg, reps: s.reps, e1rm };
    }
    return best;
  }
  let best = null;
  for (const s of sets) {
    if (!best || s.reps > best.reps) best = { weightKg: null, reps: s.reps, e1rm: null };
  }
  return best;
}

export function analyze(rows, nowMs) {
  const byWorkout = new Map();
  for (const r of rows ?? []) {
    if (r.reps == null || r.reps <= 0) continue;
    if (r.set_type === 'warmup' || r.set_type === 'dropset') continue;
    const start = Date.parse(r.workout_start_time);
    if (Number.isNaN(start)) continue;
    let s = byWorkout.get(r.workout_id);
    if (!s) { s = { start, sets: [] }; byWorkout.set(r.workout_id, s); }
    s.sets.push(r);
  }
  const sessions = [...byWorkout.values()]
    .map((s) => ({ start: s.start, top: topSetOf(s.sets) }))
    .filter((s) => s.top)
    .sort((a, b) => a.start - b.start);

  const cutoff = nowMs - WINDOW_DAYS * DAY;
  const mode = sessions.some((s) => s.start >= cutoff && s.top.weightKg !== null) ? 'weighted' : 'reps_only';
  const wanted = mode === 'weighted';
  const analysed = sessions.filter((s) => (s.top.weightKg !== null) === wanted);
  const hiddenCount = sessions.length - analysed.length;

  let hiddenText = '';
  if (hiddenCount > 0) {
    const n = hiddenCount;
    hiddenText = wanted
      ? `${n} bodyweight session${n === 1 ? '' : 's'} hidden — this verdict only compares weighted top sets.`
      : `${n} weighted session${n === 1 ? '' : 's'} hidden — this verdict only compares bodyweight/rep sets.`;
  }

  const recent = analysed.filter((s) => s.start >= cutoff);
  const old = analysed.filter((s) => s.start < cutoff);
  const score = (s) => (wanted ? s.top.e1rm : s.top.reps);
  const bestOf = (list) => {
    let b = null;
    for (const s of list) if (!b || score(s) > b.raw) b = { raw: score(s), start: s.start };
    return b;
  };
  const oldRaw = bestOf(old);
  const recentRaw = bestOf(recent);
  const oldBest = oldRaw && { value: round1(oldRaw.raw), date: isoDate(oldRaw.start) };
  const recentBest = recentRaw && { value: round1(recentRaw.raw), date: isoDate(recentRaw.start) };

  const topSets = analysed.slice(-10).map((s) => ({
    date: isoDate(s.start),
    weightKg: s.top.weightKg,
    reps: s.top.reps,
    e1rm: s.top.e1rm === null ? null : round1(s.top.e1rm),
    recent: s.start >= cutoff,
  }));

  let verdict;
  let headline;
  if (recent.length < MIN_RECENT_SESSIONS) {
    verdict = 'too_early';
    const need = MIN_RECENT_SESSIONS - recent.length;
    headline = `Need ${need} more session${need === 1 ? '' : 's'} on this lift`;
  } else if (!oldRaw) {
    verdict = 'too_early';
    headline = 'Needs a session from 3+ weeks back';
  } else {
    const beaten = wanted
      ? recentRaw.raw > oldRaw.raw * PROGRESS_RATIO
      : recentRaw.raw > oldRaw.raw;
    if (beaten) {
      verdict = 'not_stuck';
      headline = wanted
        ? `Best e1RM went ${oldBest.value.toFixed(1)} → ${recentBest.value.toFixed(1)} kg since ${monD(oldBest.date)}`
        : `Top set went ${oldBest.value} → ${recentBest.value} reps`;
    } else {
      verdict = 'stuck';
      headline = 'No new best in 3 weeks';
    }
  }

  return {
    verdict,
    mode,
    topSets,
    oldBest,
    recentBest,
    sessionsRecent: recent.length,
    sessionsOld: old.length,
    hiddenSessions: { count: hiddenCount, text: hiddenText },
    headline,
  };
}
