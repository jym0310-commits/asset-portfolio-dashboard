const { db } = require('../db');
const Auto=require('./automaticAccounting');
const { summarizeCashMovements }=require('./cashMovement');
const { getCachedUsdKrwRate, getLastUpdatedAt } = require('./exchangeRateService');

// A historical KST month boundary is not the same as the server's UTC day.
const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
});
const MAX_KRW = 100_000_000_000_000; // 100조원 per user-entered value
const FIELDS = ['contribution_krw','investment_return_krw','fx_krw','adjustment_krw'];
const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
function issue(code, message, status=400) { return Object.assign(new Error(message), { code, status }); }
function kstDate(now=Date.now()) {
  const parts = Object.fromEntries(dayFormatter.formatToParts(new Date(now)).map(p=>[p.type,p.value]));
  return parts.year+'-'+parts.month+'-'+parts.day;
}
function validDate(value, now=Date.now()) {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value<'1900-01-01')
    throw issue('INVALID_DATE','기준일은 YYYY-MM-DD 형식으로 입력해주세요.');
  const parsed=new Date(value+'T00:00:00Z');
  if(!Number.isFinite(+parsed)||parsed.toISOString().slice(0,10)!==value||value>kstDate(now))
    throw issue('INVALID_DATE','미래가 아닌 올바른 기준일을 입력해주세요.');
  return value;
}
function monthRange(month,now=Date.now()) {
  const today=kstDate(now), currentMonth=today.slice(0,7);
  if(typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month<'1970-01'||month>currentMonth)
    throw issue('INVALID_MONTH','현재 월 이전의 올바른 결산 월을 입력해주세요.');
  const first=new Date(month+'-01T00:00:00Z');
  const opening=new Date(+first-86400000).toISOString().slice(0,10);
  const end=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).toISOString().slice(0,10);
  return {month,opening_date:opening,closing_date:month===currentMonth?today:end,completed:month<currentMonth};
}
function krw(value,{nullable=false,signed=false,label='금액'}={}) {
  if(value===null||value===undefined) {
    if(nullable) return null;
    throw issue('INVALID_AMOUNT',label+'을 입력해주세요.');
  }
  if((typeof value!=='number'&&typeof value!=='string')||
     (typeof value==='string'&&!/^[+-]?\d+$/.test(value.trim())))
    throw issue('INVALID_AMOUNT',label+'은 원 단위 정수로 입력해주세요.');
  const n=Number(value);
  if(!Number.isSafeInteger(n)||Math.abs(n)>MAX_KRW||(!signed&&n<0))
    throw issue('INVALID_AMOUNT',label+'은 유효한 원 단위 정수로 입력해주세요.');
  return n===0?0:n;
}
function cleanLabel(value,label,max) {
  if(typeof value!=='string'||!value.trim()||value.trim().length>max||
    /[\x00-\x1F\x7F]/.test(value))
    throw issue('INVALID_LABEL',label+'을 확인해주세요.');
  return value.trim();
}
function safeSum(values) {
  let sum=0;
  for(const v of values){
    if(!Number.isSafeInteger(v)||!Number.isSafeInteger(sum+v))
      throw issue('AMOUNT_OVERFLOW','금액의 합계가 유효 범위를 초과했습니다.');
    sum+=v;
  }
  return sum;
}
function rounded(value) {
  const n=Math.round(value);
  return Number.isFinite(value)&&Number.isSafeInteger(n)?n:null;
}
function valueDebt(body,now=Date.now()) {
  if(!body||typeof body!=='object'||Array.isArray(body))throw issue('INVALID_INPUT','부채 정보를 입력해주세요.');
  if(typeof body.already_in_assets!=='boolean')
    throw issue('DEBT_INCLUSION_REQUIRED','이 부채가 기존 음수 자산 항목에 포함되어 있는지 선택해주세요.');
  return {
    name:cleanLabel(body.name,'부채명',100),kind:cleanLabel(body.kind,'부채 구분',40),
    as_of:validDate(body.as_of,now),
    principal_krw:krw(body.principal_krw,{nullable:true,label:'최초 대출원금'}),
    balance_krw:krw(body.balance_krw,{label:'남은 부채'}),
    monthly_payment_krw:krw(body.monthly_payment_krw,{nullable:true,label:'월 상환액'}),
    already_in_assets:body.already_in_assets,
  };
}
function debtAsOf(owner,asOf) {
  const rows=db.prepare(
    'SELECT l.id,l.name,l.kind,o.id AS observation_id,o.as_of,o.principal_krw,o.balance_krw,o.monthly_payment_krw,o.already_in_assets,o.created_at AS recorded_at '+
    'FROM liabilities l LEFT JOIN liability_observations o ON o.id=('+
    'SELECT z.id FROM liability_observations z WHERE z.liability_id=l.id AND z.as_of<=? ORDER BY z.as_of DESC,z.id DESC LIMIT 1) '+
    'WHERE l.user_id=? ORDER BY l.id DESC'
  ).all(asOf,owner);
  const items=rows.map(r=>({...r,already_in_assets:r.observation_id===null?null:Boolean(r.already_in_assets)}));
  const known=items.filter(r=>r.observation_id!==null);
  const missing=items.length-known.length;
  const total=safeSum(known.map(r=>r.balance_krw));
  const excluded=safeSum(known.filter(r=>r.already_in_assets).map(r=>r.balance_krw));
  const monthlyKnown=safeSum(known.filter(r=>r.monthly_payment_krw!==null).map(r=>r.monthly_payment_krw));
  const missingPayments=missing+known.filter(r=>r.monthly_payment_krw===null).length;
  return {
    as_of:asOf,items,registered_liability_count:items.length,liabilities_self_reported:true,liability_total_krw:missing?null:total,
    liability_known_total_krw:total,liability_excluded_krw:missing?null:excluded,
    deducted_liabilities_krw:missing?null:total-excluded,
    monthly_payment_krw:missingPayments?null:monthlyKnown,
    monthly_payment_known_krw:monthlyKnown,missing_liability_count:missing,
    missing_monthly_payment_count:missingPayments,
  };
}
function recordDebt(owner,actor,value,id=null) {
  // Caller wraps in withMutation, so metadata and balance observation commit together.
  if(id===null) {
    id=db.prepare('INSERT INTO liabilities(user_id,name,kind) VALUES(?,?,?)').run(owner,value.name,value.kind).lastInsertRowid;
  } else {
    const result=db.prepare("UPDATE liabilities SET name=?,kind=?,updated_at=datetime('now') WHERE id=? AND user_id=?").run(value.name,value.kind,id,owner);
    if(!result.changes)throw issue('DEBT_NOT_FOUND','해당 부채를 찾을 수 없습니다.',404);
  }
  const observationId=db.prepare('INSERT INTO liability_observations(liability_id,as_of,principal_krw,balance_krw,monthly_payment_krw,already_in_assets,recorded_by) VALUES(?,?,?,?,?,?,?)')
    .run(id,value.as_of,value.principal_krw,value.balance_krw,value.monthly_payment_krw,value.already_in_assets?1:0,actor).lastInsertRowid;
  return {id,observation_id:observationId,...value};
}
function debtHistory(owner,id) {
  const debt=db.prepare('SELECT id,name,kind FROM liabilities WHERE id=? AND user_id=?').get(id,owner);
  if(!debt)throw issue('DEBT_NOT_FOUND','해당 부채를 찾을 수 없습니다.',404);
  const items=db.prepare('SELECT id AS observation_id,as_of,principal_krw,balance_krw,monthly_payment_krw,already_in_assets,created_at AS recorded_at FROM liability_observations WHERE liability_id=? ORDER BY as_of DESC,id DESC').all(id);
  return {...debt,items:items.map(r=>({...r,already_in_assets:Boolean(r.already_in_assets)}))};
}

