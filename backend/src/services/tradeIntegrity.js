const { getCachedUsdKrwRate, getLastUpdatedAt } = require('./exchangeRateService');
function problem(code, status = 409) {
  return Object.assign(new Error(code), { status });
}
function parseTrade(q, p, d) {
  if (q == null || p == null || String(q).trim() === '' || String(p).trim() === '')
    throw problem('INVALID_TRADE', 400);
  const quantity = Number(q),
    price = Number(p);
  if (
    !Number.isFinite(quantity) ||
    !Number.isFinite(price) ||
    quantity <= 0 ||
    price < 0 ||
    !Number.isFinite(quantity * price) ||
    typeof d !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(d)
  )
    throw problem('INVALID_TRADE', 400);
  const dt = new Date(d + 'T00:00:00Z');
  if (
    !Number.isFinite(+dt) ||
    dt.toISOString().slice(0, 10) !== d ||
    d > new Date().toISOString().slice(0, 10)
  )
    throw problem('INVALID_DATE', 400);
  return { quantity, price, trade_date: d };
}
function tradeRate(currency, date, explicit) {
  if (currency === 'KRW') return 1;
  if (currency !== 'USD') throw problem('INVALID_CURRENCY', 400);
  if (explicit !== undefined && explicit !== null && String(explicit).trim() !== '') {
    const n = Number(explicit);
    if (!Number.isFinite(n) || n <= 0) throw problem('INVALID_FX', 400);
    return n;
  }
  const seen = getLastUpdatedAt(),
    rate = getCachedUsdKrwRate();
  return seen &&
    seen.toISOString().slice(0, 10) === date &&
    date === new Date().toISOString().slice(0, 10) &&
    Number.isFinite(rate) &&
    rate > 0
    ? rate
    : null;
}
function fail(res, err) {
  if (err.status)
    return res
      .status(err.status)
      .json({
        error:
          {
            LEDGER_MISMATCH:
              '보유수량과 거래원장이 일치하지 않습니다. 기존 수동보정값을 보호하기 위해 거래를 변경하지 않았습니다.',
            MISSING_HISTORICAL_FX: '과거 매도 환율 확인이 필요하여 기존 실현손익을 보호했습니다.',
            NEGATIVE_QUANTITY: '보유수량이 음수가 되는 거래입니다.',
            MUTATION_CONFLICT:
              '이전 저장 요청과 내용이 달라졌습니다. 기록을 확인한 후 새로 입력해주세요.',
            BACKDATED_TRADE:
              '기존 거래보다 이전 날짜의 추가 거래는 원장 오류 방지를 위해 먼저 거래내역을 확인해주세요.',
            INVALID_TRADE: '수량과 단가를 확인해주세요.',
            INVALID_DATE: '거래일자를 확인해주세요.',
            INVALID_FX: '환율은 0보다 큰 숫자여야 합니다.',
            INVALID_CURRENCY: '지원하지 않는 통화입니다.',
            HOLDING_NOT_FOUND: '해당 보유 종목을 찾을 수 없습니다.',
            TRANSACTION_NOT_FOUND: '해당 거래를 찾을 수 없습니다.',
          }[err.message] || '입력값 또는 거래를 확인해주세요.',
      });
  console.error('Trade mutation failed:', err.message);
  return res.status(500).json({ error: '저장 중 오류가 발생했습니다.' });
}

const { db } = require('../db');
const { createHash } = require('node:crypto');
function withMutation(req, operation, fn) {
  return db.transaction(() => {
    const key = req.get('Idempotency-Key');
    if (!key) return fn();
    if (!/^[A-Za-z0-9-]{16,64}$/.test(key)) throw problem('INVALID_TRADE', 400);
    const actor = Number(req.session.userId),
      owner = req.ownerId,
      digest = createHash('sha256')
        .update(JSON.stringify(req.body || {}))
        .digest('hex');
    const prior = db
      .prepare(
        'SELECT operation,payload_hash,result_json FROM portfolio_mutations WHERE actor_id=? AND owner_id=? AND request_id=?'
      )
      .get(actor, owner, key);
    if (prior) {
      if (prior.operation !== operation || prior.payload_hash !== digest)
        throw problem('MUTATION_CONFLICT');
      return JSON.parse(prior.result_json);
    }
    const result = fn();
    db.prepare(
      'INSERT INTO portfolio_mutations(actor_id,owner_id,request_id,operation,payload_hash,result_json) VALUES(?,?,?,?,?,?)'
    ).run(actor, owner, key, operation, digest, JSON.stringify(result));
    return result;
  })();
}

module.exports = { problem, parseTrade, tradeRate, fail, withMutation };
