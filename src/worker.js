// Stuck or Not? — Cloudflare Worker: Hevy OAuth + JSON API (no framework)

import { analyze } from './rules.js';

const HEVY_AUTHORIZE = 'https://hevy.com/oauth/authorize';
const HEVY_TOKEN = 'https://hevy.com/api/token';
const HEVY_API = 'https://api.hevyapp.com';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

function getCookie(request, name) {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

export async function refreshIfNeeded(env, sid, sess) {
  if (sess.exp > Date.now() + 60_000) return sess.access;
  const res = await fetch(HEVY_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: sess.refresh,
      client_id: env.HEVY_CLIENT_ID,
      client_secret: env.HEVY_CLIENT_SECRET,
    }),
  });
  if (!res.ok) {
    await env.TOKENS.delete(`sess:${sid}`);
    return null;
  }
  const t = await res.json();
  await env.TOKENS.put(`sess:${sid}`, JSON.stringify({
    access: t.access_token,
    refresh: t.refresh_token ?? sess.refresh,
    exp: Date.now() + (t.expires_in ?? 3600) * 1000,
    username: sess.username,
  }));
  return t.access_token;
}

async function getSession(request, env) {
  const sid = getCookie(request, 'son_sess');
  if (!sid) return null;
  const sess = await env.TOKENS.get(`sess:${sid}`, 'json');
  if (!sess) return null;
  const access = await refreshIfNeeded(env, sid, sess);
  return access ? { access } : null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/oauth/start' && request.method === 'GET') {
      const state = crypto.randomUUID();
      const redirect_uri = new URL('/oauth/callback', request.url).href;
      const q = new URLSearchParams({ client_id: env.HEVY_CLIENT_ID, redirect_uri, state });
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${HEVY_AUTHORIZE}?${q}`,
          'Set-Cookie': `son_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`,
        },
      });
    }

    if (url.pathname === '/oauth/callback' && request.method === 'GET') {
      if (url.searchParams.get('error')) {
        return Response.redirect(new URL('/?denied=1', request.url).href, 302);
      }
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (!code || !state || state !== getCookie(request, 'son_state')) {
        return new Response('Bad state', { status: 400 });
      }
      const res = await fetch(HEVY_TOKEN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: env.HEVY_CLIENT_ID,
          client_secret: env.HEVY_CLIENT_SECRET,
        }),
      });
      if (!res.ok) return new Response('Hevy token exchange failed', { status: 502 });
      const t = await res.json();
      const sid = crypto.randomUUID();
      await env.TOKENS.put(`sess:${sid}`, JSON.stringify({
        access: t.access_token,
        refresh: t.refresh_token,
        exp: Date.now() + (t.expires_in ?? 3600) * 1000,
        username: t.username,
      }));
      return new Response(null, {
        status: 302,
        headers: {
          Location: '/',
          'Set-Cookie': `son_sess=${sid}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=5184000`,
        },
      });
    }

    if (url.pathname === '/api/me' && request.method === 'GET') {
      const sid = getCookie(request, 'son_sess');
      const sess = sid ? await env.TOKENS.get(`sess:${sid}`, 'json') : null;
      if (!sess) return json({ error: 'unauthorized' }, 401);
      return json({ username: sess.username });
    }

    if (url.pathname === '/api/lifts' && request.method === 'GET') {
      const s = await getSession(request, env);
      if (!s) return json({ error: 'unauthorized' }, 401);
      // Lifts the user actually trains, newest-used first, from their workout history.
      const fetchPage = async (page) => {
        const res = await fetch(`${HEVY_API}/v1/workouts?page=${page}&pageSize=10`, {
          headers: { Authorization: `Bearer ${s.access}` },
        });
        if (!res.ok) throw new Error(`hevy ${res.status}`);
        return res.json();
      };
      const seen = new Map();
      try {
        const first = await fetchPage(1);
        const total = Math.min(first.page_count ?? 1, 100);
        const rest = await Promise.all(
          Array.from({ length: total - 1 }, (_, i) => fetchPage(i + 2)),
        );
        for (const data of [first, ...rest]) {
          for (const w of data.workouts ?? []) {
            for (const e of w.exercises ?? []) {
              if (!seen.has(e.exercise_template_id)) {
                seen.set(e.exercise_template_id, { id: e.exercise_template_id, title: e.title });
              }
            }
          }
        }
      } catch {
        return json({ error: 'hevy error' }, 502);
      }
      return json([...seen.values()]);
    }

    if (url.pathname === '/api/verdict' && request.method === 'GET') {
      const s = await getSession(request, env);
      if (!s) return json({ error: 'unauthorized' }, 401);
      const id = url.searchParams.get('id') ?? '';
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return json({ error: 'bad id' }, 400);
      const unitParam = url.searchParams.get('unit');
      const unit = unitParam === 'kg' || unitParam === 'lb' ? unitParam : undefined;
      const res = await fetch(`${HEVY_API}/v1/exercise_history/${id}`, {
        headers: { Authorization: `Bearer ${s.access}` },
      });
      if (!res.ok) return json({ error: 'hevy error' }, 502);
      const data = await res.json();
      return json(analyze(data.exercise_history ?? [], Date.now(), unit));
    }

    return new Response('Not found', { status: 404 });
  },
};
