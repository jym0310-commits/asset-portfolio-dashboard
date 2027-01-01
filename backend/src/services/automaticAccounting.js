'use strict';
const {db}=require('../db');
const {getQuoteForHolding,getFxStatus}=require('./quoteQuality');
const {kstDay}=require('./cashMovement');
const fields=['contribution_krw','investment_return_krw','fx_krw','adjustment_krw'];
const labels={cash:'현금',domestic_stock:'국내 주식',overseas_stock:'해외 주식',crypto:'코인',real_estate:'부동산',insurance:'보험'};
const finite=n=>typeof n==='number'&&Number.isFinite(n);
const rounded=n=>finite(n)&&Number.isSafeInteger(Math.round(n))?Math.round(n):null;
const validRate=n=>finite(n)&&n>0;
function auditId(owner){return db.prepare('SELECT COALESCE(MAX(id),0) n FROM portfolio_attribution_events WHERE user_id=?').get(owner).n;}
function markHoldingManual(owner){db.prepare("INSERT INTO portfolio_attribution_events(user_id,kind) VALUES(?,'holding_manual')").run(owner);}
function valuation(owner,now=Date.now()){
 const date=kstDay(now),captured_at=new Date(now).toISOString(),
  categories=Object.fromEntries(Object.keys(labels).map(k=>[k,0])),positions=[],reasons=[];
 const fx=getFxStatus(now),verifiedFx=fx.status==='recent'&&validRate(fx.rate)?fx.rate:null;
 let nonInvestmentUsd=false;
 function toKrw(amount,currency){
  if(!finite(amount))return null;
  if(amount===0)return 0;
  return currency==='KRW'?amount:currency==='USD'&&verifiedFx!==null?amount*verifiedFx:null;
 }
 for(const [table,key] of [['cash_accounts','cash'],['real_estates','real_estate'],['insurances','insurance']]){
  for(const row of db.prepare('SELECT currency,balance FROM '+table+' WHERE user_id=?').all(owner)){
    const unit=String(row.currency).trim().toUpperCase(),v=toKrw(row.balance,unit);
    if(row.balance!==0&&unit==='USD')nonInvestmentUsd=true;
    if(v===null){reasons.push('환산할 수 없는 '+labels[key]+' 잔액');continue;}
    categories[key]+=v;
  }
 }
 for(const h of db.prepare('SELECT id,symbol,asset_type,currency,quantity FROM holdings WHERE user_id=? ORDER BY id').all(owner)){
  const currency=String(h.currency).trim().toUpperCase(),expected=h.asset_type==='overseas_stock'?'USD':'KRW';
  if(!finite(h.quantity)||h.quantity<0||currency!==expected){reasons.push('종목 수량 또는 통화 미확인');continue;}
  let local=0,value=0;
  if(h.quantity!==0){
    const q=getQuoteForHolding(h,now);
    if(!validRate(q.current_price)||q.quote_status!=='recent'||q.quote_refresh_status==='error'||!q.quote_source){reasons.push('확인된 시세가 없는 종목');continue;}
    local=q.current_price*h.quantity;value=toKrw(local,currency);
    if(value===null){reasons.push('확인된 환율이 없는 종목');continue;}
  }
  if(!finite(local)||!finite(value)){reasons.push('평가 범위 초과');continue;}
  categories[h.asset_type]+=value;
  positions.push({id:h.id,symbol:h.symbol,type:h.asset_type,currency,quantity:h.quantity,local_value:local,value_krw:value});
 }
 const amounts=Object.fromEntries(Object.entries(categories).map(([k,v])=>[k,rounded(v)]));
 if(Object.values(amounts).some(v=>v===null))reasons.push('평가 금액 범위 초과');
 const total=rounded(Object.values(amounts).reduce((s,v)=>s+(v??0),0));
 if(total===null)reasons.push('평가 합계 범위 초과');
 return {date,captured_at,complete:reasons.length===0,reasons:[...new Set(reasons)],positions,categories:amounts,total_krw:total,
  fx_rate:verifiedFx,non_investment_usd:nonInvestmentUsd,event_id:auditId(owner)};
}
function capture(owner,now=Date.now()){
 const v=valuation(owner,now);
 db.prepare(`INSERT INTO portfolio_valuation_details(user_id,date,captured_at,payload_json) VALUES(?,?,?,?)
 ON CONFLICT(user_id,date) DO UPDATE SET captured_at=excluded.captured_at,payload_json=excluded.payload_json
 WHERE excluded.captured_at>=portfolio_valuation_details.captured_at`).run(owner,v.date,v.captured_at,JSON.stringify(v));
 return v;
}
function detail(owner,date){
 const row=db.prepare('SELECT payload_json FROM portfolio_valuation_details WHERE user_id=? AND date=?').get(owner,date);
 return row?JSON.parse(row.payload_json):null;
}
function portfolioReturn(open,end,trades){
 if(!open?.complete||!end?.complete)return {reason:'월초·기말 확인된 상세 평가가 필요합니다.'};
 const old=new Map(open.positions.map(p=>[p.id,p])),next=new Map(end.positions.map(p=>[p.id,p]));
 const quantities=new Map(),currencies=new Set();
 for(const id of new Set([...old.keys(),...next.keys()])){
  const a=old.get(id),b=next.get(id);
  if(a&&b&&(a.symbol!==b.symbol||a.type!==b.type||a.currency!==b.currency))return {reason:'보유 종목 구성이 변경되어 거래원장 확인이 필요합니다.'};
  quantities.set(id,{p:a||b,expected:a?.quantity??0,actual:b?.quantity??0});
  if((a?.quantity??0)!==0||(b?.quantity??0)!==0)currencies.add((a||b).currency);
 }
 let netKrw=0,netUsd=0,netUsdKrw=0,localKrwTrade=0;
 for(const t of trades){
  const entry=quantities.get(t.holding_id);
  if(!entry||entry.p.symbol!==t.symbol||entry.p.type!==t.asset_type||!finite(t.quantity)||t.quantity<=0||!finite(t.price)||t.price<0||!['buy','sell'].includes(t.trade_type))return {reason:'거래와 보유수량 연결이 불완전합니다.'};
  const sign=t.trade_type==='buy'?1:-1,local=sign*t.quantity*t.price;
  entry.expected+=sign*t.quantity;
  if(entry.expected< -1e-8)return {reason:'거래 순서와 수량이 일치하지 않습니다.'};
  currencies.add(entry.p.currency);
  if(entry.p.currency==='USD'){
    if(local!==0&&!validRate(t.fx_rate))return {reason:'거래일 USD 환율이 확인되지 않았습니다.'};
    netUsd+=local;netUsdKrw+=local===0?0:local*t.fx_rate;
  }else localKrwTrade+=local;
 }
 for(const {expected,actual} of quantities.values())if(Math.abs(expected-actual)>Math.max(1e-8,Math.abs(actual)*1e-10))return {reason:'거래량과 기초·기말 보유량이 일치하지 않습니다.'};
 const sum=(v,c,key)=>v.positions.filter(x=>x.currency===c).reduce((s,x)=>s+x[key],0);
 const usdPresent=currencies.has('USD');
 if(usdPresent&&(!validRate(open.fx_rate)||!validRate(end.fx_rate)))return {reason:'기초·기말의 확인된 USD 환율이 필요합니다.'};
 netKrw=localKrwTrade+netUsdKrw;
 const actualTotal=end.positions.reduce((s,p)=>s+p.value_krw,0)-open.positions.reduce((s,p)=>s+p.value_krw,0)-netKrw;
 const krwLocal=sum(end,'KRW','local_value')-sum(open,'KRW','local_value')-localKrwTrade;
 const usdLocal=usdPresent?(sum(end,'USD','local_value')-sum(open,'USD','local_value')-netUsd)*end.fx_rate:0;
 const total=rounded(actualTotal),investment=rounded(krwLocal+usdLocal);
 if(total===null||investment===null||!Number.isSafeInteger(total-investment))return {reason:'투자 평가 범위를 초과했습니다.'};
 return {investment_return_krw:investment,fx_krw:total-investment,total_return_krw:total,net_trade_capital_krw:rounded(netKrw)};
}
function auditedReturn(owner,open,end){
 if(!open?.complete||!end?.complete)return {reason:'월초·기말 확인된 상세 평가가 없어서 투자 손익을 확정할 수 없습니다.'};
 const events=db.prepare('SELECT * FROM portfolio_attribution_events WHERE user_id=? AND id>? ORDER BY id').all(owner,open.event_id);
 const bad=events.some(e=>{
  const inWindow=e.id<=end.event_id;
  if(e.kind==='holding_manual')return inWindow;
  if(e.kind==='trade_insert')return inWindow?e.new_date<=open.date||e.new_date>end.date:e.new_date<=end.date;
  return inWindow||[e.old_date,e.new_date].some(d=>d&&d<=end.date);
 });
 if(bad)return {reason:'수동 보유 변경 또는 과거 거래 수정이 있어 해당 기간 손익을 미분류로 유지합니다.'};
 const trades=db.prepare('SELECT * FROM transactions WHERE user_id=? AND trade_date>? AND trade_date<=? ORDER BY trade_date,id').all(owner,open.date,end.date);
 const ids=new Set(events.filter(e=>e.kind==='trade_insert'&&e.id<=end.event_id).map(e=>e.transaction_id));
 if(trades.some(t=>!ids.has(t.id))||trades.length!==ids.size)return {reason:'해당 기간 거래 기록과 상세 평가의 시점이 일치하지 않습니다.'};
 return portfolioReturn(open,end,trades);
}
function allocation(owner,date,d){
 let rows=[],source='missing',captured=null,warning=null;
 if(d?.complete){
   rows=Object.entries(labels).map(([k,label])=>({label,amount_krw:d.categories[k]}));source='verified_detail';captured=d.captured_at;
 }else if(!d){
   const legacy=db.prepare('SELECT * FROM net_worth_snapshots WHERE user_id=? AND snapshot_date=?').get(owner,date);
   if(legacy){
    rows=[['현금',legacy.cash_total],['주식 (국내·해외 미분리)',legacy.stock_total],['코인',legacy.crypto_total],['부동산',legacy.real_estate_total],['보험',legacy.insurance_total]].map(([label,n])=>({label,amount_krw:rounded(n)}));
    if(rows.some(x=>x.amount_krw===null))rows=[];
    else{source='legacy_snapshot';warning='기존 장부 스냅샷입니다. 당시 시세·환율 확인과 국내/해외 주식 구분이 불가능합니다.';}
   }
 }
 if(!rows.length)return {allocation:[],allocation_total_krw:null,allocation_as_of:null,allocation_source:'missing',allocation_warning:d?.reasons?.join(' · ')||'해당일 자산 구성 상세가 없습니다.'};
 const total=rounded(rows.reduce((s,x)=>s+x.amount_krw,0));
 if(total===null)return {allocation:[],allocation_total_krw:null,allocation_as_of:null,allocation_source:'missing',allocation_warning:'구성 합계 범위 초과'};
 if(rows.some(x=>x.amount_krw<0)||total<=0)warning=[warning,'음수 자산 또는 0원 이하 합계가 있어 비중은 표시하지 않습니다.'].filter(Boolean).join(' ');
 return {allocation:rows.map(x=>({...x,percent:total>0&&rows.every(y=>y.amount_krw>=0)?Number((x.amount_krw*100/total).toFixed(1)):null})),allocation_total_krw:total,allocation_as_of:date,allocation_source:source,allocation_captured_at:captured,allocation_warning:warning};
}
function automatic(owner,range,manual,now=Date.now()){
 const open=detail(owner,range.opening_date),end=range.completed?detail(owner,range.closing_date):valuation(owner,now);
 const notes=[],source_labels={},result={};
 const cash=db.prepare("SELECT classification,delta_krw FROM cash_balance_movements WHERE user_id=? AND recorded_kst_date>? AND recorded_kst_date<=? ORDER BY id").all(owner,range.opening_date,range.closing_date);
 const coverage=!!db.prepare('SELECT 1 FROM portfolio_valuation_details WHERE user_id=? AND date<=? LIMIT 1').get(owner,range.opening_date);
 const sumBy=kind=>{
  const rows=cash.filter(x=>x.classification===kind);
  if(rows.some(x=>!Number.isSafeInteger(x.delta_krw)))return null;
  return (rows.length||coverage)?rounded(rows.reduce((s,x)=>s+x.delta_krw,0)):null;
 };
 const external=sumBy('external'),correction=sumBy('correction');
 const full=auditedReturn(owner,open,end);
 // Only a genuine earlier day's verified capture may serve as a partial baseline.
 // Same-day captures won't be used to invent an intraday/monthly return.
 let partial=null,partialOpen=null,partialFailure=null;
 if(!open?.complete&&end?.complete){
  const candidates=db.prepare('SELECT payload_json FROM portfolio_valuation_details WHERE user_id=? AND date>? AND date<? ORDER BY date').all(owner,range.opening_date,range.closing_date);
  partialOpen=candidates.map(row=>JSON.parse(row.payload_json)).find(v=>v.complete===true)??null;
  if(partialOpen){
   const evaluated=auditedReturn(owner,partialOpen,end);
   if(evaluated.reason)partialFailure=evaluated.reason;else partial=evaluated;
  }
 }
 const partialLabel=partialOpen?new Date(Date.parse(partialOpen.captured_at)+9*3600000).toISOString().slice(0,16).replace('T',' ')+' KST':null;
 // A previously entered month-wide return cannot be replaced by a narrower observation period.
 const preserveManual=!!partial&&(manual.investment_return_krw!=null||manual.fx_krw!=null);
 const inv=partial&&!preserveManual?partial:full;
 const investment_coverage=partial?'partial':full.reason?'unknown':'full';
 const values={contribution_krw:external,investment_return_krw:inv.investment_return_krw??null,fx_krw:inv.fx_krw??null,adjustment_krw:correction};
 const map={
 contribution_krw:coverage?'확인된 외부 현금 입출금':'기록된 외부 입출금만 (부분 집계)',
 investment_return_krw:partial&&!preserveManual?'부분 손익 · '+partialLabel+' 이후 (환율 제외)':'기초·기말 시장 평가 및 거래원장 (환율 제외)',
 fx_krw:partial&&!preserveManual?'부분 환율 효과 · '+partialLabel+' 이후':'투자자산 USD 환율 효과 (기말 환율 기준 분해)',
 adjustment_krw:coverage?'기록된 현금 잔액 정정':'기록된 현금 정정만 (부분 집계)'
 };
 for(const k of fields){
  const value=values[k];result[k]=value!==null?value:manual[k]??null;
  source_labels[k]=value!==null?map[k]:manual[k]!=null?'기존 직접 입력 기록 (자동 계산 자료 부족)':'미확인';
 }
 if(!coverage)notes.push('월 시작 이전 상세 자료가 없어 외부 현금 입출금은 기록된 내역만 표시합니다. 미기록은 0원으로 간주하지 않습니다.');
 if(partial)notes.push('부분 집계: '+partialLabel+'의 상세 평가부터 '+range.closing_date+' 평가까지입니다. 월 전체 수익이 아니며, 그 이전 손익·환율 효과는 미확인입니다.'+(preserveManual?' 기존 직접 입력값을 유지하고 부분 집계는 참고용으로 구분합니다.':''));
 else {if(inv.reason)notes.push(inv.reason);if(partialFailure)notes.push('부분 집계도 확인할 수 없습니다: '+partialFailure);}
 if(end?.non_investment_usd||open?.non_investment_usd)notes.push('현금·부동산·보험의 환율 변동은 투자 환율 효과에 포함하지 않으며 별도 미분류입니다.');
 notes.push('계좌 간 이체와 미분류 현금 변경은 저축으로 계산하지 않습니다. 주식·코인 매매자금은 투자손익에서 제외하며 실현손익과 평가손익이 함께 반영됩니다.');
 return {...result,source_labels,coverage_note:notes.join(' '),legacy_manual_values:Object.fromEntries(fields.map(k=>[k,manual[k]??null])),
  cash_transfer_krw:sumBy('transfer'),cash_unclassified_krw:sumBy('unclassified'),
  investment_coverage,partial_from:partial?partialOpen.date:null,partial_captured_at:partial?partialOpen.captured_at:null,
  partial_investment_return_krw:partial?.investment_return_krw??null,partial_fx_krw:partial?.fx_krw??null,partial_total_investment_return_krw:partial?.total_return_krw??null,partial_preserves_manual:preserveManual,
  total_investment_return_krw:inv.total_return_krw??null,net_trade_capital_krw:inv.net_trade_capital_krw??null,
  opening_valuation_captured_at:open?.captured_at??null,closing_valuation_captured_at:end?.captured_at??null,
  ...allocation(owner,range.closing_date,end)};
}
function legacyClosed(row){
 return {...Object.fromEntries(fields.map(k=>[k,row[k]??null])),source_labels:Object.fromEntries(fields.map(k=>[k,row[k]==null?'미확인':'기존 확정 기록'])),
  coverage_note:'자동 집계 도입 전에 확정한 결산입니다. 과거 확정 금액을 재계산하지 않습니다.',
  allocation:[],allocation_total_krw:null,allocation_as_of:null,allocation_source:'missing',allocation_warning:'당시 상세 구성 자료가 확정 기록에 포함되지 않았습니다.'};
}
module.exports={valuation,capture,detail,portfolioReturn,auditedReturn,allocation,automatic,legacyClosed,markHoldingManual};