// Integrate the quote quality module when present. Standalone branch remains testable
// against the previous production source; only the exact absent-module case is tolerated.
let valuationQuality=null;
try { valuationQuality=require('./quoteQuality'); }
catch(e) { if(e.code!=='MODULE_NOT_FOUND'||!String(e.message).includes("Cannot find module './quoteQuality'"))throw e; }

function liveAssets(owner,now=Date.now()) {
  const missingCurrencies=new Set();
  let amount=0,negative=0,invalid=0,fxEstimated=false,missingQuotes=0,staleQuotes=0,valuationEstimated=false;
  const fx=valuationQuality?valuationQuality.getFxStatus(now):{
    rate:getCachedUsdKrwRate(),
    status:getLastUpdatedAt()?'cached':'estimated',
  };
  function currencyAmount(value,currency){
    const unit=String(currency||'').trim().toUpperCase();
    if(unit==='KRW')return Number.isFinite(value)?value:null;
    if(unit==='USD') {
      if(fx.status!=='recent'){fxEstimated=true;valuationEstimated=true;}
      return Number.isFinite(value)&&Number.isFinite(fx.rate)&&fx.rate>0?value*fx.rate:null;
    }
    if(value!==0)missingCurrencies.add(unit||'미확인');
    return value===0?0:null;
  }
  function add(value){
    if(value===null||!Number.isFinite(value)){invalid++;return;}
    amount+=value;
  }
  for(const table of ['cash_accounts','real_estates','insurances']){
    for(const row of db.prepare('SELECT currency,balance FROM '+table+' WHERE user_id=?').all(owner)){
      if(row.balance<0)negative++;
      add(currencyAmount(row.balance,row.currency));
    }
  }
  const positions=db.prepare('SELECT * FROM holdings WHERE user_id=?').all(owner);
  for(const h of positions){
    if(h.quantity===0)continue;
    if(h.quantity<0)negative++;
    const quote=valuationQuality?valuationQuality.getQuoteForHolding(h,now):(()=>{
      const latest=db.prepare('SELECT close_price,date FROM price_history WHERE symbol=? AND asset_type=? ORDER BY date DESC LIMIT 1').get(h.symbol,h.asset_type);
      return {current_price:latest&&Number.isFinite(latest.close_price)&&latest.close_price>0?latest.close_price:null,quote_status:latest?'legacy':'missing'};
    })();
    if(quote.current_price===null||!Number.isFinite(quote.current_price)){missingQuotes++;valuationEstimated=true;}
    else if(quote.quote_status!=='recent'||quote.quote_refresh_status==='error'){staleQuotes++;valuationEstimated=true;}
    const price=quote.current_price===null||!Number.isFinite(quote.current_price)?h.avg_price:quote.current_price;
    add(currencyAmount(price*h.quantity,h.currency));
  }
  const known=rounded(amount);
  return {
    asset_as_of:kstDate(now),asset_source:'live',asset_total_krw:invalid||known===null?null:known,known_asset_total_krw:known,
    legacy_negative_asset_count:negative,unsupported_currencies:[...missingCurrencies],
    fx_estimated:fxEstimated,valuation_estimated:valuationEstimated,missing_quote_count:missingQuotes,stale_quote_count:staleQuotes,
    invalid_asset_count:invalid,
  };
}
function wealth(owner,asOf,now=Date.now()) {
  validDate(asOf,now);
  let assets;
  if(asOf===kstDate(now))assets=liveAssets(owner,now);
  else{
    const row=db.prepare('SELECT total,snapshot_date FROM net_worth_snapshots WHERE user_id=? AND snapshot_date<=? ORDER BY snapshot_date DESC LIMIT 1').get(owner,asOf);
    assets={
      asset_as_of:row?.snapshot_date||null,asset_source:row?'legacy_snapshot':'missing',
      asset_total_krw:row?rounded(row.total):null,known_asset_total_krw:row?rounded(row.total):null,
      legacy_negative_asset_count:null,unsupported_currencies:[],fx_estimated:null,valuation_estimated:null,
      missing_quote_count:null,stale_quote_count:null,invalid_asset_count:null,
    };
  }
  const {items,...debt}=debtAsOf(owner,asOf);
  const warnings=[];
  if(assets.asset_as_of!==asOf)warnings.push('해당 기준일의 정확한 기존 자산 기록이 없습니다. 이전 기록을 기말 자산으로 대신 쓰지 않습니다.');
  if(assets.asset_source==='legacy_snapshot')warnings.push('기존 총자산 스냅샷은 당시 기록 날짜의 값이며 측정 시각, 과거 환율 및 음수 부채 분류는 확인되지 않았습니다.');
  if(assets.legacy_negative_asset_count>0)warnings.push('기존 자산에 음수 금액이 포함되어 있습니다. 중복 등록 부채는 기존 자산 포함으로 표시해주세요.');
  if(assets.asset_source==='live'&&assets.invalid_asset_count>0)warnings.push('환산 또는 평가할 수 없는 자산이 있어 전체 금액이 미확인입니다.');
  if(assets.valuation_estimated)warnings.push('확인되지 않았거나 오래된 가격/환율을 사용한 평가 추정치가 포함되었습니다.');
  if(debt.missing_liability_count)warnings.push('일부 등록 부채의 해당 일자 잔액 기록이 아직 없습니다.');
  if(items.length===0)warnings.push('별도 등록된 부채가 없습니다. 미등록 부채가 없는지 확인해주세요.');
  if(debt.liability_excluded_krw>0)warnings.push('기존 자산에 이미 반영된 부채는 순자산에서 다시 차감하지 않았습니다.');
  let net=null;
  if(assets.asset_as_of===asOf&&assets.asset_total_krw!==null&&debt.deducted_liabilities_krw!==null)
    net=safeSum([assets.asset_total_krw,-debt.deducted_liabilities_krw]);
  return {...assets,...debt,as_of:asOf,net_assets_krw:net,coverage_warning:warnings.join(' ')||null,warnings};
}
function classify(opening,closing,input) {
  const normalized=Object.fromEntries(FIELDS.map(k=>[k,input[k]??null]));
  const unknown_fields=FIELDS.filter(k=>normalized[k]===null);
  const known_total_krw=safeSum(FIELDS.map(k=>normalized[k]??0));
  const change_krw=opening===null||closing===null?null:safeSum([closing,-opening]);
  const unclassified_krw=change_krw===null?null:safeSum([change_krw,-known_total_krw]);
  return {...normalized,known_total_krw,change_krw,unclassified_krw,unknown_fields};
}
function endpoint(owner,date,now) {
  const current=wealth(owner,date,now);
  const detail=date===kstDate(now)?Auto.valuation(owner,now):Auto.detail(owner,date);
  if(detail){
    const debt=current.deducted_liabilities_krw;
    const net=detail.complete&&debt!==null?safeSum([detail.total_krw,-debt]):null;
    const warnings=current.warnings.filter(w=>!w.startsWith('기존 총자산 스냅샷')&&!w.startsWith('해당 기준일의 정확한 기존 자산 기록'));
    if(detail.complete)warnings.push('상세 자산 평가 시각: '+detail.captured_at+' (기록 시점 평가이며 장 마감 시각과 다를 수 있습니다).');
    else warnings.push('해당일 상세 평가가 불완전합니다. 이전/추정 금액으로 기초·기말 순자산을 확정하지 않습니다.',...detail.reasons);
    return {as_of:date,asset_as_of:date,asset_total_krw:detail.complete?detail.total_krw:null,net_assets_krw:net,source:net===null?'missing':'verified_detail',warnings:[...new Set(warnings)]};
  }
  return {
    as_of:date,asset_as_of:current.asset_as_of,asset_total_krw:current.asset_total_krw,
    net_assets_krw:current.net_assets_krw,
    source:current.net_assets_krw===null?'missing':current.asset_source,
    warnings:current.warnings,
  };
}
function manualEndpoint(date,amount) {
  return {as_of:date,asset_as_of:null,asset_total_krw:null,net_assets_krw:amount,source:'manual',
    warnings:['사용자가 확인하여 직접 기록한 기준일 순자산입니다.']};
}
function findClose(owner,month){
  return db.prepare('SELECT * FROM monthly_reconciliations WHERE user_id=? AND month=?').get(owner,month);
}
function reconciliation(owner,month,now=Date.now()){
  const range=monthRange(month,now);
  const row=findClose(owner,month)||{};
  const cash_movement=summarizeCashMovements(owner,month);
  if(row.status==='closed'){
    const opening={as_of:row.opening_as_of,net_assets_krw:row.opening_net_assets_krw,source:row.opening_source};
    const closing={as_of:row.closing_as_of,net_assets_krw:row.closing_net_assets_krw,source:row.closing_source};
    const frozen=db.prepare('SELECT payload_json FROM monthly_automatic_closures WHERE user_id=? AND month=?').get(owner,month);
    const saved=frozen?JSON.parse(frozen.payload_json):null;
    const automatic=saved?.automatic??Auto.legacyClosed(row);
    return {
      month,status:'closed',opening,closing,cash_movement:saved?.cash_movement??cash_movement,automatic,...classify(opening.net_assets_krw,closing.net_assets_krw,row),
      can_close:false,requires_confirmation:false,warnings:JSON.parse(row.close_warnings_json||'[]'),
      manual_opening_net_assets_krw:row.manual_opening_net_assets_krw,manual_closing_net_assets_krw:row.manual_closing_net_assets_krw,
      closed_at:row.closed_at,completed_month:true,
    };
  }
  const previous=findClose(owner,range.opening_date.slice(0,7));
  const opening=row.manual_opening_net_assets_krw!=null?manualEndpoint(range.opening_date,row.manual_opening_net_assets_krw):
    previous?.status==='closed'&&previous.closing_as_of===range.opening_date?
      {as_of:range.opening_date,net_assets_krw:previous.closing_net_assets_krw,source:'closed_snapshot',warnings:[]}:
      endpoint(owner,range.opening_date,now);
  const closing=range.completed&&row.manual_closing_net_assets_krw!=null?
    manualEndpoint(range.closing_date,row.manual_closing_net_assets_krw):endpoint(owner,range.closing_date,now);
  const automatic=Auto.automatic(owner,range,row,now);
  const accounting=classify(opening.net_assets_krw,closing.net_assets_krw,automatic);
  const warnings=[...(opening.warnings||[]),...(closing.warnings||[])];
  if(automatic.investment_coverage==='partial')warnings.push('투자손익은 부분 기간 집계입니다. 월 전체 수익이 아닙니다.');
  if(accounting.unknown_fields.length)warnings.push('미입력 분류 금액은 확인되지 않은 값입니다. 0원으로 확정하지 않습니다.');
  if(accounting.unclassified_krw!==null&&accounting.unclassified_krw!==0)warnings.push('총변동과 확인된 분류 금액의 차이는 미분류로 남겨두었습니다.');
  if(!range.completed)warnings.push('진행 중인 월입니다. 월이 종료된 뒤 마감할 수 있습니다.');
  const canClose=range.completed&&opening.net_assets_krw!==null&&closing.net_assets_krw!==null;
  const confirm=automatic.investment_coverage==='partial'||accounting.unknown_fields.length>0||accounting.unclassified_krw!==0||
    opening.source==='legacy_snapshot'||closing.source==='legacy_snapshot';
  return {
    month,status:'draft',opening,closing,cash_movement,automatic,...accounting,can_close:canClose,
    requires_confirmation:canClose&&confirm,warnings:[...new Set(warnings)],closed_at:null,
    completed_month:range.completed,manual_opening_net_assets_krw:row.manual_opening_net_assets_krw??null,
    manual_closing_net_assets_krw:row.manual_closing_net_assets_krw??null,
  };
}
function ensureDraft(owner,month) {
  db.prepare('INSERT OR IGNORE INTO monthly_reconciliations(user_id,month) VALUES(?,?)').run(owner,month);
  const row=findClose(owner,month);
  if(row.status==='closed')throw issue('RECONCILIATION_CLOSED','마감한 결산은 수정할 수 없습니다.',409);
  return row;
}
function saveDraft(owner,month,body,now=Date.now()){
  const range=monthRange(month,now);
  if(!body||typeof body!=='object'||Array.isArray(body))throw issue('INVALID_INPUT','결산 분류 금액을 입력해주세요.');
  const row=ensureDraft(owner,month);
  const values=Object.fromEntries(FIELDS.map(k=>[k,own(body,k)?krw(body[k],{nullable:true,signed:true}):row[k]]));
  const manualOpen=own(body,'opening_net_assets_krw'),manualClose=own(body,'closing_net_assets_krw');
  if((manualOpen||manualClose)&&body.confirm_manual_values!==true)
    throw issue('MANUAL_CONFIRMATION_REQUIRED','직접 입력하는 기준일 순자산을 확인해주세요.',409);
  if(manualClose&&!range.completed&&body.closing_net_assets_krw!==null)
    throw issue('MONTH_IN_PROGRESS','진행 중인 월의 기말 순자산은 현재 평가값으로 표시합니다.',409);
  const open=manualOpen?krw(body.opening_net_assets_krw,{nullable:true,signed:true,label:'기초 순자산'}):row.manual_opening_net_assets_krw;
  const close=manualClose?krw(body.closing_net_assets_krw,{nullable:true,signed:true,label:'기말 순자산'}):row.manual_closing_net_assets_krw;
  db.prepare("UPDATE monthly_reconciliations SET contribution_krw=?,investment_return_krw=?,fx_krw=?,adjustment_krw=?,manual_opening_net_assets_krw=?,manual_closing_net_assets_krw=?,manual_confirmed_at=?,updated_at=datetime('now') WHERE user_id=? AND month=? AND status='draft'")
    .run(values.contribution_krw,values.investment_return_krw,values.fx_krw,values.adjustment_krw,open,close,
      manualOpen||manualClose?new Date(now).toISOString():row.manual_confirmed_at,owner,month);
  return reconciliation(owner,month,now);
}
function closeMonth(owner,actor,month,body,now=Date.now()) {
  return db.transaction(()=>{
    const initial=reconciliation(owner,month,now);
    if(initial.status==='closed')return initial;
    if(!initial.can_close)throw issue('RECONCILIATION_NOT_READY','월이 종료되고 정확한 기초·기말 순자산이 모두 확인되어야 마감할 수 있습니다.',409);
    if(initial.requires_confirmation&&body?.confirm_unknown!==true)
      throw issue('RECONCILIATION_CONFIRM_REQUIRED','기존 기록과 미확인·미분류 금액을 확인한 후 마감해주세요.',409);
    ensureDraft(owner,month);
    db.prepare('INSERT INTO monthly_automatic_closures(user_id,month,payload_json) VALUES(?,?,?)').run(owner,month,JSON.stringify({automatic:initial.automatic,cash_movement:initial.cash_movement}));
    db.prepare("UPDATE monthly_reconciliations SET contribution_krw=?,investment_return_krw=?,fx_krw=?,adjustment_krw=?,status='closed',opening_as_of=?,opening_net_assets_krw=?,opening_source=?,closing_as_of=?,closing_net_assets_krw=?,closing_source=?,change_krw=?,unclassified_krw=?,close_warnings_json=?,closed_at=?,closed_by=?,updated_at=datetime('now') WHERE user_id=? AND month=? AND status='draft'")
      .run(initial.contribution_krw,initial.investment_return_krw,initial.fx_krw,initial.adjustment_krw,initial.opening.as_of,initial.opening.net_assets_krw,initial.opening.source,initial.closing.as_of,
        initial.closing.net_assets_krw,initial.closing.source,initial.change_krw,initial.unclassified_krw,
        JSON.stringify(initial.warnings),new Date(now).toISOString(),actor,owner,month);
    return reconciliation(owner,month,now);
  })();
}
module.exports={issue,kstDate,validDate,monthRange,krw,valueDebt,debtAsOf,recordDebt,debtHistory,liveAssets,wealth,classify,reconciliation,saveDraft,closeMonth};
