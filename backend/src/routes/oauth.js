const express = require('express');
const router = express.Router();
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { db } = require('../db');
const random = () => crypto.randomBytes(32).toString('base64url');
const hash = (x) => crypto.createHash('sha256').update(String(x)).digest('hex');
const names = ['google', 'kakao'];
const configs = {
  google: {
    id: process.env.PORTFOLIO_GOOGLE_CLIENT_ID,
    secret: process.env.PORTFOLIO_GOOGLE_CLIENT_SECRET,
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    jwks: 'https://www.googleapis.com/oauth2/v3/certs',
    iss: ['https://accounts.google.com', 'accounts.google.com'],
  },
  kakao: {
    id: process.env.PORTFOLIO_KAKAO_CLIENT_ID,
    secret: process.env.PORTFOLIO_KAKAO_CLIENT_SECRET,
    auth: 'https://kauth.kakao.com/oauth/authorize',
    token: 'https://kauth.kakao.com/oauth/token',
    jwks: 'https://kauth.kakao.com/.well-known/jwks.json',
    iss: ['https://kauth.kakao.com'],
  },
};
let origin = null;
try {
  const s = String(process.env.OAUTH_PUBLIC_ORIGIN || '').replace(/\/$/, '');
  const u = new URL(s);
  if (
    s === u.origin &&
    (u.protocol === 'https:' ||
      (process.env.NODE_ENV !== 'production' &&
        u.protocol === 'http:' &&
        ['localhost', '127.0.0.1'].includes(u.hostname)))
  )
    origin = u.origin;
} catch {}
const config = (p) =>
  names.includes(p) && origin && configs[p].id && configs[p].secret ? configs[p] : null;
const callback = (p) => origin + '/api/auth/oauth/' + p + '/callback';
const validState = (x) => typeof x === 'string' && /^[A-Za-z0-9_-]{43}$/.test(x);
const saveSession = (req) =>
  new Promise((resolve, reject) => req.session.save((e) => (e ? reject(e) : resolve())));
const regenerate = (req) =>
  new Promise((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())));
