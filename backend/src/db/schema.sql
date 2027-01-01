-- 사용자 계정
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  auth_kind TEXT NOT NULL DEFAULT 'email', -- email or social
  display_name TEXT,
  terms_agreed_at TEXT,             -- 필수 약관(이용약관/개인정보 수집이용) 동의 시각
  reset_token_hash TEXT,            -- 비밀번호 재설정 토큰의 해시값 (원문은 저장 안 함)
  reset_token_expires TEXT,         -- 재설정 토큰 만료 시각
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 포트폴리오 공유 관계: owner_user_id(원 소유자)의 데이터를 shared_with_user_id가 보고 수정할 수 있게 허용
CREATE TABLE IF NOT EXISTS portfolio_shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shared_with_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL DEFAULT 'edit' CHECK (permission IN ('edit', 'view')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(owner_user_id, shared_with_user_id)
);

-- 현금 계좌
CREATE TABLE IF NOT EXISTS cash_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_name TEXT NOT NULL,
  institution TEXT,
  currency TEXT NOT NULL DEFAULT 'KRW',
  balance REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 부동산
CREATE TABLE IF NOT EXISTS real_estates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'KRW',
  balance REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 보험
CREATE TABLE IF NOT EXISTS insurances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'KRW',
  balance REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 보유 종목 (주식 + 코인)
CREATE TABLE IF NOT EXISTS holdings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  asset_type TEXT NOT NULL CHECK (asset_type IN ('domestic_stock', 'overseas_stock', 'crypto')),
  sector TEXT,
  institution TEXT,
  exchange TEXT,
  purchase_date TEXT,
  purchase_fx_rate REAL,
  quantity REAL NOT NULL DEFAULT 0,
  avg_price REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'KRW',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, symbol, asset_type, institution)
);

-- 일별 시세 히스토리 (시장 공통 정보라 사용자별로 나누지 않음)
CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  asset_type TEXT NOT NULL CHECK (asset_type IN ('domestic_stock', 'overseas_stock', 'crypto')),
  date TEXT NOT NULL,
  close_price REAL NOT NULL,
  volume REAL,
  UNIQUE(symbol, asset_type, date)
);

-- 매수/매도 거래내역 (실현손익 계산용)
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  asset_type TEXT NOT NULL CHECK (asset_type IN ('domestic_stock', 'overseas_stock', 'crypto')),
  trade_type TEXT NOT NULL CHECK (trade_type IN ('buy', 'sell')),
  quantity REAL NOT NULL,
  price REAL NOT NULL,
  fx_rate REAL,
  realized_pnl REAL,
  trade_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  holding_id INTEGER REFERENCES holdings(id) ON DELETE SET NULL
);

-- 일별 총자산 스냅샷 (자산 성장 추이 차트용, 사용자별로 하루에 하나씩)
CREATE TABLE IF NOT EXISTS net_worth_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  snapshot_date TEXT NOT NULL,
  cash_total REAL NOT NULL DEFAULT 0,
  real_estate_total REAL NOT NULL DEFAULT 0,
  crypto_total REAL NOT NULL DEFAULT 0,
  stock_total REAL NOT NULL DEFAULT 0,
  insurance_total REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  UNIQUE(user_id, snapshot_date)
);

-- 연도별 재무 목표 (총자산 목표금액)
CREATE TABLE IF NOT EXISTS financial_goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  target_amount REAL NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, year)
);

