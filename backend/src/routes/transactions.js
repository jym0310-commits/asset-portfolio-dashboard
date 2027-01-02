const express = require('express');
const router = express.Router();
const { db } = require('../db');
const {accountChoice,attachTrade,validateLink,editTrade,deleteTrade}=require('../services/tradeSettlement');
const {
  problem,
  parseTrade,
  tradeRate,
  fail,
  withMutation,
} = require('../services/tradeIntegrity');
const { snapshotNetWorth } = require('../services/priceRefreshService');
const { beforeLedger, recalcHolding } = require('../services/holdingRecalcService');
const { requireAuth } = require('../middleware/requireAuth');
const { resolveOwner } = require('../middleware/resolveOwner');

const { validatePortfolioDates } = require('../middleware/validatePortfolioDates');
router.use(requireAuth, resolveOwner, validatePortfolioDates);

// POST /api/transactions/sell - 매도 등록 (실현손익 계산 + 보유수량 차감)
router.post('/sell', (req, res) => {
  try {
    const {holding_id,quantity,price,trade_date,fx_rate,cash_account_id}=req.body;
    if(accountChoice(cash_account_id)!==null) throw problem('SETTLEMENT_DISABLED',409);
    const settlementAccount=null;
    const t = parseTrade(quantity, price, trade_date);
    const out = withMutation(req, 'holding-sell', () => {
      const h = db
        .prepare('SELECT * FROM holdings WHERE id=? AND user_id=?')
        .get(holding_id, req.ownerId);
      if (!h) throw problem('HOLDING_NOT_FOUND', 404);
      const last = db
        .prepare(
          'SELECT MAX(trade_date) AS last FROM transactions WHERE holding_id=? AND user_id=?'
        )
        .get(h.id, req.ownerId).last;
      if (last && t.trade_date < last) throw problem('BACKDATED_TRADE');
      if (t.quantity > h.quantity + 1e-9) throw problem('NEGATIVE_QUANTITY', 400);
      const qty = Math.min(t.quantity, h.quantity),
        rate = tradeRate(h.currency, t.trade_date, fx_rate);
      const pnl = rate === null ? null : Math.round((t.price - h.avg_price) * qty * rate);
      if (pnl !== null && !Number.isFinite(pnl)) throw problem('INVALID_TRADE', 400);
      const result = db
        .prepare(
          "INSERT INTO transactions (user_id,symbol,asset_type,trade_type,quantity,price,realized_pnl,trade_date,holding_id,fx_rate) VALUES (?,?,?,'sell',?,?,?,?,?,?)"
        )
        .run(req.ownerId, h.symbol, h.asset_type, qty, t.price, pnl, t.trade_date, h.id, rate);
      const remaining = Math.max(0, h.quantity - qty);
      db.prepare(
        "UPDATE holdings SET quantity=?,updated_at=datetime('now') WHERE id=? AND user_id=?"
      ).run(remaining, h.id, req.ownerId);
      const settlement=attachTrade(req,result.lastInsertRowid,settlementAccount,h.currency,'sell',qty,t.price);
      snapshotNetWorth(req.ownerId);
      return {
        settlement,
        id: result.lastInsertRowid,
        realized_pnl: pnl,
        remaining_quantity: remaining,
        fx_rate: rate,
      };
    });
    return res.status(201).json(out);
  } catch (err) {
    return fail(res, err);
  }
});

// GET /api/transactions?symbol=&assetType=&tradeType= - 거래내역 조회 (내 것만)
// holdings 테이블과 조인해서 종목명을 같이 보여줍니다 (종목이 이미 삭제됐으면 이름 없이 코드만 표시).
router.get('/', (req, res) => {
  const { symbol, assetType, tradeType } = req.query;

  // 종목 재매수 등으로 새로 보유종목이 생겼을 수 있으니, 조회할 때마다
  // 아직 연결 안 된 예전 거래내역들을 다시 한번 자동 연결 시도합니다.

  let query = `
    SELECT t.*, h.name AS holding_name, h.institution AS holding_institution,
      l.account_id AS cash_account_id,l.currency AS settlement_currency,l.settlement_delta,a.account_name AS cash_account_name
    FROM transactions t
    LEFT JOIN holdings h
      ON h.id = t.holding_id AND h.user_id = t.user_id
    LEFT JOIN trade_cash_links l ON l.transaction_id=t.id AND l.user_id=t.user_id
    LEFT JOIN cash_accounts a ON a.id=l.account_id AND a.user_id=l.user_id
    WHERE t.user_id = ?
  `;
  const params = [req.ownerId];

  if (symbol && assetType) {
    query += ' AND t.symbol = ? AND t.asset_type = ?';
    params.push(symbol, assetType);
  } else if (assetType && assetType !== 'all') {
    query += ' AND t.asset_type = ?';
    params.push(assetType);
  }

  if (tradeType && tradeType !== 'all') {
    query += ' AND t.trade_type = ?';
    params.push(tradeType);
  }

  query += ' ORDER BY t.trade_date DESC, t.id DESC';

  const rows = db.prepare(query).all(...params);
  res.json(rows);
});

