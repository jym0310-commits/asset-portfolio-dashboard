const express = require('express');
const router = express.Router();
const { db } = require('../db');
const { linkedAccount }=require('../services/tradeSettlement');
const { snapshotNetWorth } = require('../services/priceRefreshService');
const { requireAuth } = require('../middleware/requireAuth');
const { resolveOwner } = require('../middleware/resolveOwner');
const { recordCashMovement, normalizeCashClassification } = require('../services/cashMovement');
const readAccount=(owner,id)=>db.prepare('SELECT * FROM cash_accounts WHERE user_id=? AND id=?').get(owner,id);
const record=(req,operation,before,after,classification)=>recordCashMovement({ownerId:req.ownerId,actorId:Number(req.session.userId),accountId:before?.id??after?.id,operation,before,after,classification});

router.use(requireAuth, resolveOwner, (req,res,next)=>{res.set('Cache-Control','no-store');next();});
router.use((req, res, next) => {
  if ((req.method==='POST'&&req.path==='/')||req.method==='PUT') {
    const b = req.body || {};
    const c = String(b.currency || 'KRW')
      .trim()
      .toUpperCase();
    if (
      !['KRW', 'USD'].includes(c) ||
      typeof b.account_name !== 'string' ||
      !b.account_name.trim() ||
      b.account_name.length > 120 ||
      b.balance == null ||
      String(b.balance).trim() === '' ||
      !Number.isFinite(Number(b.balance)) || Math.abs(Number(b.balance))>100_000_000_000_000
    )
      return res.status(400).json({ error: '통화(KRW/USD), 이름, 잔액을 확인해주세요.' });
    b.currency = c;
    b.balance = Number(b.balance);
  }
  next();
});

// GET /api/cash - 현금 보유 현황 목록
router.get('/', (req, res) => {
  const rows = db
    .prepare('SELECT * FROM cash_accounts WHERE user_id = ? ORDER BY balance DESC')
    .all(req.ownerId);
  res.json(rows);
});

// POST /api/cash - 계좌 추가
const { withMutation, problem, fail } = require('../services/tradeIntegrity');
router.post('/', (req, res) => {
  try {
    const b = req.body;
    const result = withMutation(req, 'cash_accounts-add', () => {
      const out = db
        .prepare(
          'INSERT INTO cash_accounts (user_id,account_name,institution,currency,balance) VALUES (?,?,?,?,?)'
        )
        .run(req.ownerId, b.account_name.trim(), b.institution || null, b.currency, b.balance);
      record(req,'create',null,readAccount(req.ownerId,out.lastInsertRowid));
      snapshotNetWorth(req.ownerId);
      return { id: out.lastInsertRowid };
    });
    res.status(201).json(result);
  } catch (e) {
    return fail(res, e);
  }
});
router.put('/:id', (req, res) => {
  try {
    const b = req.body;
    withMutation(req,'cash-update-'+req.params.id,()=>{
      const before=readAccount(req.ownerId,req.params.id);
      if(!before)throw problem('HOLDING_NOT_FOUND',404);
      if(before.currency!==b.currency&&linkedAccount(req.ownerId,before.id))throw problem('SETTLEMENT_CASH_LINKED');
      const result = db
        .prepare(
          "UPDATE cash_accounts SET account_name=?,institution=?,currency=?,balance=?,updated_at=datetime('now') WHERE id=? AND user_id=?"
        )
        .run(
          b.account_name.trim(),
          b.institution || null,
          b.currency,
          b.balance,
          req.params.id,
          req.ownerId
        );
      if (!result.changes) throw problem('HOLDING_NOT_FOUND', 404);
      record(req,'edit',before,readAccount(req.ownerId,req.params.id));
      snapshotNetWorth(req.ownerId);
      return { updated:true };
    });
    res.json({ updated: true });
  } catch (e) {
    return fail(res, e);
  }
});
router.delete('/:id', (req, res) => {
  try {
    withMutation(req,'cash-delete-'+req.params.id,()=>{
      const before=readAccount(req.ownerId,req.params.id);
      if(!before)throw problem('HOLDING_NOT_FOUND',404);
      if(linkedAccount(req.ownerId,before.id))throw problem('SETTLEMENT_CASH_LINKED');
      const result = db
        .prepare('DELETE FROM cash_accounts WHERE id=? AND user_id=?')
        .run(req.params.id, req.ownerId);
      if (!result.changes) throw problem('HOLDING_NOT_FOUND', 404);
      record(req,'delete',before,null);
      snapshotNetWorth(req.ownerId);
      return { deleted:true };
    });
    res.json({ deleted: true });
  } catch (e) {
    return fail(res, e);
  }
});
// POST /api/cash/:id/delta - atomic balance increase/decrease and immutable cash movement
router.post('/:id/delta',(req,res)=>{
  try{
    const body=req.body||{};
    const amount=Number(body.amount),direction=body.direction;
    if(body.amount==null||typeof body.amount==='boolean'||String(body.amount).trim()===''||
       !Number.isFinite(amount)||amount<=0||amount>100_000_000_000_000||!['add','subtract'].includes(direction))throw problem('INVALID_TRADE',400);
    const classification=normalizeCashClassification(body.classification,'delta');
    if(classification==='external'&&body.external_confirmed!==true)
      return res.status(400).json({error:'외부 실제 입출금 여부를 확인해주세요.'});
    const result=withMutation(req,'cash-delta-'+req.params.id,()=>{
      const before=readAccount(req.ownerId,req.params.id);
      if(!before)throw problem('HOLDING_NOT_FOUND',404);
      if(!['KRW','USD'].includes(before.currency))throw problem('INVALID_CURRENCY',400);
      if(body.currency!==before.currency)throw problem('INVALID_CURRENCY',400);
      const base=before.balance,delta=direction==='add'?amount:-amount;
      const balance=base+delta;
      if(!Number.isFinite(balance)||Math.abs(balance)>100_000_000_000_000||balance===base)
        throw problem('INVALID_TRADE',400);
      db.prepare("UPDATE cash_accounts SET balance=?,updated_at=datetime('now') WHERE id=? AND user_id=?").run(balance,before.id,req.ownerId);
      const after=readAccount(req.ownerId,before.id);
      const movement_id=record(req,'delta',before,after,classification);
      snapshotNetWorth(req.ownerId);
      return {id:before.id,balance:after.balance,movement_id};
    });
    return res.json(result);
  }catch(e){return fail(res,e);}
});
module.exports = router;
