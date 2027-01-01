const express = require('express');
const router = express.Router();
const { db } = require('../db');
const { snapshotNetWorth } = require('../services/priceRefreshService');
const { requireAuth } = require('../middleware/requireAuth');
const { resolveOwner } = require('../middleware/resolveOwner');

router.use(requireAuth, resolveOwner);
router.use((req, res, next) => {
  if (['POST', 'PUT'].includes(req.method)) {
    const b = req.body || {};
    const c = String(b.currency || 'KRW')
      .trim()
      .toUpperCase();
    if (
      !['KRW', 'USD'].includes(c) ||
      typeof b.item_name !== 'string' ||
      !b.item_name.trim() ||
      b.item_name.length > 120 ||
      b.balance == null ||
      String(b.balance).trim() === '' ||
      !Number.isFinite(Number(b.balance))
    )
      return res.status(400).json({ error: '통화(KRW/USD), 이름, 잔액을 확인해주세요.' });
    b.currency = c;
    b.balance = Number(b.balance);
  }
  next();
});

// GET /api/real-estate
router.get('/', (req, res) => {
  const rows = db
    .prepare('SELECT * FROM real_estates WHERE user_id = ? ORDER BY balance DESC')
    .all(req.ownerId);
  res.json(rows);
});

// POST /api/real-estate
const { withMutation, problem, fail } = require('../services/tradeIntegrity');
router.post('/', (req, res) => {
  try {
    const b = req.body;
    const result = withMutation(req, 'real_estates-add', () => {
      const out = db
        .prepare('INSERT INTO real_estates (user_id,item_name,currency,balance) VALUES (?,?,?,?)')
        .run(req.ownerId, b.item_name.trim(), b.currency, b.balance);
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
    db.transaction(() => {
      const result = db
        .prepare(
          "UPDATE real_estates SET item_name=?,currency=?,balance=?,updated_at=datetime('now') WHERE id=? AND user_id=?"
        )
        .run(b.item_name.trim(), b.currency, b.balance, req.params.id, req.ownerId);
      if (!result.changes) throw problem('HOLDING_NOT_FOUND', 404);
      snapshotNetWorth(req.ownerId);
    })();
    res.json({ updated: true });
  } catch (e) {
    return fail(res, e);
  }
});
router.delete('/:id', (req, res) => {
  try {
    db.transaction(() => {
      const result = db
        .prepare('DELETE FROM real_estates WHERE id=? AND user_id=?')
        .run(req.params.id, req.ownerId);
      if (!result.changes) throw problem('HOLDING_NOT_FOUND', 404);
      snapshotNetWorth(req.ownerId);
    })();
    res.json({ deleted: true });
  } catch (e) {
    return fail(res, e);
  }
});
module.exports = router;