CREATE INDEX IF NOT EXISTS idx_price_history_symbol_date ON price_history(symbol, date);
CREATE INDEX IF NOT EXISTS idx_transactions_symbol ON transactions(symbol);
CREATE INDEX IF NOT EXISTS idx_cash_accounts_user ON cash_accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_real_estates_user ON real_estates(user_id);
CREATE INDEX IF NOT EXISTS idx_insurances_user ON insurances(user_id);
CREATE INDEX IF NOT EXISTS idx_holdings_user ON holdings(user_id);
CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_net_worth_snapshots_user ON net_worth_snapshots(user_id);
CREATE INDEX IF NOT EXISTS idx_portfolio_shares_shared_with ON portfolio_shares(shared_with_user_id);
CREATE INDEX IF NOT EXISTS idx_financial_goals_user ON financial_goals(user_id);
CREATE TABLE IF NOT EXISTS oauth_identities (provider TEXT NOT NULL CHECK(provider IN ('google','kakao')), subject_hash TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, linked_at TEXT NOT NULL DEFAULT(datetime('now')), PRIMARY KEY(provider, subject_hash), UNIQUE(provider,user_id));
CREATE TABLE IF NOT EXISTS oauth_attempts (state_hash TEXT PRIMARY KEY, session_hash TEXT NOT NULL, provider TEXT NOT NULL, mode TEXT NOT NULL, user_id INTEGER, verifier TEXT NOT NULL, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_oauth_attempts_expires ON oauth_attempts(expires_at);

CREATE TABLE IF NOT EXISTS portfolio_mutations (actor_id INTEGER NOT NULL,owner_id INTEGER NOT NULL,request_id TEXT NOT NULL,operation TEXT NOT NULL,payload_hash TEXT NOT NULL,result_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT(datetime('now')),PRIMARY KEY(actor_id,owner_id,request_id));


-- 부채: 사용자가 확인한 KRW 기준 기록. 기존 자산/거래/스냅샷을 소급 변경하지 않습니다.
CREATE TABLE IF NOT EXISTS liabilities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_liabilities_user ON liabilities(user_id);

-- 동일 날짜 정정도 새 행으로 기록. 해당 날짜 이전/당일 중 최신 입력을 사용합니다.
CREATE TABLE IF NOT EXISTS liability_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  liability_id INTEGER NOT NULL REFERENCES liabilities(id) ON DELETE CASCADE,
  as_of TEXT NOT NULL,
  principal_krw INTEGER CHECK(principal_krw IS NULL OR (typeof(principal_krw)='integer' AND principal_krw>=0)),
  balance_krw INTEGER NOT NULL CHECK(typeof(balance_krw)='integer' AND balance_krw>=0),
  monthly_payment_krw INTEGER CHECK(monthly_payment_krw IS NULL OR (typeof(monthly_payment_krw)='integer' AND monthly_payment_krw>=0)),
  already_in_assets INTEGER NOT NULL CHECK(already_in_assets IN (0,1)),
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_liability_observations_date ON liability_observations(liability_id,as_of,id);

-- 결산 분류 금액은 사용자가 확인한 수치만 입력. NULL은 미확인, 0은 확인된 0원.
-- 마감 후 사용한 기초/기말 수치와 잔차를 저장하여 이후 현재 시세나 입력 정정의 영향을 차단합니다.
CREATE TABLE IF NOT EXISTS monthly_reconciliations (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','closed')),
  contribution_krw INTEGER,
  investment_return_krw INTEGER,
  fx_krw INTEGER,
  adjustment_krw INTEGER,
  manual_opening_net_assets_krw INTEGER,
  manual_closing_net_assets_krw INTEGER,
  manual_confirmed_at TEXT,
  opening_as_of TEXT,
  opening_net_assets_krw INTEGER,
  opening_source TEXT,
  closing_as_of TEXT,
  closing_net_assets_krw INTEGER,
  closing_source TEXT,
  change_krw INTEGER,
  unclassified_krw INTEGER,
  close_warnings_json TEXT,
  closed_at TEXT,
  closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(user_id,month),
  CHECK(status='draft' OR (
    opening_as_of IS NOT NULL AND closing_as_of IS NOT NULL AND opening_net_assets_krw IS NOT NULL
    AND closing_net_assets_krw IS NOT NULL AND opening_source IS NOT NULL AND closing_source IS NOT NULL
    AND change_krw IS NOT NULL AND unclassified_krw IS NOT NULL AND closed_at IS NOT NULL
    AND change_krw=closing_net_assets_krw-opening_net_assets_krw
    AND unclassified_krw=change_krw-COALESCE(contribution_krw,0)-COALESCE(investment_return_krw,0)-COALESCE(fx_krw,0)-COALESCE(adjustment_krw,0)
  ))
);

-- 실시간 가격·환율 표시 품질 메타데이터 (원래 시세 기록은 그대로 유지).
CREATE TABLE IF NOT EXISTS quote_observations (
  symbol TEXT NOT NULL, asset_type TEXT NOT NULL, date TEXT NOT NULL, fetched_at TEXT NOT NULL,
  source TEXT NOT NULL, observed_at TEXT, PRIMARY KEY(symbol,asset_type,date)
);
CREATE TABLE IF NOT EXISTS quote_refresh_attempts (
  symbol TEXT NOT NULL, asset_type TEXT NOT NULL, attempted_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('ok','error')), PRIMARY KEY(symbol,asset_type)
);

-- Forward-only detailed daily valuation; never backfill past asset composition.
CREATE TABLE IF NOT EXISTS portfolio_valuation_details (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 date TEXT NOT NULL,
 captured_at TEXT NOT NULL,
 payload_json TEXT NOT NULL,
 PRIMARY KEY(user_id,date)
);
-- Track ledger changes from this migration onward. Historical edits invalidate attribution.
CREATE TABLE IF NOT EXISTS portfolio_attribution_events(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('trade_insert','trade_update','trade_delete','holding_manual')),
 transaction_id INTEGER, old_date TEXT, new_date TEXT
);
CREATE INDEX IF NOT EXISTS idx_attribution_events_user ON portfolio_attribution_events(user_id,id);
-- The frozen attribution/allocations of new closed months; old closures remain untouched.
CREATE TABLE IF NOT EXISTS monthly_automatic_closures (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 month TEXT NOT NULL,
 payload_json TEXT NOT NULL,
 PRIMARY KEY(user_id,month)
);

-- Optional book-entry trade settlement. No retroactive migration of existing transactions.
CREATE TABLE IF NOT EXISTS trade_cash_links (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE RESTRICT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES cash_accounts(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL CHECK(currency IN ('KRW','USD')),
  settlement_delta REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  updated_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_trade_cash_links_account ON trade_cash_links(user_id,account_id);
CREATE TABLE IF NOT EXISTS trade_cash_settlement_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id INTEGER NOT NULL,
  transaction_id INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  currency TEXT NOT NULL CHECK(currency IN ('KRW','USD')),
  operation TEXT NOT NULL CHECK(operation IN ('create','edit','delete')),
  old_delta REAL NOT NULL,
  new_delta REAL NOT NULL,
  applied_delta REAL NOT NULL,
  cash_movement_id INTEGER,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trade_cash_events_tx ON trade_cash_settlement_events(user_id,transaction_id);
