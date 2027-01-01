function isDateOnly(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
function validatePortfolioDates(req, res, next) {
  if (!['POST', 'PUT', 'PATCH'].includes(req.method)) return next();
  const b = req.body || {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  if (
    (has('purchase_date') &&
      b.purchase_date != null &&
      b.purchase_date !== '' &&
      !isDateOnly(b.purchase_date)) ||
    (has('trade_date') && !isDateOnly(b.trade_date))
  )
    return res.status(400).json({ error: '날짜는 올바른 YYYY-MM-DD 형식이어야 합니다.' });
  next();
}
module.exports = { isDateOnly, validatePortfolioDates };
