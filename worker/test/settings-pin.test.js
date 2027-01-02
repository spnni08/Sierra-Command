import { describe, it, expect } from 'vitest';
import worker from '../src/index.js';
import { hashPassword } from '../src/auth.js';

const PIN = '123456';
const ROWS = [{ id: 'c1', provider: 'oanda', env: 'demo', created_at: '2026-01-01 00:00:00' }];

async function makeEnv(extra = {}) {
  const env = {
    APP_USERNAME: 'tester',
    APP_PASSWORD_HASH: await hashPassword('pw'),
    SETTINGS_PIN: PIN,
    ALLOWED_ORIGIN: 'https://sierra-command.web.app',
    queries: [],
    ...extra,
  };
  env.DB = {
    prepare(sql) {
      env.queries.push(sql);
      return { bind() { return this; }, all: async () => ({ results: ROWS }) };
    },
  };
  return env;
}

const call = (env, path, { method = 'GET', headers = {}, body } = {}) =>
  worker.fetch(new Request(`https://worker.test${path}`, { method, headers, body: body && JSON.stringify(body) }), env);

async function login(env) {
  const res = await call(env, '/api/auth/login', { method: 'POST', body: { username: 'tester', password: 'pw' } });
  return { Authorization: `Bearer ${(await res.json()).data.token}` };
}

const unlock = (env, auth, pin) =>
  call(env, '/api/settings/unlock', { method: 'POST', headers: auth, body: { pin } });

// Same token format as auth.js's signSession, keyed on an arbitrary secret.
async function forge(secret) {
  const enc = new TextEncoder();
  const payload = JSON.stringify({ exp: Date.now() + 60_000 });
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return `${btoa(payload)}.${btoa(String.fromCharCode(...new Uint8Array(sig)))}`;
}

describe('PIN protection of /api/credentials', () => {
  it('login alone gets 403 and never reaches the database', async () => {
    const env = await makeEnv();
    const res = await call(env, '/api/credentials', { headers: await login(env) });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'settings_locked' });
    expect(env.queries).toEqual([]);
  });

  it('login plus PIN unlock returns the connection status', async () => {
    const env = await makeEnv();
    const auth = await login(env);
    const { data } = await (await unlock(env, auth, PIN)).json();
    const res = await call(env, '/api/credentials', { headers: { ...auth, 'X-Settings-Session': data.token } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: ROWS });
    expect(env.queries.join()).not.toMatch(/encrypted_|\*/);
  });

  it('a wrong PIN yields no token', async () => {
    const env = await makeEnv();
    expect((await unlock(env, await login(env), '000000')).status).toBe(401);
  });

  it('the login token does not double as a PIN session', async () => {
    const env = await makeEnv();
    const auth = await login(env);
    const res = await call(env, '/api/credentials', {
      headers: { ...auth, 'X-Settings-Session': auth.Authorization.slice('Bearer '.length) },
    });
    expect(res.status).toBe(403);
  });

  it('a PIN session does not replace the login', async () => {
    const env = await makeEnv();
    const { data } = await (await unlock(env, await login(env), PIN)).json();
    for (const path of ['/api/credentials', '/api/strategies']) {
      const res = await call(env, path, {
        headers: { Authorization: `Bearer ${data.token}`, 'X-Settings-Session': data.token },
      });
      expect(res.status).toBe(401);
    }
  });

  it('a token signed with just the PIN is worthless', async () => {
    const env = await makeEnv();
    const token = await forge(PIN);
    expect((await call(env, '/api/strategies', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
    const res = await call(env, '/api/credentials', { headers: { ...(await login(env)), 'X-Settings-Session': token } });
    expect(res.status).toBe(403);
  });

  it('stays locked when SETTINGS_PIN is unset', async () => {
    const env = await makeEnv({ SETTINGS_PIN: undefined });
    const auth = await login(env);
    expect((await unlock(env, auth, '')).status).toBe(401);
    expect((await call(env, '/api/credentials', { headers: auth })).status).toBe(403);
  });

  it('CORS preflight allows the PIN session header', async () => {
    const res = await call(await makeEnv(), '/api/credentials', { method: 'OPTIONS' });
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('X-Settings-Session');
  });
});