const sessionStillExists = (req) =>
  new Promise((resolve, reject) =>
    req.sessionStore.get(req.sessionID, (e, s) => (e ? reject(e) : resolve(s)))
  );
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});
router.use(
  rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false })
);
const reauthLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
});
function redirectResult(res, mode, msg) {
  return res.redirect(
    303,
    (mode === 'link' ? '/oauth-settings.html' : '/login.html') + '?oauth=' + encodeURIComponent(msg)
  );
}
async function start(req, p, mode) {
  const c = config(p);
  if (!c) throw new Error('not configured');
  const userId = mode === 'link' ? req.session.userId : null;
  if (mode === 'link' && !userId) throw new Error('not signed in');
  req.session.oauthStarted = true;
  await saveSession(req);
  const state = random(),
    nonce = random(),
    verifier = random();
  db.transaction(() => {
    db.prepare('DELETE FROM oauth_attempts WHERE expires_at <= ? OR session_hash = ?').run(
      Date.now(),
      hash(req.sessionID)
    );
    db.prepare(
      'INSERT INTO oauth_attempts(state_hash,session_hash,provider,mode,user_id,verifier,nonce,expires_at) VALUES(?,?,?,?,?,?,?,?)'
    ).run(
      hash(state),
      hash(req.sessionID),
      p,
      mode,
      userId,
      verifier,
      nonce,
      Date.now() + 10 * 60 * 1000
    );
  })();
  const u = new URL(c.auth);
  u.search = new URLSearchParams({
    response_type: 'code',
    client_id: c.id,
    redirect_uri: callback(p),
    state,
    nonce,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    scope: 'openid',
    ...(p === 'google' ? { prompt: 'select_account' } : {}),
  }).toString();
  return u.toString();
}
const consume = db.transaction((req, p, state) => {
  const r = db
    .prepare('SELECT * FROM oauth_attempts WHERE state_hash=? AND session_hash=? AND provider=?')
    .get(hash(state), hash(req.sessionID), p);
  if (!r) return null;
  db.prepare('DELETE FROM oauth_attempts WHERE state_hash=?').run(r.state_hash);
  if (
    r.expires_at <= Date.now() ||
    (r.mode === 'link' ? r.user_id !== req.session.userId : !!req.session.userId)
  )
    return null;
  return r;
});
const jwksCache = new Map();
async function getKey(c, kid) {
  let entry = jwksCache.get(c.jwks);
  let key = entry?.keys.find((k) => k.kid === kid);
  if (!entry || Date.now() > entry.expires || (!key && Date.now() - entry.fetched > 30000)) {
    const rr = await fetch(c.jwks, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!rr.ok) throw Error('jwks');
    const data = await rr.json();
    if (!Array.isArray(data.keys)) throw Error('jwks format');
    entry = { keys: data.keys, fetched: Date.now(), expires: Date.now() + 300000 };
    jwksCache.set(c.jwks, entry);
    key = entry.keys.find((k) => k.kid === kid);
  }
  if (
    !key ||
    key.kty !== 'RSA' ||
    (key.use && key.use !== 'sig') ||
    (key.alg && key.alg !== 'RS256')
  )
    throw Error('key');
  return crypto.createPublicKey({ key, format: 'jwk' });
}
async function verifyIdToken(c, token, nonce) {
  if (typeof token !== 'string' || token.length > 20000) throw Error('token');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((x) => !/^[A-Za-z0-9_-]+$/.test(x)))
    throw Error('token structure');
  const head = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const body = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (head.alg !== 'RS256' || typeof head.kid !== 'string' || head.kid.length > 200)
    throw Error('token header');
  const key = await getKey(c, head.kid);
  if (
    !crypto.verify(
      'RSA-SHA256',
      Buffer.from(parts[0] + '.' + parts[1]),
      key,
      Buffer.from(parts[2], 'base64url')
    )
  )
    throw Error('signature');
  const now = Date.now() / 1000;
  const aud = Array.isArray(body.aud) ? body.aud : [body.aud];
  if (
    !c.iss.includes(body.iss) ||
    aud.length !== 1 ||
    aud[0] !== c.id ||
    (body.azp && body.azp !== c.id) ||
    body.nonce !== nonce ||
    !Number.isFinite(body.exp) ||
    body.exp <= now ||
    !Number.isFinite(body.iat) ||
    body.iat > now + 60 ||
    body.iat < now - 900 ||
    (body.nbf !== undefined && (!Number.isFinite(body.nbf) || body.nbf > now + 60)) ||
    typeof body.sub !== 'string' ||
    !body.sub ||
    body.sub.length > 255
  )
    throw Error('claims');
  return body.sub;
}
function localPassword(req) {
  if (
    !req.session.userId ||
    req.get('Origin') !== origin ||
    !req.is('application/json') ||
    typeof req.body?.password !== 'string' ||
    req.body.password.length > 256
  )
    return false;
  const user = db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.session.userId);
  return !!user && bcrypt.compareSync(req.body.password, user.password_hash);
}
router.get('/status', (req, res) => {
  const linked = req.session.userId
    ? db
        .prepare('SELECT provider FROM oauth_identities WHERE user_id=?')
        .all(req.session.userId)
        .map((x) => x.provider)
    : [];
  res.json({ providers: names.filter(config), linked, signedIn: !!req.session.userId });
});
router.get('/:provider/start', async (req, res) => {
  if (req.session.userId) return res.redirect('/oauth-settings.html');
  if (!config(req.params.provider)) return redirectResult(res, 'login', 'disabled');
  try {
    return res.redirect(await start(req, req.params.provider, 'login'));
  } catch {
    return redirectResult(res, 'login', 'failed');
  }
});
router.post('/:provider/link', reauthLimit, async (req, res) => {
  const p = req.params.provider;
  if (!config(p)) return res.status(503).json({ error: '아직 설정되지 않은 로그인 방식입니다.' });
  if (!req.session.userId) return res.sendStatus(401);
  if (req.body?.agree !== true || !localPassword(req))
    return res
      .status(403)
      .json({ error: '현재 비밀번호와 소셜로그인 개인정보 안내 동의를 확인해주세요.' });
  try {
    return res.json({ url: await start(req, p, 'link') });
  } catch {
    return res.status(500).json({ error: '연결을 시작하지 못했습니다.' });
  }
});
router.post('/:provider/unlink', reauthLimit, (req, res) => {
  const p = req.params.provider;
  if (!names.includes(p) || !req.session.userId || !localPassword(req)) return res.sendStatus(403);
  db.transaction(() => {
    db.prepare('DELETE FROM oauth_attempts WHERE provider=? AND user_id=?').run(
      p,
      req.session.userId
    );
    db.prepare('DELETE FROM oauth_identities WHERE provider=? AND user_id=?').run(
      p,
      req.session.userId
    );
  })();
  res.json({ ok: true });
});
router.get('/:provider/callback', async (req, res) => {
  const p = req.params.provider,
    c = config(p);
  let a;
  try {
    if (!c || !validState(req.query.state)) throw Error('state');
    a = consume(req, p, req.query.state);
    if (!a) throw Error('state');
    if (
      req.query.error ||
      typeof req.query.code !== 'string' ||
      !req.query.code ||
      req.query.code.length > 4096
    )
      throw Error('code');
    const rr = await fetch(c.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: c.id,
        client_secret: c.secret,
        redirect_uri: callback(p),
        code: req.query.code,
        code_verifier: a.verifier,
      }),
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    if (!rr.ok) throw Error('exchange');
    const token = await rr.json();
    const sub = await verifyIdToken(c, token.id_token, a.nonce);
    const subject = hash([p, c.id, sub].join('\0'));
    if (a.mode === 'link') {
      const session = await sessionStillExists(req);
      if (!session || session.userId !== a.user_id) throw Error('session');
      const success = db.transaction(() => {
        const other = db
          .prepare('SELECT user_id FROM oauth_identities WHERE provider=? AND subject_hash=?')
          .get(p, subject);
        const my = db
          .prepare('SELECT subject_hash FROM oauth_identities WHERE provider=? AND user_id=?')
          .get(p, a.user_id);
        if ((other && other.user_id !== a.user_id) || (my && my.subject_hash !== subject))
          return false;
        if (!my)
          db.prepare(
            'INSERT INTO oauth_identities(provider,subject_hash,user_id) VALUES(?,?,?)'
          ).run(p, subject, a.user_id);
        return true;
      })();
      return redirectResult(res, 'link', success ? 'linked' : 'conflict');
    }
    const row = db
      .prepare(
        'SELECT oi.user_id FROM oauth_identities oi JOIN users u ON u.id=oi.user_id WHERE oi.provider=? AND oi.subject_hash=?'
      )
      .get(p, subject);
    if (!row) return redirectResult(res, 'login', 'unlinked');
    await regenerate(req);
    req.session.userId = row.user_id;
    await saveSession(req);
    return res.redirect(303, '/index.html');
  } catch {
    return redirectResult(res, a?.mode === 'link' ? 'link' : 'login', 'failed');
  }
});
module.exports = router;
