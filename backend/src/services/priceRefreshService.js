const { db } = require('../db');
const {capture: captureValuationDetail}=require('./automaticAccounting');
const { kstDay }=require('./cashMovement');
const { getDomesticPrice, getOverseasPrice } = require('./kisApi');
const { getTickerQuotes } = require('./upbitApi');
const { toKRW } = require('../config');
const { refreshExchangeRate, getFxStatus } = require('./exchangeRateService');
const { recordQuote, recordAttempt, getQuoteForHolding, validPrice } = require('./quoteQuality');

// 모든 사용자의 보유중인 종목(holdings)을 대상으로 KIS(주식) + Upbit(코인) 시세를 갱신합니다.
// price_history는 사용자별로 나뉘지 않는 공통 시세 데이터라, 한 번만 갱신하면 모든 사용자가 혜택을 봅니다.
async function refreshAllPrices(ownerId = null) {
  const ownerFilter=ownerId===null?'':' AND user_id = ?';
  const ownerArgs=ownerId===null?[]:[ownerId];
  const attempted_at = new Date().toISOString();
  const results = [];
  const fx = await refreshExchangeRate();
  const stocks = db.prepare(`SELECT symbol,asset_type,MIN(exchange) AS exchange,MIN(name) AS name
       FROM holdings WHERE asset_type IN ('domestic_stock','overseas_stock')${ownerFilter}
       GROUP BY symbol,asset_type`).all(...ownerArgs);
  const crypto = db.prepare(`SELECT symbol,asset_type,MIN(name) AS name FROM holdings
       WHERE asset_type='crypto'${ownerFilter} GROUP BY symbol,asset_type`).all(...ownerArgs);
  const common = h => ({symbol:h.symbol,name:h.name,asset_type:h.asset_type,currency:h.asset_type==='overseas_stock'?'USD':'KRW'});
  function success(h,price,source,observedAt=null){
    if(!validPrice(price))throw new Error('유효한 시세 없음');
    const fetched=new Date().toISOString();
    recordQuote(h.symbol,h.asset_type,fetched.slice(0,10),price,fetched,source,observedAt);
    results.push({...common(h),price,source,fetched_at:fetched,observed_at:observedAt,status:'ok'});
  }
  function failure(h){
    const failed=new Date().toISOString();recordAttempt(h.symbol,h.asset_type,failed,'error');
    results.push({...common(h),status:'error',attempted_at:failed,error:'시세를 가져오지 못했습니다. 마지막 확인 가격을 유지합니다.'});
  }
  for(const h of stocks){
    try {
      const price=h.asset_type==='domestic_stock'?await getDomesticPrice(h.symbol):await getOverseasPrice(h.symbol,h.exchange||'NAS');
      success(h,price,'한국투자증권');
    }catch{failure(h);}
  }
  // Bound batches to avoid excessively long ticker URLs; missing markets remain explicit failures.
  for(let i=0;i<crypto.length;i+=50){
    const batch=crypto.slice(i,i+50);
    let quotes;
    try{quotes=await getTickerQuotes(batch.map(h=>h.symbol));}catch{batch.forEach(failure);continue;}
    for(const h of batch){
      try{const q=quotes[h.symbol];success(h,q?.price,'Upbit',q?.observed_at);}catch{failure(h);}
    }
  }
  const completed_at=new Date().toISOString();
  const succeeded=results.filter(r=>r.status==='ok').length,failed=results.length-succeeded;
  return {updated_at:completed_at,attempted_at,completed_at,succeeded,failed,results,fx};
}

// 특정 사용자(userId)의 오늘 날짜 자산 총액 스냅샷을 저장합니다.
// (이미 있으면 덮어씁니다 - 하루에 여러 번 실행돼도 안전)
function snapshotNetWorth(userId) {
  captureValuationDetail(userId);
  const currencies=[]; for(const table of ['cash_accounts','real_estates','insurances','holdings']) currencies.push(...db.prepare('SELECT DISTINCT currency FROM '+table+' WHERE user_id=?').all(userId).map(r=>String(r.currency).trim().toUpperCase()));
  if(currencies.some(c=>!['KRW','USD'].includes(c)) || (currencies.includes('USD')&&getFxStatus().status!=='recent')) return; // avoid recording an unverified snapshot
  const today = kstDay();

  const cash = db.prepare('SELECT currency, SUM(balance) AS amount FROM cash_accounts WHERE user_id = ? GROUP BY currency').all(userId).reduce((sum,row)=>sum+toKRW(row.amount,String(row.currency).trim().toUpperCase()),0);
  const realEstate = db.prepare('SELECT currency, SUM(balance) AS amount FROM real_estates WHERE user_id = ? GROUP BY currency').all(userId).reduce((sum,row)=>sum+toKRW(row.amount,String(row.currency).trim().toUpperCase()),0);
  const insurance = db.prepare('SELECT currency, SUM(balance) AS amount FROM insurances WHERE user_id = ? GROUP BY currency').all(userId).reduce((sum,row)=>sum+toKRW(row.amount,String(row.currency).trim().toUpperCase()),0);

  const holdings = db.prepare('SELECT * FROM holdings WHERE user_id = ?').all(userId);
  let cryptoTotal = 0;
  let stockTotal = 0;

  // Do not write new historical snapshots when market values cannot be verified.
  for(const h of holdings) {
    if(h.quantity===0)continue;
    const q=getQuoteForHolding(h);
    if(q.current_price===null||q.quote_status!=='recent'||q.quote_refresh_status==='error')return;
    const valueKRW=toKRW(q.current_price*h.quantity,h.currency);
    if(h.asset_type==='crypto')cryptoTotal+=valueKRW;
    else stockTotal+=valueKRW;
  }

  const total = cash + realEstate + insurance + cryptoTotal + stockTotal;

  db.prepare(
    `INSERT INTO net_worth_snapshots
       (user_id, snapshot_date, cash_total, real_estate_total, crypto_total, stock_total, insurance_total, total)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, snapshot_date) DO UPDATE SET
       cash_total = excluded.cash_total,
       real_estate_total = excluded.real_estate_total,
       crypto_total = excluded.crypto_total,
       stock_total = excluded.stock_total,
       insurance_total = excluded.insurance_total,
       total = excluded.total`
  ).run(
    userId,
    today,
    Math.round(cash),
    Math.round(realEstate),
    Math.round(cryptoTotal),
    Math.round(stockTotal),
    Math.round(insurance),
    Math.round(total)
  );
}

// 모든 사용자 id 목록 (스케줄러가 전체 사용자를 순회하며 스냅샷을 찍을 때 사용)
function getAllUserIds() {
  return db.prepare('SELECT id FROM users').all().map((u) => u.id);
}

module.exports = { refreshAllPrices, snapshotNetWorth, getAllUserIds };
