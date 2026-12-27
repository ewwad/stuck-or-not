// Stuck or Not? — Cloudflare Worker: Hevy OAuth + JSON API (no framework)

const HEVY_AUTHORIZE = 'https://hevy.com/oauth/authorize';
const HEVY_TOKEN = 'https://hevy.com/api/token';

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

    return new Response('Not found', { status: 404 });
  },
};
