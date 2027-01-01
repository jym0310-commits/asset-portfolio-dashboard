const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/requireAuth');
const { getDomesticIndex, getOverseasPrice } = require('../services/kisApi');
const { getTickerPrices } = require('../services/upbitApi');
const { refreshExchangeRate } = require('../services/exchangeRateService');

const { searchSymbols } = require('../services/symbolCatalog');

router.use(requireAuth);

router.get('/symbols', async (req,res) => {
  const q=typeof req.query.q==='string'?req.query.q.trim():'';
  const type=req.query.type||'all';
  if(!['all','domestic_stock','overseas_stock','crypto'].includes(type)||q.length>60) return res.status(400).json({error:'Invalid search'});
  if(!q) return res.json({items:[],partial:false});
  try {res.set('Cache-Control','no-store');res.json(await searchSymbols(q,type));}
  catch {res.status(503).json({error:'Symbol lookup temporarily unavailable'});}
});



router.get('/overview', async (req, res) => {
  const result = {};

  try {
    const kospi = await getDomesticIndex('0001');
    result.kospi = { ...kospi, status: 'ok' };
  } catch (err) {
    result.kospi = { status: 'error', error: err.message };
  }

  try {
    // 나스닥 종합지수 자체는 무료로 안정적인 조회처가 마땅치 않아서,
    // 이미 검증된 한국투자증권 해외주식 API로 나스닥100을 대표하는 QQQ ETF 가격을 대신 보여줍니다.
    const price = await getOverseasPrice('QQQ', 'NAS');
    result.nasdaq = { price, status: 'ok' };
  } catch (err) {
    result.nasdaq = { status: 'error', error: err.message };
  }

  try {
    const fx=await refreshExchangeRate();
    result.usdKrw={...fx,price:fx.rate,fx_status:fx.status,status:fx.status==='estimated'?'error':'ok'};
  } catch (err) {
    result.usdKrw = { status: 'error', error: err.message };
  }

  try {
    const priceMap = await getTickerPrices(['KRW-BTC']);
    const price = priceMap['KRW-BTC'];
    if (price) {
      result.bitcoin = { price, status: 'ok' };
    } else {
      result.bitcoin = { status: 'error', error: 'Upbit 응답에 시세가 없습니다.' };
    }
  } catch (err) {
    result.bitcoin = { status: 'error', error: err.message };
  }

  res.json(result);
});

module.exports = router;