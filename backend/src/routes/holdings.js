const express = require('express');
const router = express.Router();
const { db } = require('../db');
const { toKRW } = require('../config');
const { getCachedUsdKrwRate } = require('../services/exchangeRateService');
const { refreshAllPrices, snapshotNetWorth } = require('../services/priceRefreshService');
const { requireAuth } = require('../middleware/requireAuth');
const { resolveOwner } = require('../middleware/resolveOwner');
const {
  problem,
  parseTrade,
  tradeRate,
  fail,
  withMutation,
} = require('../services/tradeIntegrity');

const { validatePortfolioDates } = require('../middleware/validatePortfolioDates');
router.use(requireAuth, resolveOwner, validatePortfolioDates);

function getHoldingsWithCurrent(userId, filters = {}) {
  const { assetType, market, institution } = filters;

  const conditions = ['user_id = ?'];
  const params = [userId];

  if (assetType) {
    conditions.push('asset_type = ?');
    params.push(assetType);
  } else if (market && market !== 'all') {
    conditions.push('asset_type = ?');
    params.push(market);
  }

  if (institution && institution !== 'all') {
    conditions.push('institution = ?');
    params.push(institution);
  }

  const holdings = db
    .prepare(`SELECT * FROM holdings WHERE ${conditions.join(' AND ')}`)
    .all(...params);

  return holdings.map((h) => {
    const latest = db
      .prepare(
        `SELECT close_price, date FROM price_history
         WHERE symbol = ? AND asset_type = ?
         ORDER BY date DESC LIMIT 1`
      )
      .get(h.symbol, h.asset_type);

    const currentPrice = latest ? latest.close_price : h.avg_price;
    const costTotal = h.avg_price * h.quantity;
    const currentTotal = currentPrice * h.quantity;
    const profit = currentTotal - costTotal;
    const profitRate = costTotal > 0 ? (profit / costTotal) * 100 : 0;

    // 현재 평가금액: 지금(실시간) 환율로 환산
    const currentTotalKRW = toKRW(currentTotal, h.currency);
    // 매수 원가: 매수 시점에 저장해둔 환율로 환산 (없으면 현재 환율로 대체)
    const costTotalKRW =
      h.currency === 'USD'
        ? costTotal * (h.purchase_fx_rate || getCachedUsdKrwRate())
        : toKRW(costTotal, h.currency);

    return {
      id: h.id,
      symbol: h.symbol,
      name: h.name,
      asset_type: h.asset_type,
      sector: h.sector,
      institution: h.institution,
      exchange: h.exchange,
      purchase_date: h.purchase_date,
      purchase_fx_rate: h.purchase_fx_rate,
      cost_fx_estimated: h.currency === 'USD' && !h.purchase_fx_rate,
      currency: h.currency,
      quantity: h.quantity,
      avg_price: h.avg_price,
      current_price: currentPrice,
      last_price_date: latest ? latest.date : null,
      cost_total: Math.round(costTotal),
      current_total: Math.round(currentTotal),
      current_total_krw: Math.round(currentTotalKRW),
      cost_total_krw: Math.round(costTotalKRW),
      profit: Math.round(profit),
      profit_krw: Math.round(currentTotalKRW - costTotalKRW),
      profit_rate: Number(profitRate.toFixed(2)),
    };
  });
}

// GET /api/holdings?type=domestic_stock|overseas_stock|crypto&institution=한국투자증권
router.get('/', (req, res) => {
  const { type, institution } = req.query;
  res.json(getHoldingsWithCurrent(req.ownerId, { assetType: type, institution }));
});

