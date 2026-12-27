import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshIfNeeded } from '../src/worker.js';

const fakeKV = () => {
  const m = new Map();
  return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
};

test('valid access token is returned without a network call', async () => {
  const env = { TOKENS: fakeKV() }, calls = [];
  globalThis.fetch = async (...a) => { calls.push(a); return new Response('{}'); };
  assert.equal(await refreshIfNeeded(env, 's1', { access: 'a1', refresh: 'r1', exp: Date.now() + 3_600_000 }), 'a1');
  assert.equal(calls.length, 0);
});

test('expiring token refreshes once, stores the rotated refresh token', async () => {
  const env = { TOKENS: fakeKV(), HEVY_CLIENT_ID: 'cid', HEVY_CLIENT_SECRET: 'cs' };
  let req;
  globalThis.fetch = async (url, init) => {
    req = { url, init };
    return new Response(JSON.stringify({ access_token: 'a2', refresh_token: 'r2', expires_in: 3600 }), { status: 200 });
  };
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
