const { db } = require('../db');
const { snapshotNetWorth } = require('./priceRefreshService');
const { problem } = require('./tradeIntegrity');
const eq = (a, b) => Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(a), Math.abs(b));
const rateKnown = (v) => Number.isFinite(v) && v > 0;
function replay(txs, currency) {
  let quantity = 0,
    avgPrice = 0,
    avgFx = null;
  const sales = new Map();
  for (const t of txs) {
    if (!Number.isFinite(t.quantity) || !Number.isFinite(t.price) || t.quantity <= 0 || t.price < 0)
      throw problem('LEDGER_MISMATCH');
    if (t.trade_type === 'buy') {
      const oldCost = quantity * avgPrice,
        newCost = t.quantity * t.price,
        total = oldCost + newCost;
      avgFx =
        currency === 'USD' &&
        total > 0 &&
        (oldCost === 0 || rateKnown(avgFx)) &&
        (newCost === 0 || rateKnown(t.fx_rate))
          ? (oldCost * (avgFx || 0) + newCost * (t.fx_rate || 0)) / total
          : null;
      avgPrice = total / (quantity + t.quantity);
      quantity += t.quantity;
    } else if (t.trade_type === 'sell') {
      if (t.quantity > quantity + 1e-7) throw problem('NEGATIVE_QUANTITY');
      sales.set(t.id, {
        native: (t.price - avgPrice) * t.quantity,
        fx: t.fx_rate,
        date: t.trade_date,
        pnl: t.realized_pnl,
      });
      quantity = Math.max(0, quantity - t.quantity);
    } else throw problem('LEDGER_MISMATCH');
  }
  return { quantity, avgPrice, avgFx, sales };
}
function ledgerRows(id, user) {
  return db
    .prepare(
      'SELECT * FROM transactions WHERE holding_id = ? AND user_id = ? ORDER BY trade_date ASC,id ASC'
    )
    .all(id, user);
}
function beforeLedger(id, user) {
  const h = db.prepare('SELECT * FROM holdings WHERE id=? AND user_id=?').get(id, user);
  if (!h) throw problem('LEDGER_MISMATCH');
  let prior;
  try {
    prior = replay(ledgerRows(id, user), h.currency);
  } catch {
    throw problem('LEDGER_MISMATCH');
  }
  if (!eq(prior.quantity, h.quantity) || (h.quantity > 1e-7 && !eq(prior.avgPrice, h.avg_price)))
    throw problem('LEDGER_MISMATCH');
  return { h, prior };
}
function recalcHolding(id, user, context) {
  const { h, prior } = context;
  const after = replay(ledgerRows(id, user), h.currency);
  for (const [id, sale] of after.sales) {
    const old = prior.sales.get(id);
    if (old && eq(old.native, sale.native) && old.fx === sale.fx && old.date === sale.date)
      continue;
    let pnl;
    if (h.currency === 'KRW') pnl = Math.round(sale.native);
    else if (h.currency === 'USD' && rateKnown(sale.fx)) pnl = Math.round(sale.native * sale.fx);
    else if (sale.pnl !== null) throw problem('MISSING_HISTORICAL_FX');
    else pnl = null;
    db.prepare('UPDATE transactions SET realized_pnl=? WHERE id=? AND user_id=?').run(
      pnl,
      id,
      user
    );
  }
  const unchanged = eq(h.quantity, after.quantity) && eq(h.avg_price, after.avgPrice);
  const basis =
    h.currency === 'USD'
      ? rateKnown(after.avgFx)
        ? after.avgFx
        : unchanged
          ? h.purchase_fx_rate
          : null
      : null;
  db.prepare(
    "UPDATE holdings SET quantity=?,avg_price=?,purchase_fx_rate=?,updated_at=datetime('now') WHERE id=? AND user_id=?"
  ).run(after.quantity, after.quantity === 0 ? h.avg_price : after.avgPrice, basis, id, user);
  snapshotNetWorth(user);
}
module.exports = { replay, beforeLedger, recalcHolding };
