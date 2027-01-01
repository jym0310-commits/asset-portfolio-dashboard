const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.SQLITE_PATH = ':memory:';
function stub(file, exports) {
  const p = require.resolve('../src/services/' + file);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}
const quotes = [];
stub('kisApi', {
  getDomesticPrice: async (s) => {
    quotes.push(s);
    return 200;
  },
  getOverseasPrice: async (s) => {
    quotes.push(s);
    return 130;
  },
});
stub('upbitApi', {
  getTickerQuotes: async symbols => Object.fromEntries(symbols.map(s=>[s,{price:10,observed_at:new Date().toISOString()}])),
  getTickerPrices: async (symbols) => Object.fromEntries(symbols.map((s) => [s, 10])),
});
stub('exchangeRateService', {
  getCachedUsdKrwRate: () => 1400,
  getLastUpdatedAt: () => new Date(),
  getFxStatus:()=>({rate:1400,status:'recent',source:'test',updated_at:new Date().toISOString(),fetched_at:new Date().toISOString(),attempt_status:'ok'}),
  refreshExchangeRate: async () => ({rate:1400,status:'recent',source:'test',attempt_status:'ok'}),
});
const { db, initSchema } = require('../src/db');
initSchema();
const express = require('express');
const { beforeLedger, recalcHolding } = require('../src/services/holdingRecalcService');
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.session = { userId: Number(req.get('X-Test-User')), activePortfolioOwnerId: 2 };
  next();
});
for (const [route, file] of [
  ['cash', 'cash'],
  ['holdings', 'holdings'],
  ['transactions', 'transactions'],
  ['shares', 'shares'],
  ['summary', 'summary'],
  ['export', 'export'],
])
  app.use('/api/' + route, require('../src/routes/' + file));
const user = (e) =>
  db.prepare('INSERT INTO users(email,password_hash) VALUES (?,?)').run(e, 'test').lastInsertRowid;
const A = user('synthetic-a@example.invalid'),
  B = user('synthetic-b@example.invalid');
const cash = (u, c, b) =>
  db
    .prepare('INSERT INTO cash_accounts(user_id,account_name,currency,balance) VALUES (?,?,?,?)')
    .run(u, 'test', c, b);