// POST /api/holdings - 종목 추가 (같은 종목 + 같은 증권사면 합산, 증권사가 다르면 별도 행)
router.post('/', (req, res) => {
  try {
    const {
      symbol,
      name,
      asset_type,
      sector,
      institution,
      exchange,
      purchase_date,
      quantity,
      avg_price,
      currency,
      fx_rate,
    } = req.body;
    if (
      typeof symbol !== 'string' ||
      !symbol.trim() ||
      !/^[-A-Z0-9.]{1,24}$/i.test(symbol.trim()) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 120 ||
      !['domestic_stock', 'overseas_stock', 'crypto'].includes(asset_type)
    )
      throw problem('INVALID_TRADE', 400);
    const cur = String(currency || (asset_type === 'overseas_stock' ? 'USD' : 'KRW'))
      .trim()
      .toUpperCase();
    if (cur !== (asset_type === 'overseas_stock' ? 'USD' : 'KRW'))
      throw problem('INVALID_CURRENCY', 400);
    const trade = parseTrade(
      quantity,
      avg_price,
      purchase_date || new Date().toISOString().slice(0, 10)
    );
    const qty = trade.quantity,
      price = trade.price,
      date = trade.trade_date,
      rate = tradeRate(cur, date, fx_rate),
      user = req.ownerId,
      code = symbol.trim().toUpperCase(),
      broker = institution || null;
    const out = withMutation(req, 'holding-buy', () => {
      const existing = db
        .prepare(
          'SELECT * FROM holdings WHERE user_id=? AND symbol=? AND asset_type=? AND institution IS ?'
        )
        .get(user, code, asset_type, broker);
      let id,
        merged = false,
        newQty = qty,
        newAvg = price;
      if (existing) {
        if (existing.currency !== cur) throw problem('INVALID_CURRENCY', 400);
        merged = true;
        id = existing.id;
        const last = db
          .prepare(
            'SELECT MAX(trade_date) AS last FROM transactions WHERE holding_id=? AND user_id=?'
          )
          .get(id, user).last;
        if (last && date < last) throw problem('BACKDATED_TRADE');
        const oldCost = existing.quantity * existing.avg_price,
          addCost = qty * price,
          total = oldCost + addCost;
        newQty = existing.quantity + qty;
        newAvg = total / newQty;
        if (!Number.isFinite(total) || !Number.isFinite(newQty) || !Number.isFinite(newAvg))
          throw problem('INVALID_TRADE', 400);
        let basis = null;
        if (
          cur === 'USD' &&
          total > 0 &&
          (oldCost === 0 || existing.purchase_fx_rate > 0) &&
          (addCost === 0 || rate > 0)
        )
          basis = (oldCost * (existing.purchase_fx_rate || 0) + addCost * (rate || 0)) / total;
        db.prepare(
          "UPDATE holdings SET quantity=?,avg_price=?,purchase_fx_rate=?,sector=COALESCE(sector,?),exchange=COALESCE(exchange,?),purchase_date=COALESCE(purchase_date,?),updated_at=datetime('now') WHERE id=? AND user_id=?"
        ).run(newQty, newAvg, basis, sector || null, exchange || null, date, id, user);
      } else {
        id = db
          .prepare(
            'INSERT INTO holdings (user_id,symbol,name,asset_type,sector,institution,exchange,purchase_date,purchase_fx_rate,quantity,avg_price,currency) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)'
          )
          .run(
            user,
            code,
            name.trim(),
            asset_type,
            sector || null,
            broker,
            exchange || null,
            date,
            cur === 'USD' ? rate : null,
            qty,
            price,
            cur
          ).lastInsertRowid;
      }
      db.prepare(
        "INSERT INTO transactions (user_id,symbol,asset_type,trade_type,quantity,price,trade_date,holding_id,fx_rate) VALUES (?,?,?,'buy',?,?,?,?,?)"
      ).run(user, code, asset_type, qty, price, date, id, rate);
      snapshotNetWorth(user);
      return { id, merged, quantity: newQty, avg_price: Number(newAvg.toFixed(6)) };
    });
    return res.status(out.merged ? 200 : 201).json(out);
  } catch (err) {
    return fail(res, err);
  }
});

// PUT /api/holdings/:id - 종목 수정
router.put('/:id', (req, res) => {
  try {
    const { name, sector, institution, exchange, purchase_date, quantity, avg_price, currency } =
      req.body;
    const qty = Number(quantity),
      price = Number(avg_price),
      cur = String(currency || '')
        .trim()
        .toUpperCase();
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 120 ||
      quantity == null ||
      avg_price == null ||
      String(quantity).trim() === '' ||
      String(avg_price).trim() === '' ||
      !Number.isFinite(qty) ||
      !Number.isFinite(price) ||
      !Number.isFinite(qty * price) ||
      qty < 0 ||
      price < 0 ||
      !['KRW', 'USD'].includes(cur)
    )
      throw problem('INVALID_TRADE', 400);
    if (purchase_date) parseTrade(1, 0, purchase_date);
    db.transaction(() => {
      const h = db
        .prepare('SELECT * FROM holdings WHERE id=? AND user_id=?')
        .get(req.params.id, req.ownerId);
      if (!h) throw problem('HOLDING_NOT_FOUND', 404);
      if (cur !== (h.asset_type === 'overseas_stock' ? 'USD' : 'KRW'))
        throw problem('INVALID_CURRENCY', 400);
      const changed = qty !== h.quantity || price !== h.avg_price || cur !== h.currency;
      if (
        changed &&
        db
          .prepare('SELECT 1 FROM transactions WHERE holding_id=? AND user_id=? LIMIT 1')
          .get(h.id, req.ownerId)
      )
        throw problem('LEDGER_MISMATCH');
      db.prepare(
        "UPDATE holdings SET name=?,sector=?,institution=?,exchange=?,purchase_date=?,quantity=?,avg_price=?,currency=?,purchase_fx_rate=?,updated_at=datetime('now') WHERE id=? AND user_id=?"
      ).run(
        name.trim(),
        sector || null,
        institution || null,
        exchange || null,
        purchase_date || null,
        qty,
        price,
        cur,
        changed ? null : h.purchase_fx_rate,
        h.id,
        req.ownerId
      );
      snapshotNetWorth(req.ownerId);
    })();
    return res.json({ updated: true });
  } catch (err) {
    return fail(res, err);
  }
});
router.delete('/:id', (req, res) => {
  try {
    db.transaction(() => {
      const h = db
        .prepare('SELECT id FROM holdings WHERE id=? AND user_id=?')
        .get(req.params.id, req.ownerId);
      if (!h) throw problem('HOLDING_NOT_FOUND', 404);
      db.prepare('UPDATE transactions SET holding_id=NULL WHERE holding_id=? AND user_id=?').run(
        h.id,
        req.ownerId
      );
      db.prepare('DELETE FROM holdings WHERE id=? AND user_id=?').run(h.id, req.ownerId);
      snapshotNetWorth(req.ownerId);
    })();
    return res.json({ deleted: true });
  } catch (err) {
    return fail(res, err);
  }
});

