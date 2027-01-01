const {db}=require('../db');
const {getFxStatus}=require('./exchangeRateService');
const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'});
function kstDay(now=Date.now()){
  const p=Object.fromEntries(day.formatToParts(new Date(now)).map(x=>[x.type,x.value]));
  return p.year+'-'+p.month+'-'+p.day;
}
function ensureCashMovement(){
  db.exec(`CREATE TABLE IF NOT EXISTS cash_balance_movements(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor_id INTEGER NOT NULL,
    account_id INTEGER NOT NULL,
    operation TEXT NOT NULL CHECK(operation IN ('create','edit','delete','delta')),
    classification TEXT NOT NULL CHECK(classification IN ('unclassified','external','transfer','correction')),
    recorded_at TEXT NOT NULL,
    recorded_kst_date TEXT NOT NULL,
    before_currency TEXT,before_balance REAL,
    after_currency TEXT,after_balance REAL,
    delta_currency TEXT,delta_amount REAL,
    delta_krw INTEGER,conversion_fx_rate REAL,conversion_fx_source TEXT,conversion_fx_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_cash_balance_movements_user_date ON cash_balance_movements(user_id,recorded_kst_date);`);
}
const allowed=new Set(['unclassified','external','transfer','correction']);
function normalizeCashClassification(value,operation,before,after){
  if(value==null||value==='')return operation==='edit'&&before?.currency!==after?.currency?'correction':'unclassified';
  if(!allowed.has(value))throw Object.assign(new Error('INVALID_TRADE'),{status:400});
  if(operation!=='delta'&&value==='external')throw Object.assign(new Error('INVALID_TRADE'),{status:400});
  if(before&&after&&before.currency!==after.currency)return 'correction';
  return value;
}
// Immutable events capture only explicit cash-account API changes; trading routes never call this.
function recordCashMovement({ownerId,actorId,accountId,operation,before,after,classification,now=Date.now()}){
  if(!before&&!after)return null;
  const a=before?.balance??0,b=after?.balance??0;
  const ac=before?.currency??after?.currency,bc=after?.currency??before?.currency;
  if(ac===bc&&a===b)return null; // name-only edits and zero balances are not movements
  const kind=normalizeCashClassification(classification,operation,before,after);
  const same=ac===bc;
  const delta=same?b-a:null;
  const fx=(ac==='USD'||bc==='USD')?getFxStatus(now):null;
  const fxUsable=fx?.status==='recent'&&Number.isFinite(fx.rate)&&fx.rate>0;
  function convert(value,currency){
    if(value===0)return 0;
    if(currency==='KRW')return value;
    if(currency==='USD'&&fxUsable)return value*fx.rate;
    return null;
  }
  // For same-currency changes, convert the delta once (never infer past balances or old FX).
  const from=same?0:convert(a,ac),to=same?convert(delta,ac):convert(b,bc);
  const raw=from===null||to===null?null:to-from;
  const krw=Number.isFinite(raw)&&Number.isSafeInteger(Math.round(raw))?Math.round(raw):null;
  ensureCashMovement();
  return db.prepare(`INSERT INTO cash_balance_movements(user_id,actor_id,account_id,operation,classification,recorded_at,recorded_kst_date,before_currency,before_balance,after_currency,after_balance,delta_currency,delta_amount,delta_krw,conversion_fx_rate,conversion_fx_source,conversion_fx_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(ownerId,actorId,accountId,operation,kind,new Date(now).toISOString(),kstDay(now),before?.currency??null,before?.balance??null,after?.currency??null,after?.balance??null,same?ac:null,delta,krw,
      fxUsable?fx.rate:null,fxUsable?fx.source??null:null,fxUsable?fx.updated_at??null:null).lastInsertRowid;
}
function summarizeCashMovements(ownerId,month){
  ensureCashMovement();
  const rows=db.prepare(`SELECT recorded_kst_date,delta_krw,classification
    FROM cash_balance_movements WHERE user_id=? AND recorded_kst_date>=? AND recorded_kst_date<=?
    ORDER BY recorded_kst_date,id`).all(ownerId,month+'-01',month+'-31');
  const known=rows.filter(r=>Number.isSafeInteger(r.delta_krw)),unknown=rows.length-known.length;
  const sum=list=>list.reduce((acc,r)=>acc+r.delta_krw,0);
  const safe=value=>Number.isSafeInteger(value)?value:null;
  const completeSum=rows.length&&unknown===0?safe(sum(known)):null;
  function category(kind){
    const selected=rows.filter(r=>r.classification===kind);
    return !rows.length||selected.some(r=>!Number.isSafeInteger(r.delta_krw))?null:safe(sum(selected));
  }
  return {entry_count:rows.length,unconverted_count:unknown,net_krw:completeSum,
    known_net_krw:known.length?safe(sum(known)):null,
    inflow_krw:rows.length&&!unknown?safe(sum(known.filter(r=>r.delta_krw>0))):null,
    outflow_krw:rows.length&&!unknown?safe(sum(known.filter(r=>r.delta_krw<0))):null,
    unclassified_krw:category('unclassified'),external_krw:category('external'),
    transfer_krw:category('transfer'),correction_krw:category('correction'),
    coverage_since:rows[0]?.recorded_kst_date??null};
}
module.exports={kstDay,normalizeCashClassification,recordCashMovement,summarizeCashMovements};
