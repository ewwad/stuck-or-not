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

test('advice anchor is best of last 3 analysed sessions, not the latest', () => {
  const r = analyze([row(30, 60, 8), row(21, 62.5, 6), row(14, 60, 8), row(7, 60, 7), row(0, 60, 6)], NOW);
  assert.equal(r.verdict, 'stuck');
  assert.equal(r.anchor.date, '2026-12-13'); assert.equal(r.anchor.reps, 8);
  assert.deepEqual(r.advice, [
    'Form check: drop to 55 kg and work in the 8–10 rep range with clean form. Add 2.5 kg back each week you keep the reps clean, until you are past 60 kg.',
    'If your form is fine at 60 kg: hold the weight and chase 9 on the top set. When every working set hits 10, add 2.5 kg.',
    'Also worth trying: put this lift earlier in your session, or spend 3–4 weeks at 10–12 reps with lighter weight, then come back.',
  ]);
});

test('reset rounds to 2.5 kg: 100 -> 90, 20 -> 17.5', () => {
  for (const [w, reset] of [[100, 90], [20, 17.5]]) {
    const r = analyze([row(30, w, 8), row(14, w, 8), row(7, w, 8), row(0, w, 8)], NOW, 'kg');
    assert.match(r.advice[0], new RegExp(`^Form check: drop to ${reset} kg and work in the 8–10 rep range `));
  }
});

test('no lower weight possible -> rep-change reset (2.5 kg)', () => {
  const r = analyze([row(30, 2.5, 8), row(14, 2.5, 8), row(7, 2.5, 8), row(0, 2.5, 8)], NOW);
  assert.equal(r.unit, 'kg');
  assert.equal(r.advice[0], 'Form check: keep 2.5 kg and work in the 6–8 rep range with slow, strict reps. Add a rep each week until 8 clean, then chase 9.');
});

test('rep-change reset never suggests fewer than 1 rep (top sets of 1, 2, 3 reps)', () => {
  const expected = {
    1: 'Form check: keep 2.5 kg and do 1 slow, strict rep per set. Add a rep each week until 1 clean, then chase 2.',
    2: 'Form check: keep 2.5 kg and work in the 1–2 rep range with slow, strict reps. Add a rep each week until 2 clean, then chase 3.',
    3: 'Form check: keep 2.5 kg and work in the 1–3 rep range with slow, strict reps. Add a rep each week until 3 clean, then chase 4.',
  };
  for (const reps of [1, 2, 3]) {
    const r = analyze([row(30, 2.5, reps), row(14, 2.5, reps), row(7, 2.5, reps), row(0, 2.5, reps)], NOW);
    assert.equal(r.verdict, 'stuck');
    assert.equal(r.advice[0], expected[reps]);
  }
});

test('pounds inferred from 135 lb weights stored as kg; 5 lb step', () => {
  const w = 135 / 2.20462;
  const r = analyze([row(30, w, 8), row(14, w, 8), row(7, w, 8), row(0, w, 8)], NOW);
  assert.equal(r.unit, 'lb');
  assert.deepEqual(r.advice, [
    'Form check: drop to 120 lb and work in the 8–10 rep range with clean form. Add 5 lb back each week you keep the reps clean, until you are past 135 lb.',
    'If your form is fine at 135 lb: hold the weight and chase 9 on the top set. When every working set hits 10, add 5 lb.',
    'Also worth trying: put this lift earlier in your session, or spend 3–4 weeks at 10–12 reps with lighter weight, then come back.',
  ]);
});

test('pounds: 10 lb anchor cannot drop a step -> rep-change reset', () => {
  const w = 10 / 2.20462;
  const r = analyze([row(30, w, 8), row(14, w, 8), row(7, w, 8), row(0, w, 8)], NOW);
  assert.equal(r.unit, 'lb');
  assert.equal(r.advice[0], 'Form check: keep 10 lb and work in the 6–8 rep range with slow, strict reps. Add a rep each week until 8 clean, then chase 9.');
});

test('explicit unit overrides inference', () => {
  const r = analyze([row(30, 60, 8), row(14, 60, 8), row(7, 60, 8), row(0, 60, 8)], NOW, 'lb');
  assert.equal(r.unit, 'lb');
  assert.equal(r.advice[0], 'Form check: drop to 120 lb and work in the 8–10 rep range with clean form. Add 5 lb back each week you keep the reps clean, until you are past 132 lb.');
});

test('rep-only advice', () => {
  const r = analyze([row(30, null, 8), row(14, null, 8), row(7, null, 8), row(0, null, 8)], NOW);
  assert.deepEqual(r.advice, [
    'Form check: take the easier step of the variation (or add assistance) and rebuild in the 8–10 rep range clean. If form is fine: chase 9 on the top set.',
    'Also worth trying: put this lift earlier in your session, or spend 3–4 weeks at 10–12 reps with lighter weight, then come back.',
  ]);
});

test('stuck at 10+ reps suggests the heavier 5–8 rep block', () => {
  const r = analyze([row(30, 60, 10), row(14, 60, 10), row(7, 60, 10), row(0, 60, 10)], NOW);
  assert.equal(r.verdict, 'stuck');
  assert.equal(r.advice.at(-1), 'Also worth trying: put this lift earlier in your session, or spend 3–4 weeks at 5–8 reps with more weight, then come back.');
});

test('partial plateau: top set rising but back-off sets flat -> note', () => {
  const rows = [
    row(30, 60, 8, 'normal', 'a'), row(30, 60, 6, 'normal', 'a'), row(30, 60, 4, 'normal', 'a'),
    row(14, 60, 8, 'normal', 'b'), row(14, 60, 6, 'normal', 'b'),
    row(7, 60, 9, 'normal', 'c'), row(7, 60, 6, 'normal', 'c'),
    row(0, 60, 9, 'normal', 'd'), row(0, 60, 6, 'normal', 'd'),
  ];
  const r = analyze(rows, NOW);
  assert.equal(r.verdict, 'not_stuck');
  assert.equal(r.note, 'Top set is moving, but your back-off sets are flat over 3 weeks. Try dropping a set or adding a rest day — later sets stalling usually means volume is outrunning recovery.');
});

test('note is empty when back-off sets are also progressing or verdict is stuck', () => {
  const both = [
    row(30, 60, 8, 'normal', 'a'), row(30, 60, 6, 'normal', 'a'),
    row(14, 60, 9, 'normal', 'b'), row(14, 60, 8, 'normal', 'b'),
    row(7, 60, 9, 'normal', 'c'), row(7, 60, 8, 'normal', 'c'),
    row(0, 60, 9, 'normal', 'd'), row(0, 60, 8, 'normal', 'd'),
  ];
  assert.equal(analyze(both, NOW).verdict, 'not_stuck');
  assert.equal(analyze(both, NOW).note, '');
  const stuck = analyze([row(30, 60, 8), row(14, 60, 8), row(7, 60, 8), row(0, 60, 8)], NOW);
  assert.equal(stuck.verdict, 'stuck');
  assert.equal(stuck.note, '');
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