cash(A, 'KRW', 1000);
cash(A, 'USD', 100);
cash(B, 'KRW', 2000);
const buy = (symbol, qty, avg, broker = 'test') => ({
  symbol,
  name: 'fixture',
  asset_type: 'domestic_stock',
  quantity: qty,
  avg_price: avg,
  currency: 'KRW',
  institution: broker,
  purchase_date: '2026-01-01',
});
test('isolated access, atomic ledger and preserved historical FX', async () => {
  const srv = await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
  const base = 'http://127.0.0.1:' + srv.address().port + '/api';
  async function req(route, u, owner, method = 'GET', body) {
    const headers = { 'X-Test-User': String(u) };
    if (body?.test_key) headers['Idempotency-Key'] = body.test_key;
    if (owner != null) headers['X-Portfolio-Owner'] = String(owner);
    if (body) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + route, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, data };
  }
  try {
    assert.equal((await req('/cash', A, null)).status, 400);
    assert.equal((await req('/cash', A, B)).status, 403);
    assert.equal((await req('/summary', A, A)).data.cash, 141000);
    let r = await req('/shares', A, null, 'POST', { email: 'synthetic-b@example.invalid' });
    assert.equal(r.status, 201);
    assert.equal(r.data.permission, 'view');
    assert.equal((await req('/cash', B, A)).status, 200);
    assert.equal(
      (await req('/cash', B, A, 'POST', { account_name: 'denied', balance: 1, currency: 'KRW' }))
        .status,
      403
    );
    db.prepare(
      "UPDATE portfolio_shares SET permission='edit' WHERE owner_user_id=? AND shared_with_user_id=?"
    ).run(A, B);
    assert.equal(
      (await req('/cash', B, A, 'POST', { account_name: 'shared', balance: 3, currency: 'KRW' }))
        .status,
      201
    );
    assert.equal(
      db
        .prepare('SELECT count(*) AS n FROM cash_accounts WHERE user_id=? AND account_name=?')
        .get(A, 'shared').n,
      1
    );
    assert.equal(
      db
        .prepare('SELECT count(*) AS n FROM cash_accounts WHERE user_id=? AND account_name=?')
        .get(B, 'shared').n,
      0
    );
    db.prepare('DELETE FROM portfolio_shares').run();
    assert.equal(
      (await req('/cash', B, A, 'POST', { account_name: 'bad', balance: 1, currency: 'KRW' }))
        .status,
      403
    );
    const invalid = await req('/holdings', A, A, 'POST', {
      ...buy('005930', 10, 100),
      purchase_date: '2026-02-30',
    });
    assert.equal(invalid.status, 400);
    const first = await req('/holdings', A, A, 'POST', buy('005930', 10, 100));
    assert.equal(first.status, 201, JSON.stringify(first));
    assert.equal((await req('/holdings', B, B, 'POST', buy('000660', 10, 100))).status, 201);
    assert.equal(db.prepare('SELECT count(*) AS n FROM price_history').get().n, 0);
    const id = first.data.id;
    assert.equal((await req('/holdings', A, A, 'POST', buy('005930', 5, 200))).status, 200);
    assert.equal(
      (
        await req('/transactions/sell', A, A, 'POST', {
          holding_id: id,
          quantity: 6,
          price: 160,
          trade_date: '2026-01-02',
        })
      ).status,
      201
    );
    assert.equal(db.prepare('SELECT quantity FROM holdings WHERE id=?').get(id).quantity, 9);
    assert.equal(
      db
        .prepare("SELECT realized_pnl FROM transactions WHERE holding_id=? AND trade_type='sell'")
        .get(id).realized_pnl,
      160
    );
    quotes.length = 0;
    assert.equal((await req('/holdings/refresh-prices', A, A, 'POST')).status, 200);
    assert.deepEqual(quotes, ['005930']);
    db.exec(
      "CREATE TEMP TRIGGER fail_tx BEFORE INSERT ON transactions BEGIN SELECT RAISE(ABORT,'test failure'); END"
    );
    await req('/holdings', A, A, 'POST', buy('123456', 1, 100));
    assert.equal(db.prepare("SELECT count(*) AS n FROM holdings WHERE symbol='123456'").get().n, 0);
    db.exec('DROP TRIGGER fail_tx');
    const h = db
      .prepare(
        "INSERT INTO holdings(user_id,symbol,name,asset_type,quantity,avg_price,currency) VALUES (?, 'TEST','TEST','overseas_stock',8,100,'USD')"
      )
      .run(A).lastInsertRowid;
    const b = db
      .prepare(
        "INSERT INTO transactions(user_id,holding_id,symbol,asset_type,trade_type,quantity,price,trade_date,fx_rate) VALUES (?,?,'TEST','overseas_stock','buy',10,100,'2026-01-01',NULL)"
      )
      .run(A, h).lastInsertRowid;
    const sale = db
      .prepare(
        "INSERT INTO transactions(user_id,holding_id,symbol,asset_type,trade_type,quantity,price,trade_date,realized_pnl,fx_rate) VALUES (?,?,'TEST','overseas_stock','sell',2,130,'2026-01-02',78000,NULL)"
      )
      .run(A, h).lastInsertRowid;
    assert.equal(
      (
        await req('/transactions/' + b, A, A, 'PUT', {
          quantity: 10,
          price: 110,
          trade_date: '2026-01-01',
        })
      ).status,
      409
    );
    assert.equal(
      db.prepare('SELECT realized_pnl FROM transactions WHERE id=?').get(sale).realized_pnl,
      78000
    );
    assert.equal(db.prepare('SELECT price FROM transactions WHERE id=?').get(b).price, 100);
    db.prepare('UPDATE holdings SET quantity=99 WHERE id=?').run(h);
    assert.throws(() => beforeLedger(h, A), /LEDGER_MISMATCH/);
    assert.equal((await req('/transactions/' + b, A, A, 'DELETE')).status, 409);
    const dedup = { ...buy('005930', 1, 100, 'broker2'), test_key: 'synthetic-unique-key-12345' };
    const same = await req('/holdings', A, A, 'POST', dedup);
    assert.equal(same.status, 201);
    const repeated = await req('/holdings', A, A, 'POST', dedup);
    assert.deepEqual(repeated.data, same.data);
    assert.equal((await req('/holdings', A, A, 'POST', { ...dedup, quantity: 2 })).status, 409);
    const csv = await req('/export/transactions?ownerId=' + A, A, null);
    assert.equal(csv.status, 200);
    assert.equal(
      csv.data.trim().split(/\r?\n/).length,
      db.prepare('SELECT count(*) AS n FROM transactions WHERE user_id=?').get(A).n + 1
    );
    assert.equal((await req('/export/transactions?ownerId=' + B, A, null)).status, 403);
  } finally {
    await new Promise((r) => srv.close(r));
    db.close();
  }
});