// PUT /api/transactions/:id - 거래내역 수정 (수량/단가/거래일자)
// 수정 후에는 해당 종목의 모든 거래를 날짜순으로 다시 훑어서 보유수량/평단가/실현손익을 재계산합니다.
router.put('/:id', (req, res) => {
  try {
    const { quantity, price, trade_date, fx_rate } = req.body;
    const t = parseTrade(quantity, price, trade_date);
    const result=withMutation(req,'transaction-edit-'+req.params.id,()=>{
      const old = db
        .prepare('SELECT * FROM transactions WHERE id=? AND user_id=?')
        .get(req.params.id, req.ownerId);
      if (!old) throw problem('TRANSACTION_NOT_FOUND', 404);
      const context = old.holding_id ? beforeLedger(old.holding_id, req.ownerId) : null;
      const provided = fx_rate !== undefined && fx_rate !== null && String(fx_rate).trim() !== '';
      if (
        !context &&
        old.trade_type === 'sell' &&
        (old.quantity !== t.quantity ||
          old.price !== t.price ||
          old.trade_date !== t.trade_date ||
          provided)
      )
        throw problem('LEDGER_MISMATCH');
      const currency = context
        ? context.h.currency
        : old.asset_type === 'overseas_stock'
          ? 'USD'
          : 'KRW';
      const link=validateLink(req,old,currency,context);
      if(link && req.get('X-Confirm-Legacy-Settlement')!=='yes') throw problem('LEGACY_SETTLEMENT_CONFIRM',409);
      const rate =
        provided || t.trade_date !== old.trade_date
          ? tradeRate(currency, t.trade_date, fx_rate)
          : old.fx_rate;
      db.prepare(
        'UPDATE transactions SET quantity=?,price=?,trade_date=?,fx_rate=? WHERE id=? AND user_id=?'
      ).run(t.quantity, t.price, t.trade_date, rate, old.id, req.ownerId);
      const settlement=editTrade(req,link,old,t);
      if (context) recalcHolding(old.holding_id, req.ownerId, context);
      snapshotNetWorth(req.ownerId);
      return {updated:true,settlement};
    });
    return res.json(result);
  } catch (err) {
    return fail(res, err);
  }
});
router.delete('/:id',(req,res)=>{
  try{
    const result=withMutation(req,'transaction-delete-'+req.params.id,()=>{
      const old=db.prepare('SELECT * FROM transactions WHERE id=? AND user_id=?').get(req.params.id,req.ownerId);
      if(!old)throw problem('TRANSACTION_NOT_FOUND',404);
      const context=old.holding_id?beforeLedger(old.holding_id,req.ownerId):null;
      const currency=context?.h.currency||(old.asset_type==='overseas_stock'?'USD':'KRW');
      const link=validateLink(req,old,currency,context);
      if(link && req.get('X-Confirm-Legacy-Settlement')!=='yes') throw problem('LEGACY_SETTLEMENT_CONFIRM',409);
      const settlement=deleteTrade(req,link);
      db.prepare('DELETE FROM transactions WHERE id=? AND user_id=?').run(old.id,req.ownerId);
      if(context)recalcHolding(old.holding_id,req.ownerId,context);
      snapshotNetWorth(req.ownerId);
      return {deleted:true,settlement};
    });
    return res.json(result);
  }catch(err){return fail(res,err);}
});

// GET /api/transactions/sell-years - 매도 실현손익 드롭다운용 연도 목록 (내 매도기록이 있는 연도 + 올해)
router.get('/sell-years', (req, res) => {
  const rows = db
    .prepare(
      `SELECT DISTINCT strftime('%Y', trade_date) AS year
       FROM transactions
       WHERE user_id = ? AND trade_type = 'sell'
       ORDER BY year DESC`
    )
    .all(req.ownerId);

  const years = rows.map((r) => r.year);
  const currentYear = new Date().getFullYear().toString();
  if (!years.includes(currentYear)) {
    years.unshift(currentYear);
  }
  years.sort((a, b) => b.localeCompare(a));

  res.json(years);
});

module.exports = router;
