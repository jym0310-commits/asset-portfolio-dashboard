const { db } = require('../db');
const { getFxStatus } = require('./exchangeRateService');
const QUOTE_LIMIT = { crypto: 24 * 60 * 60 * 1000, domestic_stock: 36 * 60 * 60 * 1000, overseas_stock: 36 * 60 * 60 * 1000 };
const validPrice = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const validTime = time => typeof time === 'string' && Number.isFinite(Date.parse(time));
const round = n => Number.isFinite(n) ? Math.round(n) : null;
const rate = (profit, cost) => Number.isFinite(profit) && cost > 0 ? Number((100 * profit / cost).toFixed(2)) : null;

// Standalone additive, idempotent migration. Existing price_history is untouched.
function ensureQuoteMetadata() {
  db.exec(`CREATE TABLE IF NOT EXISTS quote_observations (
    symbol TEXT NOT NULL, asset_type TEXT NOT NULL, date TEXT NOT NULL,
    fetched_at TEXT NOT NULL, source TEXT NOT NULL, observed_at TEXT,
    PRIMARY KEY(symbol,asset_type,date)
  );
  CREATE TABLE IF NOT EXISTS quote_refresh_attempts (
    symbol TEXT NOT NULL, asset_type TEXT NOT NULL, attempted_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('ok','error')), PRIMARY KEY(symbol,asset_type)
  );`);
}
function recordAttempt(symbol, assetType, attemptedAt, status) {
  ensureQuoteMetadata();
  db.prepare(`INSERT INTO quote_refresh_attempts(symbol,asset_type,attempted_at,status)
    VALUES(?,?,?,?) ON CONFLICT(symbol,asset_type) DO UPDATE SET attempted_at=excluded.attempted_at,status=excluded.status
    WHERE excluded.attempted_at >= quote_refresh_attempts.attempted_at`).run(symbol,assetType,attemptedAt,status);
}
function recordQuote(symbol, assetType, date, price, fetchedAt, source, observedAt = null) {
  if (!validPrice(price)) throw new Error('Invalid quote');
  ensureQuoteMetadata();
  db.transaction(() => {
    const prior=db.prepare('SELECT fetched_at FROM quote_observations WHERE symbol=? AND asset_type=? AND date=?').get(symbol,assetType,date);
    if (prior && prior.fetched_at > fetchedAt) return;
    db.prepare(`INSERT INTO price_history(symbol,asset_type,date,close_price,volume)
      VALUES(?,?,?,?,NULL) ON CONFLICT(symbol,asset_type,date) DO UPDATE SET close_price=excluded.close_price`).run(symbol,assetType,date,price);
    db.prepare(`INSERT INTO quote_observations(symbol,asset_type,date,fetched_at,source,observed_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(symbol,asset_type,date) DO UPDATE SET fetched_at=excluded.fetched_at,source=excluded.source,observed_at=excluded.observed_at`)
      .run(symbol,assetType,date,fetchedAt,source,validTime(observedAt)?observedAt:null);
    recordAttempt(symbol,assetType,fetchedAt,'ok');
  })();
}
function getQuoteForHolding(h, now = Date.now()) {
  ensureQuoteMetadata();
  const row=db.prepare(`SELECT p.close_price,p.date,q.fetched_at,q.source,q.observed_at
    FROM price_history p LEFT JOIN quote_observations q ON q.symbol=p.symbol AND q.asset_type=p.asset_type AND q.date=p.date
    WHERE p.symbol=? AND p.asset_type=? AND p.close_price>0 ORDER BY p.date DESC LIMIT 1`).get(h.symbol,h.asset_type);
  const attempt=db.prepare('SELECT attempted_at,status FROM quote_refresh_attempts WHERE symbol=? AND asset_type=?').get(h.symbol,h.asset_type);
  const price=validPrice(row?.close_price)?row.close_price:null;
  const when=validTime(row?.fetched_at)?Date.parse(row.fetched_at):null;
  const observed=validTime(row?.observed_at)?Date.parse(row.observed_at):null;
  const limit=QUOTE_LIMIT[h.asset_type]||36*60*60*1000;
  let status='missing';
  if(price!==null) {
    if(when===null) status='legacy';
    else status=(when>now+60000 || now-when>limit || (observed!==null&&(observed>now+60000||now-observed>limit)))?'stale':'recent';
  }
  return {current_price:price,last_price_date:row?.date||null,quote_status:status,quote_source:row?.source||null,
    quote_fetched_at:row?.fetched_at||null,quote_observed_at:row?.observed_at||null,
    quote_refresh_status:attempt?.status||null,quote_refresh_attempted_at:attempt?.attempted_at||null};
}
function evaluateHolding(h, quote, fx) {
  const cur=String(h.currency).trim().toUpperCase(), supported=cur==='KRW'||cur==='USD';
  const usd=cur==='USD';
  const price=quote.current_price;
  const cost=h.avg_price*h.quantity;
  const valuedPrice=price===null?h.avg_price:price;
  const value=valuedPrice*h.quantity;
  const knownPurchaseFx=validPrice(h.purchase_fx_rate);
  const fxRate=usd?fx.rate:cur==='KRW'?1:null;
  const fxVerified= !usd || (fx.status==='recent' && validPrice(fxRate));
  const costFx=usd?(knownPurchaseFx?h.purchase_fx_rate:fxRate):fxRate;
  const localProfit=price===null?null:value-cost;
  const krwValue=supported?value*fxRate:null;
  const krwCost=supported&&validPrice(costFx)?cost*costFx:null;
  // Never convert an acquisition basis with today's FX and present the result as known profit.
  // Historic/stale quote P&L is a last-known estimate; unknown FX or cost basis stays null.
  const krwProfit=price!==null&&supported&&fxVerified&&(!usd||knownPurchaseFx)?krwValue-krwCost:null;
  return {...quote,valuation_price:valuedPrice,valuation_estimated:quote.quote_status!=='recent'||quote.quote_refresh_status==='error'||!supported||!fxVerified,
    currency:cur,cost_fx_estimated:usd&&!knownPurchaseFx,fx_status:usd?fx.status:cur==='KRW'?'not_needed':'unsupported',
    fx_rate:fxRate,fx_source:usd?fx.source:null,fx_updated_at:usd?fx.updated_at:null,fx_fetched_at:usd?fx.fetched_at:null,
    cost_total:Number.isFinite(cost)?Number(cost.toFixed(8)):null,current_total:Number.isFinite(value)?Number(value.toFixed(8)):null,current_total_krw:round(krwValue),cost_total_krw:round(krwCost),
    profit:Number.isFinite(localProfit)?Number(localProfit.toFixed(8)):null,profit_rate:rate(localProfit,cost),profit_krw:round(krwProfit),profit_rate_krw:rate(krwProfit,krwCost)};
}
module.exports={getQuoteForHolding,getFxStatus,ensureQuoteMetadata,recordQuote,recordAttempt,evaluateHolding,validPrice};
