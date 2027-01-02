const express = require('express');
const router = express.Router();
const { db } = require('../db');
const { kstDay }=require('../services/cashMovement');
const { toKRW } = require('../config');
const { getQuoteForHolding,evaluateHolding,getFxStatus }=require('../services/quoteQuality');
const { requireAuth } = require('../middleware/requireAuth');
const { resolveOwner } = require('../middleware/resolveOwner');

router.use(requireAuth, resolveOwner);

function computeChange(current, baseline) {
  if (baseline === null || baseline === undefined) {
    return { change: null, changeRate: null };
  }
  const change = current - baseline;
  const changeRate = baseline !== 0 ? (change / baseline) * 100 : 0;
  return { change: Math.round(change), changeRate: Number(changeRate.toFixed(2)) };
}

router.get('/', (req, res) => {
  const userId = req.ownerId;

  const cash = db.prepare('SELECT currency, SUM(balance) AS amount FROM cash_accounts WHERE user_id = ? GROUP BY currency').all(userId).reduce((sum,row)=>sum+toKRW(row.amount,String(row.currency).trim().toUpperCase()),0);
  const realEstate = db.prepare('SELECT currency, SUM(balance) AS amount FROM real_estates WHERE user_id = ? GROUP BY currency').all(userId).reduce((sum,row)=>sum+toKRW(row.amount,String(row.currency).trim().toUpperCase()),0);
  const insurance = db.prepare('SELECT currency, SUM(balance) AS amount FROM insurances WHERE user_id = ? GROUP BY currency').all(userId).reduce((sum,row)=>sum+toKRW(row.amount,String(row.currency).trim().toUpperCase()),0);

  const holdings = db.prepare('SELECT * FROM holdings WHERE user_id = ?').all(userId);

  let cryptoTotal = 0;
  let stockTotal = 0;
  let domesticStockTotal = 0;
  let domesticStockEstimated=false,overseasStockEstimated=false;

  const now=Date.now(),fx=getFxStatus(now);
  const evaluated=holdings.map(h=>({...h,...evaluateHolding(h,getQuoteForHolding(h,now),fx)})).filter(h=>h.quantity>0);
  let stockEstimated=false,cryptoEstimated=false;
  for(const h of evaluated){
    const value=h.current_total_krw||0;
    if(h.asset_type==='crypto'){cryptoTotal+=value;cryptoEstimated||=h.valuation_estimated;}
    else{
      stockTotal+=value;stockEstimated||=h.valuation_estimated;
      if(h.asset_type==='domestic_stock'){domesticStockTotal+=value;domesticStockEstimated||=h.valuation_estimated;}
      else if(h.asset_type==='overseas_stock'){overseasStockEstimated||=h.valuation_estimated;}
    }
  }

  const total = cash + realEstate + insurance + cryptoTotal + stockTotal;
  const currencies=[];for(const table of ['cash_accounts','real_estates','insurances','holdings'])currencies.push(...db.prepare('SELECT DISTINCT currency FROM '+table+' WHERE user_id=?').all(userId).map(r=>String(r.currency).trim().toUpperCase()));
  const unsupported=[...new Set(currencies.filter(c=>!['KRW','USD'].includes(c)))];
  const fxEst=currencies.includes('USD')&&fx.status!=='recent';

  const baseline = db
    .prepare(
      `SELECT * FROM net_worth_snapshots
       WHERE user_id = ? AND snapshot_date < ?
       ORDER BY snapshot_date DESC LIMIT 1`
    )
    .get(userId,kstDay(now));

  const cashChange = computeChange(cash, baseline?.cash_total);
  const realEstateChange = computeChange(realEstate, baseline?.real_estate_total);
  const cryptoChange = computeChange(cryptoTotal, baseline?.crypto_total);
  const stockChange = computeChange(stockTotal, baseline?.stock_total);
  const insuranceChange = computeChange(insurance, baseline?.insurance_total);
  const totalChange = computeChange(total, baseline?.total);
  const uncertain={change:null,changeRate:null};
  const valuationEstimated=stockEstimated||cryptoEstimated||fxEst||unsupported.length>0;

  res.json({
    unsupported_currencies:unsupported, fx_estimated:fxEst, valuation_estimated:valuationEstimated,
    missing_quote_count:evaluated.filter(h=>h.quote_status==='missing').length, stale_quote_count:evaluated.filter(h=>h.quote_status==='stale'||h.quote_status==='legacy'||h.quote_refresh_status==='error').length,
    fx, stock_estimated:stockEstimated, crypto_estimated:cryptoEstimated,
    cash: Math.round(cash),
    realEstate: Math.round(realEstate),
    crypto: Math.round(cryptoTotal),
    stock: Math.round(stockTotal),
    // Use the same evaluated holdings and displayed KRW total as the existing chart.
    stockDomestic: Math.round(domesticStockTotal),
    stockOverseas: Math.round(stockTotal)-Math.round(domesticStockTotal),
    stock_domestic_estimated: domesticStockEstimated,
    stock_overseas_estimated: overseasStockEstimated,
    insurance: Math.round(insurance),
    total: Math.round(total),
    baseline_date: baseline ? baseline.snapshot_date : null,
    changes: {
      cash: fxEst?uncertain:cashChange,
      realEstate: fxEst?uncertain:realEstateChange,
      crypto: cryptoEstimated?uncertain:cryptoChange,
      stock: stockEstimated?uncertain:stockChange,
      insurance: fxEst?uncertain:insuranceChange,
      total: valuationEstimated?uncertain:totalChange,
    },
  });
});

module.exports = router;
