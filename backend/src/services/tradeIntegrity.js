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
            SETTLEMENT_DISABLED: '예수금 자동 연동 기능이 종료되었습니다. 화면을 새로고침하고 거래만 저장해주세요. 잔액은 변경되지 않았습니다.',
            LEGACY_SETTLEMENT_CONFIRM: '이전에 예수금에 반영된 거래입니다. 기존 잔액 반영의 수정 또는 취소를 확인해야 합니다.',
            INVALID_SETTLEMENT_ACCOUNT: '예수금 계좌를 다시 선택해주세요.',
            INVALID_SETTLEMENT_AMOUNT: '예수금 반영 금액의 범위를 확인해주세요.',
            SETTLEMENT_KEY_REQUIRED: '안전한 예수금 중복 저장 방지를 위해 화면을 다시 열고 저장해주세요.',
            SETTLEMENT_ACCOUNT_NOT_FOUND: '선택한 예수금 계좌를 찾을 수 없습니다.',
            SETTLEMENT_CURRENCY_MISMATCH: '거래와 같은 통화의 예수금 계좌만 연결할 수 있습니다.',
            SETTLEMENT_INSUFFICIENT_FUNDS: '예수금 잔액이 부족합니다. 잔액을 확인하거나 새 거래는 예수금 미연결로 등록하세요. 거래 및 잔액은 변경되지 않았습니다.',
            SETTLEMENT_ACCOUNT_IMMUTABLE: '기존 거래의 예수금 연결을 변경하거나 새로 연결할 수 없습니다.',
            SETTLEMENT_LINK_INCONSISTENT: '기존 거래와 예수금 연결 기록이 일치하지 않아 변경을 중단했습니다.',
            SETTLEMENT_CASH_LINKED: '거래와 연결된 예수금 계좌는 삭제하거나 통화를 바꿀 수 없습니다. 연결 거래를 먼저 확인해주세요.',
            SETTLEMENT_HOLDING_LINKED: '예수금에 연결된 거래가 있어 보유 종목을 삭제할 수 없습니다. 거래내역에서 연결 거래를 먼저 확인해주세요.',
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
