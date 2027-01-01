'use strict';
const {db}=require('../db');
const {problem}=require('./tradeIntegrity');
const {recordCashMovement}=require('./cashMovement');
const MAX=100_000_000_000_000;
const validId=x=>typeof x==='number'?Number.isSafeInteger(x)&&x>0:typeof x==='string'&&/^[1-9]\d*$/.test(x)&&Number.isSafeInteger(Number(x));
function accountChoice(value){
  if(value===undefined||value===null||value==='')return null;
  if(!validId(value))throw problem('INVALID_SETTLEMENT_ACCOUNT',400);
  return Number(value);
}
function requireKey(req){
  if(!/^[A-Za-z0-9-]{16,64}$/.test(req.get('Idempotency-Key')||''))throw problem('SETTLEMENT_KEY_REQUIRED',400);
}
function settlementDelta(type,quantity,price){
  if(!['buy','sell'].includes(type)||!Number.isFinite(quantity)||quantity<=0||!Number.isFinite(price)||price<0)throw problem('INVALID_SETTLEMENT_AMOUNT',400);
  const gross=quantity*price;
  if(!Number.isFinite(gross)||gross>MAX)throw problem('INVALID_SETTLEMENT_AMOUNT',400);
  const rounded=Number(gross.toFixed(8));
  if(gross>0&&rounded===0)throw problem('INVALID_SETTLEMENT_AMOUNT',400);
  return rounded===0?0:type==='buy'?-rounded:rounded;
}
const cashAccount=(owner,id)=>db.prepare('SELECT * FROM cash_accounts WHERE user_id=? AND id=?').get(owner,id);
const getLink=(owner,tx)=>db.prepare('SELECT * FROM trade_cash_links WHERE user_id=? AND transaction_id=?').get(owner,tx);
const linkedAccount=(owner,id)=>!!db.prepare('SELECT 1 FROM trade_cash_links WHERE user_id=? AND account_id=? LIMIT 1').get(owner,id);
const linkedHolding=(owner,id)=>!!db.prepare('SELECT 1 FROM trade_cash_links l JOIN transactions t ON t.id=l.transaction_id AND t.user_id=l.user_id WHERE l.user_id=? AND t.holding_id=? LIMIT 1').get(owner,id);
function checkAccount(owner,id,currency){
  const account=cashAccount(owner,id);
  if(!account)throw problem('SETTLEMENT_ACCOUNT_NOT_FOUND',404);
  if(!['KRW','USD'].includes(currency)||account.currency!==currency)throw problem('SETTLEMENT_CURRENCY_MISMATCH',400);
  if(!Number.isFinite(account.balance)||Math.abs(account.balance)>MAX)throw problem('INVALID_SETTLEMENT_AMOUNT',400);
  return account;
}
function applyDelta(req,link,operation,oldDelta,newDelta){
  // Caller holds the same db.transaction as the trade/holding update; any error rolls everything back.
  const before=checkAccount(req.ownerId,link.account_id,link.currency);
  const delta=Number((newDelta-oldDelta).toFixed(8));
  const updated=before.balance+delta;
  if(!Number.isFinite(delta)||!Number.isFinite(updated)||Math.abs(updated)>MAX||(delta!==0&&updated===before.balance))throw problem('INVALID_SETTLEMENT_AMOUNT',400);
  if(delta<0&&updated<0)throw problem('SETTLEMENT_INSUFFICIENT_FUNDS');
  let movement=null,after=before;
  if(delta!==0){
    db.prepare("UPDATE cash_accounts SET balance=?,updated_at=datetime('now') WHERE user_id=? AND id=?").run(updated,req.ownerId,before.id);
    after=cashAccount(req.ownerId,before.id);
    movement=recordCashMovement({ownerId:req.ownerId,actorId:Number(req.session.userId),accountId:before.id,operation:'delta',before,after,classification:'transfer'});
  }
  db.prepare(`INSERT INTO trade_cash_settlement_events(user_id,actor_id,transaction_id,account_id,currency,operation,old_delta,new_delta,applied_delta,cash_movement_id,recorded_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(req.ownerId,Number(req.session.userId),link.transaction_id,link.account_id,link.currency,operation,oldDelta,newDelta,delta,movement,new Date().toISOString());
  return {cash_account_id:before.id,currency:before.currency,settlement_delta:newDelta,applied_delta:delta,balance:after.balance};
}
function attachTrade(req,transactionId,accountId,currency,type,quantity,price){
  if(accountId===null)return null;
  requireKey(req);
  const delta=settlementDelta(type,quantity,price);
  const link={transaction_id:transactionId,account_id:accountId,currency};
  const out=applyDelta(req,link,'create',0,delta);
  db.prepare('INSERT INTO trade_cash_links(transaction_id,user_id,account_id,currency,settlement_delta) VALUES(?,?,?,?,?)').run(transactionId,req.ownerId,accountId,currency,delta);
  return out;
}
function validateLink(req,old,currency,context){
  const link=getLink(req.ownerId,old.id);
  // Historical entries remain unlinked; a trade edit cannot create, remove or switch a settlement.
  if(Object.prototype.hasOwnProperty.call(req.body||{},'cash_account_id')){
    const supplied=accountChoice(req.body.cash_account_id);
    if(supplied!==(link?.account_id??null))throw problem('SETTLEMENT_ACCOUNT_IMMUTABLE');
  }
  if(!link)return null;
  requireKey(req);
  if(!context||!old.holding_id||link.currency!==currency||link.settlement_delta!==settlementDelta(old.trade_type,old.quantity,old.price))
    throw problem('SETTLEMENT_LINK_INCONSISTENT');
  checkAccount(req.ownerId,link.account_id,link.currency);
  return link;
}
function editTrade(req,link,old,t){
  if(!link)return null;
  const newDelta=settlementDelta(old.trade_type,t.quantity,t.price);
  if(newDelta===link.settlement_delta)return null;
  const out=applyDelta(req,link,'edit',link.settlement_delta,newDelta);
  db.prepare("UPDATE trade_cash_links SET settlement_delta=?,updated_at=datetime('now') WHERE user_id=? AND transaction_id=?").run(newDelta,req.ownerId,old.id);
  return out;
}
function deleteTrade(req,link){
  if(!link)return null;
  const out=applyDelta(req,link,'delete',link.settlement_delta,0);
  db.prepare('DELETE FROM trade_cash_links WHERE user_id=? AND transaction_id=?').run(req.ownerId,link.transaction_id);
  return out;
}
module.exports={accountChoice,requireKey,settlementDelta,getLink,linkedAccount,linkedHolding,attachTrade,validateLink,editTrade,deleteTrade};
