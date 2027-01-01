const { db } = require('../db');
const readOnlyMethod = (m) => m === 'GET' || m === 'HEAD';
function resolveOwner(req, res, next) {
  const header = req.get('X-Portfolio-Owner');
  const query =
    readOnlyMethod(req.method) && req.baseUrl === '/api/export' ? req.query.ownerId : undefined;
  const raw = header ?? query;
  if (
    (header !== undefined && query !== undefined && String(header) !== String(query)) ||
    typeof raw !== 'string' ||
    !/^\d+$/.test(raw) ||
    Number(raw) < 1 ||
    !Number.isSafeInteger(Number(raw))
  )
    return res
      .status(400)
      .json({ code: 'PORTFOLIO_CONTEXT_REQUIRED', error: '포트폴리오를 다시 선택해주세요.' });
  const id = Number(raw),
    me = Number(req.session.userId);
  if (id === me) {
    req.ownerId = me;
    req.portfolioPermission = 'edit';
    return next();
  }
  const share = db
    .prepare(
      'SELECT permission FROM portfolio_shares WHERE owner_user_id=? AND shared_with_user_id=?'
    )
    .get(id, me);
  if (!share || !['edit', 'view'].includes(share.permission))
    return res
      .status(403)
      .json({
        code: 'PORTFOLIO_PERMISSION_REVOKED',
        error: '이 포트폴리오에 접근할 권한이 없습니다.',
      });
  if (share.permission !== 'edit' && !readOnlyMethod(req.method))
    return res
      .status(403)
      .json({ code: 'PORTFOLIO_READ_ONLY', error: '읽기 전용 포트폴리오입니다.' });
  req.ownerId = id;
  req.portfolioPermission = share.permission;
  next();
}
module.exports = { resolveOwner };
