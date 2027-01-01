const express = require('express');
const router = express.Router();
const { db } = require('../db');
const { kstDay }=require('../services/cashMovement');
const { requireAuth } = require('../middleware/requireAuth');
const { resolveOwner } = require('../middleware/resolveOwner');

router.use(requireAuth, resolveOwner);

// GET /api/net-worth-history?days=365
router.get('/', (req, res) => {
  const input=typeof req.query.days==='string'&&/^\d+$/.test(req.query.days)?Number(req.query.days):365;
  const days=Number.isSafeInteger(input)?Math.max(1,Math.min(36500,input)):365;
  const today=kstDay();
  const from=new Date(Date.parse(today+'T00:00:00Z')-(days-1)*86400000).toISOString().slice(0,10);
  res.set('Cache-Control','no-store');
  res.set('X-Portfolio-As-Of',today);
  const rows = db
    .prepare(
      `SELECT snapshot_date, cash_total, real_estate_total, crypto_total, stock_total, insurance_total, total
       FROM net_worth_snapshots
       WHERE user_id = ? AND snapshot_date >= ? AND snapshot_date <= ?
       ORDER BY snapshot_date ASC`
    )
    .all(req.ownerId,from,today);

  // Historical entries remain exactly as recorded. Current valuation comes separately from /summary.
  res.json(rows.map(r=>({...r,source:'recorded',valuation_basis:'recorded_unverified'})));
});

module.exports = router;
