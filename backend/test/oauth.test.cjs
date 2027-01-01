const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
process.env.SQLITE_PATH = ':memory:';
process.env.NODE_ENV = 'development';
for (const p of ['GOOGLE', 'KAKAO']) {
  process.env['PORTFOLIO_' + p + '_CLIENT_ID'] = 'synthetic-' + p;
  process.env['PORTFOLIO_' + p + '_CLIENT_SECRET'] = 'synthetic-secret';
}
const { db, initSchema } = require('../src/db');
initSchema();
const pw = 'test-account-password';
const a = db
  .prepare('INSERT INTO users(email,password_hash) VALUES (?,?)')
  .run('oauth-test-a@example.invalid', bcrypt.hashSync(pw, 4)).lastInsertRowid;
const b = db
  .prepare('INSERT INTO users(email,password_hash) VALUES (?,?)')
  .run('oauth-test-b@example.invalid', bcrypt.hashSync(pw, 4)).lastInsertRowid;
db.prepare('INSERT INTO cash_accounts(user_id,account_name,balance,currency) VALUES (?,?,?,?)').run(
  a,
  'synthetic',
  1234,
  'KRW'
);
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: 'synthetic-key',
  alg: 'RS256',
  use: 'sig',
};
const pending = new Map();
const nativeFetch = global.fetch;
function jwt(p, nonce, sub, wrong = false) {
  const b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const now = Math.floor(Date.now() / 1000),
    head = b64({ alg: 'RS256', kid: jwk.kid }),
    body = b64({
      iss: p === 'google' ? 'https://accounts.google.com' : 'https://kauth.kakao.com',
      aud: 'synthetic-' + p.toUpperCase(),
      nonce: wrong ? 'incorrect' : nonce,
      sub,
      iat: now,
      exp: now + 300,
    });
  const sig = crypto
    .sign('RSA-SHA256', Buffer.from(head + '.' + body), privateKey)
    .toString('base64url');
  return head + '.' + body + '.' + sig;
}
global.fetch = async (url, opts) => {
  const u = String(url);
  if (
    u === 'https://www.googleapis.com/oauth2/v3/certs' ||
    u === 'https://kauth.kakao.com/.well-known/jwks.json'
  )
    return new Response(JSON.stringify({ keys: [jwk] }));
  if (u === 'https://oauth2.googleapis.com/token' || u === 'https://kauth.kakao.com/oauth/token') {
    const p = u.includes('kakao') ? 'kakao' : 'google',
      code = opts.body.get('code'),
      m = pending.get(code);
    assert.ok(m);
    assert.ok(opts.body.get('code_verifier'));
    return new Response(JSON.stringify({ id_token: jwt(p, m.nonce, m.sub, m.wrong) }));
  }
  return nativeFetch(url, opts);
};
test('both providers link only reauthenticated existing users; replay and conflict denied', async () => {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: 'synthetic-session-secret', resave: false, saveUninitialized: false }));
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const origin = 'http://127.0.0.1:' + srv.address().port;
  process.env.OAUTH_PUBLIC_ORIGIN = origin;
  app.use('/api/auth', require('../src/routes/auth'));
  const base = origin + '/api/auth';
  async function req(route, cookie = '', method = 'GET', body, originOverride = origin) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers.Origin = originOverride;
    }
    const r = await nativeFetch(base + route, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
    const text = await r.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return {
      status: r.status,
      data,
      cookie: r.headers.get('set-cookie')?.split(';')[0] || cookie,
      location: r.headers.get('location'),
    };
  }
  async function login(email) {
    let r = await req('/login', '', 'POST', { email, password: pw });
    assert.equal(r.status, 200);
    return r.cookie;
  }
  let seq = 0;
  async function finish(p, state, cookie, sub, wrong = false) {
    const u = new URL(state);
    const code = 'mock-code-' + ++seq;
    pending.set(code, { nonce: u.searchParams.get('nonce'), sub, wrong });
    return req(
      '/oauth/' +
        p +
        '/callback?state=' +
        encodeURIComponent(u.searchParams.get('state')) +
        '&code=' +
        code,
      cookie
    );
  }
  try {
    assert.deepEqual((await req('/oauth/status')).data.providers, ['google', 'kakao']);
    let ca = await login('oauth-test-a@example.invalid'),
      cb = await login('oauth-test-b@example.invalid');
    for (const p of ['google', 'kakao']) {
      let denied = await req('/oauth/' + p + '/link', ca, 'POST', {
        password: 'wrong',
        agree: true,
      });
      assert.equal(denied.status, 403);
      let foreign = await req(
        '/oauth/' + p + '/link',
        ca,
        'POST',
        { password: pw, agree: true },
        'https://evil.invalid'
      );
      assert.equal(foreign.status, 403);
      let start = await req('/oauth/' + p + '/link', ca, 'POST', { password: pw, agree: true });
      assert.equal(start.status, 200);
      let result = await finish(p, start.data.url, ca, 'synthetic-sub-' + p);
      assert.equal(result.location, '/oauth-settings.html?oauth=linked');
      let replay = await finish(p, start.data.url, ca, 'synthetic-sub-' + p);
      assert.match(replay.location, /oauth=failed/);
      let conflict = await req('/oauth/' + p + '/link', cb, 'POST', { password: pw, agree: true });
      let denied2 = await finish(p, conflict.data.url, cb, 'synthetic-sub-' + p);
      assert.match(denied2.location, /oauth=conflict/);
      let auth = await req('/oauth/' + p + '/start');
      let wrong = await finish(p, auth.location, auth.cookie, 'synthetic-sub-' + p, true);
      assert.match(wrong.location, /oauth=failed/);
      auth = await req('/oauth/' + p + '/start');
      let unknown = await finish(p, auth.location, auth.cookie, 'unknown-' + p);
      assert.match(unknown.location, /oauth=unlinked/);
      auth = await req('/oauth/' + p + '/start');
      let success = await finish(p, auth.location, auth.cookie, 'synthetic-sub-' + p);
      assert.equal(success.location, '/index.html');
      assert.notEqual(success.cookie, auth.cookie);
      assert.equal((await req('/me', success.cookie)).data.id, a);
      assert.equal((await req('/me', auth.cookie)).status, 401);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
    assert.equal(
      db.prepare('SELECT SUM(balance) AS n FROM cash_accounts WHERE user_id=?').get(a).n,
      1234
    );
    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM oauth_identities WHERE user_id=?').get(b).n,
      0
    );
    let status = await req('/oauth/status', ca);
    assert.deepEqual(status.data.linked.sort(), ['google', 'kakao']);
    assert.equal((await req('/oauth/google/unlink', ca, 'POST', { password: pw })).status, 200);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM oauth_identities WHERE provider='google'").get().n,
      0
    );
  } finally {
    global.fetch = nativeFetch;
    await new Promise((resolve) => srv.close(resolve));
    db.close();
  }
});
