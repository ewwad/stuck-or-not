// Stuck or Not? — plateau rule. Pure functions; no imports.

const DAY = 86_400_000;
export const WINDOW_DAYS = 21;
export const MIN_RECENT_SESSIONS = 3;
export const PROGRESS_RATIO = 1.02;

const round1 = (x) => Math.round(x * 10) / 10;
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const monD = (iso) => new Date(`${iso}T00:00:00Z`)
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

const LB_PER_KG = 2.20462;

function resolveUnit(unit, mode, analysed) {
  if (unit === 'kg' || unit === 'lb') return unit;
  if (mode !== 'weighted' || analysed.length === 0) return 'kg';
  const ws = analysed.map((s) => s.top.weightKg).sort((a, b) => a - b);
  const mid = ws.length >> 1;
  const med = ws.length % 2 ? ws[mid] : (ws[mid - 1] + ws[mid]) / 2;
  const lb = med * LB_PER_KG;
  return Math.abs(lb - 5 * Math.round(lb / 5)) <= 0.3 ? 'lb' : 'kg';
}

function summarize(sets) {
  const weighted = sets.filter((s) => s.weight_kg > 0);
  if (weighted.length) {
    const scored = weighted
      .map((s) => ({ weightKg: s.weight_kg, reps: s.reps, e1rm: s.weight_kg * (1 + s.reps / 30) }))
      .sort((a, b) => b.e1rm - a.e1rm);
    return { top: scored[0], backOff: scored[1] ?? null };
  }
  let top = null;
  for (const s of sets) {
    if (!top || s.reps > top.reps) top = { weightKg: null, reps: s.reps, e1rm: null };
  }
  return { top, backOff: null };
}

export function analyze(rows, nowMs, unit) {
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
    .map((s) => {
      const sum = summarize(s.sets);
      return { start: s.start, top: sum.top, backOff: sum.backOff };
    })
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

  const u = resolveUnit(unit, mode, analysed);

  let anchor = null;
  let anchorRaw = null;
  for (const s of analysed.slice(-3)) {
    const v = wanted ? s.top.e1rm : s.top.reps;
    if (anchorRaw === null || v >= anchorRaw) { anchorRaw = v; anchor = s; }
  }
  const anchorOut = anchor && {
    date: isoDate(anchor.start),
    weightKg: anchor.top.weightKg,
    reps: anchor.top.reps,
    e1rm: anchor.top.e1rm === null ? null : round1(anchor.top.e1rm),
  };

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
      const f = u === 'lb' ? LB_PER_KG : 1;
      headline = wanted
        ? `Best e1RM went ${(oldBest.value * f).toFixed(1)} → ${(recentBest.value * f).toFixed(1)} ${u} since ${monD(oldBest.date)}`
        : `Top set went ${oldBest.value} → ${recentBest.value} reps`;
    } else {
      verdict = 'stuck';
      headline = 'No new best in 3 weeks';
    }
  }

  let note = '';
  if (wanted && verdict === 'not_stuck') {
    const bestBack = (list) => {
      let b = null;
      for (const s of list) if (s.backOff && (b === null || s.backOff.e1rm > b)) b = s.backOff.e1rm;
      return b;
    };
    const oldBack = bestBack(old);
    const recentBack = bestBack(recent);
    if (oldBack !== null && recentBack !== null && recentBack <= oldBack * PROGRESS_RATIO) {
      note = 'Top set is moving, but your back-off sets are flat over 3 weeks. Try dropping a set or adding a rest day — later sets stalling usually means volume is outrunning recovery.';
    }
  }

  const advice = [];
  if (verdict === 'stuck' && anchor) {
    const reps = anchor.top.reps;
    if (wanted) {
      const aW = u === 'lb'
        ? Math.round(anchor.top.weightKg * LB_PER_KG)
        : Number(anchor.top.weightKg.toFixed(2));
      const step = u === 'lb' ? 5 : 2.5;
      const reset = Math.max(step, Math.round((0.9 * aW) / step) * step);
      const floor = Math.max(1, reps - 2);
      const repChange = floor < reps
        ? `Form check: keep ${aW} ${u} and work in the ${floor}–${reps} rep range with slow, strict reps. Add a rep each week until ${reps} clean, then chase ${reps + 1}.`
        : `Form check: keep ${aW} ${u} and do ${reps} slow, strict rep${reps === 1 ? '' : 's'} per set. Add a rep each week until ${reps} clean, then chase ${reps + 1}.`;
      advice.push(reset < aW
        ? `Form check: drop to ${reset} ${u} and work in the ${reps}–${reps + 2} rep range with clean form. Add ${step} ${u} back each week you keep the reps clean, until you are past ${aW} ${u}.`
        : repChange);
      advice.push(`If your form is fine at ${aW} ${u}: hold the weight and chase ${reps + 1} on the top set. When every working set hits ${reps + 2}, add ${step} ${u}.`);
    } else {
      advice.push(`Form check: take the easier step of the variation (or add assistance) and rebuild in the ${reps}–${reps + 2} rep range clean. If form is fine: chase ${reps + 1} on the top set.`);
    }
    advice.push(reps <= 9
      ? 'Also worth trying: put this lift earlier in your session, or spend 3–4 weeks at 10–12 reps with lighter weight, then come back.'
      : 'Also worth trying: put this lift earlier in your session, or spend 3–4 weeks at 5–8 reps with more weight, then come back.');
  }

  return {
    verdict,
    mode,
    unit: u,
    topSets,
    oldBest,
    recentBest,
    anchor: anchorOut,
    sessionsRecent: recent.length,
    sessionsOld: old.length,
    hiddenSessions: { count: hiddenCount, text: hiddenText },
    headline,
    note,
    advice,
  };
}
