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