// POST /api/holdings/refresh-prices - 한국투자증권(주식) + Upbit(코인) 실시간 시세 갱신 + 내 자산 스냅샷 갱신
router.post('/refresh-prices', async (req, res) => {
  const result = await refreshAllPrices(req.ownerId);
  snapshotNetWorth(req.ownerId);
  res.json(result);
});

// GET /api/holdings/institutions - 주식 보유 증권사 목록 (필터 드롭다운용, 내 것만)
router.get('/institutions', (req, res) => {
  const rows = db
    .prepare(
      `SELECT DISTINCT institution FROM holdings
       WHERE user_id = ? AND institution IS NOT NULL AND asset_type IN ('domestic_stock', 'overseas_stock')
       ORDER BY institution`
    )
    .all(req.ownerId);
  res.json(rows.map((r) => r.institution));
});

// GET /api/holdings/sector-breakdown?market=all|domestic_stock|overseas_stock&institution=...
router.get('/sector-breakdown', (req, res) => {
  const { market, institution } = req.query;
  let stocks;
  if (market && market !== 'all') {
    stocks = getHoldingsWithCurrent(req.ownerId, { assetType: market, institution });
  } else {
    stocks = [
      ...getHoldingsWithCurrent(req.ownerId, { assetType: 'domestic_stock', institution }),
      ...getHoldingsWithCurrent(req.ownerId, { assetType: 'overseas_stock', institution }),
    ];
  }

  const bySector = {};
  stocks.forEach((s) => {
    const key = s.sector || '미분류';
    bySector[key] = (bySector[key] || 0) + s.current_total_krw;
  });

  const total = Object.values(bySector).reduce((sum, v) => sum + v, 0);

  const result = Object.entries(bySector).map(([sector, value]) => ({
    sector,
    value: Math.round(value),
    ratio: total > 0 ? Number(((value / total) * 100).toFixed(1)) : 0,
  }));

  res.json(result);
});

// GET /api/holdings/stock-summary?market=all|domestic_stock|overseas_stock&institution=...
router.get('/stock-summary', (req, res) => {
  const { market, institution } = req.query;
  let stocks;
  if (market && market !== 'all') {
    stocks = getHoldingsWithCurrent(req.ownerId, { assetType: market, institution });
  } else {
    stocks = [
      ...getHoldingsWithCurrent(req.ownerId, { assetType: 'domestic_stock', institution }),
      ...getHoldingsWithCurrent(req.ownerId, { assetType: 'overseas_stock', institution }),
    ];
  }

  const currentTotal = stocks.reduce((sum, s) => sum + s.current_total_krw, 0);
  const costTotal = stocks.reduce((sum, s) => sum + s.cost_total_krw, 0);
  const profit = currentTotal - costTotal;
  const profitRate = costTotal > 0 ? (profit / costTotal) * 100 : 0;

  res.json({
    currency: 'KRW',
    current_total: Math.round(currentTotal),
    profit: Math.round(profit),
    profit_rate: Number(profitRate.toFixed(1)),
  });
});

// GET /api/holdings/realized-pnl?year=2026&market=all|domestic_stock|overseas_stock
router.get('/realized-pnl', (req, res) => {
  const year = req.query.year || new Date().getFullYear().toString();
  const { market } = req.query;

  let query = `SELECT COALESCE(SUM(realized_pnl), 0) AS total, SUM(CASE WHEN realized_pnl IS NULL THEN 1 ELSE 0 END) AS unresolved_count
     FROM transactions
     WHERE user_id = ? AND trade_type = 'sell' AND strftime('%Y', trade_date) = ?`;
  const params = [req.ownerId, year];

  if (market && market !== 'all') {
    query += ' AND asset_type = ?';
    params.push(market);
  }

  const row = db.prepare(query).get(...params);

  res.json({
    year,
    realized_pnl: Math.round(row.total),
    unresolved_count: row.unresolved_count || 0,
  });
});

// GET /api/holdings/:symbol/price-history?assetType=domestic_stock&days=180 (시세는 공용 데이터)
router.get('/:symbol/price-history', (req, res) => {
  const { symbol } = req.params;
  const { assetType, days } = req.query;
  const limitDays = parseInt(days, 10) || 180;

  if (!assetType) {
    return res.status(400).json({ error: 'assetType 쿼리 파라미터가 필요합니다.' });
  }

  const rows = db
    .prepare(
      `SELECT date, close_price, volume FROM price_history
       WHERE symbol = ? AND asset_type = ? AND date >= date('now', ?)
       ORDER BY date ASC`
    )
    .all(symbol, assetType, `-${limitDays} days`);

  res.json(rows);
});

module.exports = router;
