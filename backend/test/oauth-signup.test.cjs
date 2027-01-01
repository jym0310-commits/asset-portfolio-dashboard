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
test('social signup requires explicit consent, uses isolated ID and prevents last-provider lockout', async () => {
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
    let denied=await req('/oauth/google/signup','','POST',{terms_agreed:true});
    assert.equal(denied.status,403);
    let foreign=await req('/oauth/google/signup','','POST',{terms_agreed:true,privacy_agreed:true},'https://evil.invalid');
    assert.equal(foreign.status,403);
    const before=db.prepare('SELECT COUNT(*) n FROM users').get().n;
    let un=await req('/oauth/google/start');
    assert.match((await finish('google',un.location,un.cookie,'unlinked')).location,/oauth=unlinked/);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,before);
    const users={};
    for (const p of ['google','kakao']) {
      const start=await req('/oauth/'+p+'/signup','','POST',{terms_agreed:true,privacy_agreed:true});
      assert.equal(start.status,200);
      const result=await finish(p,start.data.url,start.cookie,'signup-'+p);
      assert.equal(result.location,'/index.html');
      assert.notEqual(result.cookie,start.cookie);
      const me=(await req('/me',result.cookie)).data;
      assert.equal(me.auth_kind,'social');assert.equal(me.email,null);
      assert.match(me.share_address,/@accounts\.portfolionote\.invalid$/);
      assert.notEqual(me.id,a);assert.notEqual(me.id,b);
      users[p]={...me,cookie:result.cookie};
      assert.equal(db.prepare('SELECT COUNT(*) n FROM cash_accounts WHERE user_id=?').get(me.id).n,0);
      assert.ok(db.prepare('SELECT terms_agreed_at FROM users WHERE id=?').get(me.id).terms_agreed_at);
      assert.match((await finish(p,start.data.url,start.cookie,'signup-'+p)).location,/oauth=failed/);
      let auth=await req('/oauth/'+p+'/start');
      let logged=await finish(p,auth.location,auth.cookie,'signup-'+p);
      assert.equal((await req('/me',logged.cookie)).data.id,me.id);
      assert.equal((await req('/login','','POST',{email:me.share_address,password:pw})).status,400);
      const reset=await req('/forgot-password','','POST',{email:me.share_address});
      assert.equal(reset.status,200);
      assert.equal(db.prepare('SELECT reset_token_hash FROM users WHERE id=?').get(me.id).reset_token_hash,null);
    }
    assert.notEqual(users.google.id,users.kakao.id);
    let existing=await req('/oauth/google/signup','','POST',{terms_agreed:true,privacy_agreed:true});
    let again=await finish('google',existing.data.url,existing.cookie,'signup-google');
    assert.equal((await req('/me',again.cookie)).data.id,users.google.id);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,before+2);
    let pendingStatus=(await req('/oauth/status',users.google.cookie)).data;
    assert.equal(pendingStatus.socialOnly,true);assert.equal(pendingStatus.recentSocialAuth,true);
    assert.equal((await req('/oauth/google/unlink',users.google.cookie,'POST',{agree:true})).status,409);
    let conflict=await req('/oauth/kakao/link',users.google.cookie,'POST',{agree:true});
    assert.equal(conflict.status,200);
    assert.match((await finish('kakao',conflict.data.url,users.google.cookie,'signup-kakao')).location,/oauth=conflict/);
    let link=await req('/oauth/kakao/link',users.google.cookie,'POST',{agree:true});
    assert.equal(link.status,200);
    assert.match((await finish('kakao',link.data.url,users.google.cookie,'other-kakao')).location,/oauth=linked/);
    assert.deepEqual((await req('/oauth/status',users.google.cookie)).data.linked.sort(),['google','kakao']);
    assert.equal((await req('/oauth/google/unlink',users.google.cookie,'POST',{agree:true})).status,200);
    assert.equal((await req('/oauth/kakao/unlink',users.google.cookie,'POST',{agree:true})).status,409);
    assert.equal(db.prepare('SELECT SUM(balance) n FROM cash_accounts WHERE user_id=?').get(a).n,1234);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,before+2);
  } finally {
    global.fetch=nativeFetch;await new Promise(resolve=>srv.close(resolve));db.close();
  }
});
