const test=require('node:test');
const assert=require('node:assert/strict');
process.env.SQLITE_PATH=':memory:';
const fxPath=require.resolve('../src/services/exchangeRateService');
require.cache[fxPath]={id:fxPath,filename:fxPath,loaded:true,exports:{
  getCachedUsdKrwRate:()=>1400,getLastUpdatedAt:()=>new Date(),
  getFxStatus:()=>({rate:1400,status:'recent',source:'test',updated_at:new Date().toISOString(),fetched_at:new Date().toISOString(),attempt_status:'ok'}),
}};
const {db,initSchema}=require('../src/db');
const accounting=require('../src/services/wealthAccounting');
const express=require('express');
const {wealthRouter,liabilitiesRouter,reconciliationRouter}=require('../src/routes/wealth');

test('wealth accounting: KST, recorded debts, immutable reconciliation, real owner permission boundary',async()=>{
  initSchema();
  const user=email=>db.prepare('INSERT INTO users(email,password_hash) VALUES (?,?)').run(email,'synthetic-only').lastInsertRowid;
  const A=user('wealth-a@example.invalid'),B=user('wealth-b@example.invalid'),C=user('wealth-c@example.invalid');
  const cash=(u,c,b)=>db.prepare('INSERT INTO cash_accounts(user_id,account_name,currency,balance) VALUES (?,?,?,?)').run(u,'fixture',c,b);
  cash(A,'KRW',1000000);cash(A,'USD',100);cash(A,'KRW',-200000);cash(B,'KRW',7000000);
  // Original transaction and snapshot rows must survive every new feature mutation.
  const oldHolding=db.prepare("INSERT INTO holdings(user_id,symbol,name,asset_type,quantity,avg_price,currency) VALUES (?,?,?,'domestic_stock',0,100,'KRW')").run(A,'FIXTURE','fixture').lastInsertRowid;
  db.prepare("INSERT INTO transactions(user_id,symbol,asset_type,trade_type,quantity,price,realized_pnl,trade_date,holding_id) VALUES (?,'FIXTURE','domestic_stock','sell',1,223,123,'2020-01-01',?)").run(A,oldHolding);
  db.prepare("INSERT INTO net_worth_snapshots(user_id,snapshot_date,total) VALUES (?,'2020-01-31',1000000),(?,'2020-02-29',1200000)").run(A,A);
  const oldTrades=db.prepare('SELECT * FROM transactions ORDER BY id').all();
  const oldSnapshots=db.prepare('SELECT * FROM net_worth_snapshots ORDER BY id').all();

  assert.equal(accounting.kstDate(Date.parse('2026-01-31T15:01:00Z')),'2026-02-01');
  assert.deepEqual(accounting.monthRange('2026-01',Date.parse('2026-01-31T15:01:00Z')),
    {month:'2026-01',opening_date:'2025-12-31',closing_date:'2026-01-31',completed:true});
  assert.throws(()=>accounting.validDate('2026-02-30'),/올바른 기준일/);
  assert.throws(()=>accounting.krw('1.1'),/정수/);
  assert.equal(accounting.krw(0,{nullable:true}),0);
  assert.equal(accounting.krw(null,{nullable:true}),null);
  assert.equal(accounting.classify(1000,1300,{contribution_krw:70,investment_return_krw:0,fx_krw:null}).unclassified_krw,230);

  const app=express();
  app.use(express.json());
  app.use((req,res,next)=>{const userId=Number(req.get('X-Test-User'));req.session={userId};next();});
  app.use('/api/wealth',wealthRouter);
  app.use('/api/liabilities',liabilitiesRouter);
  app.use('/api/reconciliations',reconciliationRouter);
  const srv=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const base='http://127.0.0.1:'+srv.address().port+'/api';
  async function req(path,user,owner,method='GET',body,key){
    const headers={'X-Test-User':String(user)};
    if(owner!==null)headers['X-Portfolio-Owner']=String(owner);
    if(body!==undefined)headers['Content-Type']='application/json';
    if(key)headers['Idempotency-Key']=key;
    const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status,data:await r.json(),cache:r.headers.get('cache-control')};
  }
  const debt=(name,date,balance,already)=>({
    name,kind:'fixture',as_of:date,principal_krw:balance+100000,balance_krw:balance,
    monthly_payment_krw:10000,already_in_assets:already,
  });
  try{
    assert.equal((await req('/wealth',0,A)).status,401);
    assert.equal((await req('/wealth',A,null)).status,400);
    assert.equal((await req('/liabilities',B,A)).status,403);
    const initial=(await req('/wealth',A,A)).data;
    assert.equal(initial.asset_total_krw,940000);
    assert.equal(initial.net_assets_krw,940000);
    assert.equal(initial.registered_liability_count,0);
    assert.match(initial.coverage_warning,/미등록 부채/);

    const d1=debt('legacy-negative','2020-01-31',200000,true),d2=debt('explicit-debt','2020-02-10',300000,false);
    const r1=await req('/liabilities',A,A,'POST',d1,'unique-debt-one-2027');
    assert.equal(r1.status,201);
    assert.deepEqual((await req('/liabilities',A,A,'POST',d1,'unique-debt-one-2027')).data,r1.data);
    assert.equal((await req('/liabilities',A,A,'POST',{...d1,balance_krw:100},'unique-debt-one-2027')).status,409);
    const r2=await req('/liabilities',A,A,'POST',d2);
    assert.equal(r2.status,201);
    const id1=r1.data.id,id2=r2.data.id;
    assert.equal((await req('/liabilities',A,A,'POST',{...d1,as_of:'2020-02-30'})).status,400);
    assert.equal((await req('/liabilities',A,A,'POST',{...d1,balance_krw:-1})).status,400);
    assert.equal((await req('/liabilities',A,A,'POST',{...d1,already_in_assets:0})).status,400);
    assert.equal((await req('/liabilities',A,A,'POST',{...d1,monthly_payment_krw:0.5})).status,400);
    assert.equal((await req('/liabilities/'+id1,B,B,'PUT',d1)).status,404);
    assert.equal((await req('/liabilities/'+id1+'/history',B,B)).status,404);
    let wealth=await req('/wealth',A,A);
    assert.equal(wealth.cache,'no-store');
    assert.equal(wealth.data.asset_total_krw,940000);
    assert.equal(wealth.data.liability_total_krw,500000);
    assert.equal(wealth.data.liability_excluded_krw,200000);
    assert.equal(wealth.data.deducted_liabilities_krw,300000);
    assert.equal(wealth.data.net_assets_krw,640000);
    assert.equal(wealth.data.legacy_negative_asset_count,1);
    assert.equal(wealth.data.monthly_payment_krw,20000);

    db.prepare("INSERT INTO portfolio_shares(owner_user_id,shared_with_user_id,permission) VALUES (?,?,'view')").run(A,B);
    assert.equal((await req('/wealth',B,A)).status,200);
    assert.equal((await req('/liabilities/'+id1+'/history',B,A)).status,200);
    assert.equal((await req('/liabilities',B,A,'POST',d1)).status,403);
    assert.equal((await req('/reconciliations/2020-02',B,A,'GET')).status,200);
    assert.equal((await req('/reconciliations/2020-02',B,A,'PUT',{contribution_krw:0})).status,403);
    assert.equal((await req('/reconciliations/2020-02/close',B,A,'POST',{confirm_unknown:true})).status,403);
    db.prepare("UPDATE portfolio_shares SET permission='edit' WHERE owner_user_id=? AND shared_with_user_id=?").run(A,B);

    assert.equal((await req('/wealth?as_of=2020-01-31',A,A)).data.net_assets_krw,null);
    const stale=(await req('/wealth?as_of=2020-02-15',A,A)).data;
    assert.equal(stale.asset_as_of,'2020-01-31');
    assert.equal(stale.net_assets_krw,null);
    const past={...d2,as_of:'2020-01-31',balance_krw:0,monthly_payment_krw:0};
    assert.equal((await req('/liabilities/'+id2,B,A,'PUT',past,'revised-debt-date-2027')).status,200);
    assert.equal((await req('/liabilities/'+id2,B,A,'PUT',past,'revised-debt-date-2027')).status,200);
    assert.equal((await req('/liabilities/'+id2+'/history',A,A)).data.items.length,2);
    const feb={...d2,as_of:'2020-02-29',balance_krw:250000,monthly_payment_krw:null};
    assert.equal((await req('/liabilities/'+id2,A,A,'PUT',feb)).status,200);
    assert.equal((await req('/wealth',A,A)).data.monthly_payment_krw,null);
    assert.equal((await req('/wealth',B,B)).data.liability_total_krw,0);

    const draft=await req('/reconciliations/2020-02',A,A,'PUT',{
      contribution_krw:20000,investment_return_krw:-5000,fx_krw:null,adjustment_krw:null,
    });
    assert.equal(draft.status,200);
    assert.equal(draft.data.opening.net_assets_krw,1000000);
    assert.equal(draft.data.closing.net_assets_krw,950000);
    assert.equal(draft.data.change_krw,-50000);
    assert.equal(draft.data.unclassified_krw,-65000);
    assert.deepEqual(draft.data.unknown_fields,['fx_krw','adjustment_krw']);
    assert.equal(draft.data.requires_confirmation,true);
    assert.equal((await req('/reconciliations/2020-02/close',A,A,'POST',{})).status,409);
    const close=(await req('/reconciliations/2020-02/close',A,A,'POST',{confirm_unknown:true}));
    assert.equal(close.status,200);
    assert.equal(close.data.status,'closed');
    assert.equal(close.data.change_krw,-50000);
    assert.equal(close.data.unclassified_krw,-65000);
    assert.equal((await req('/reconciliations/2020-02',A,A,'PUT',{contribution_krw:1})).status,409);
    assert.deepEqual((await req('/reconciliations/2020-02/close',A,A,'POST',{confirm_unknown:true})).data,close.data);

    // A new explicit correction is appended, never rewrites the finalized month.
    assert.equal((await req('/liabilities/'+id2,A,A,'PUT',{...feb,balance_krw:240000})).status,200);
    assert.equal((await req('/liabilities/'+id2+'/history',A,A)).data.items.length,4);
    assert.deepEqual((await req('/reconciliations/2020-02',A,A)).data,close.data);
    const missing=(await req('/reconciliations/2020-03',A,A)).data;
    assert.equal(missing.opening.source,'closed_snapshot');
    assert.equal(missing.closing.net_assets_krw,null);
    assert.equal(missing.can_close,false);
    const amounts={closing_net_assets_krw:1050000,contribution_krw:50000,investment_return_krw:40000,fx_krw:10000,adjustment_krw:0};
    assert.equal((await req('/reconciliations/2020-03',A,A,'PUT',amounts)).status,409);
    const manual=await req('/reconciliations/2020-03',A,A,'PUT',{...amounts,confirm_manual_values:true});
    assert.equal(manual.status,200);
    assert.equal(manual.data.closing.source,'manual');
    assert.equal(manual.data.change_krw,100000);
    assert.equal(manual.data.unclassified_krw,0);
    assert.equal(manual.data.requires_confirmation,false);
    assert.equal((await req('/reconciliations/2020-03/close',A,A,'POST',{})).status,200);
    const current=accounting.kstDate().slice(0,7);
    assert.equal((await req('/reconciliations/'+current+'/close',A,A,'POST',{confirm_unknown:true})).status,409);
    db.prepare('DELETE FROM portfolio_shares WHERE owner_user_id=? AND shared_with_user_id=?').run(A,B);
    assert.equal((await req('/reconciliations/2020-02',B,A)).status,403);
    assert.equal((await req('/liabilities/'+id2,B,A,'PUT',d2)).status,403);
    assert.equal((await req('/reconciliations',B,B)).data.items.length,0);

    db.prepare("INSERT INTO holdings(user_id,symbol,name,asset_type,quantity,avg_price,currency) VALUES (?, 'UNQUOTED','fixture','domestic_stock',2,500,'KRW')").run(C);
    const estimated=(await req('/wealth',C,C)).data;
    assert.equal(estimated.asset_total_krw,1000);
    assert.equal(estimated.valuation_estimated,true);
    assert.equal(estimated.missing_quote_count,1);
    cash(C,'EUR',1);
    const unsupported=(await req('/wealth',C,C)).data;
    assert.equal(unsupported.asset_total_krw,null);
    assert.equal(unsupported.net_assets_krw,null);
    assert.deepEqual(unsupported.unsupported_currencies,['EUR']);
    // Loan terms are additive per observation; legacy rows and manual override keep their meaning.
    const legacyLoan=db.prepare("INSERT INTO liabilities(user_id,name,kind) VALUES (?,'old loan','fixture')").run(C).lastInsertRowid;
    const originalObservation=db.prepare("INSERT INTO liability_observations(liability_id,as_of,balance_krw,already_in_assets) VALUES (?,'2020-01-01',1200000,0)").run(legacyLoan).lastInsertRowid;
    const before=db.prepare("SELECT * FROM liability_observations WHERE id=?").get(originalObservation);
    const legacy=(await req('/liabilities',C,C)).data.items.find(x=>x.id===legacyLoan);
    assert.equal(legacy.annual_rate_percent,null);assert.equal(legacy.loan_schedule.status,'unknown');
    const terms={name:'old loan',kind:'fixture',as_of:'2020-01-31',balance_krw:1200000,principal_krw:1200000,monthly_payment_krw:null,already_in_assets:false,annual_rate_percent:12,maturity_date:'2021-01-31',repayment_method:'equal_principal'};
    assert.equal((await req('/liabilities/'+legacyLoan,C,C,'PUT',{...terms,annual_rate_percent:-1})).status,400);
    assert.equal((await req('/liabilities/'+legacyLoan,C,C,'PUT',{...terms,maturity_date:'2021-02-30'})).status,400);
    assert.equal((await req('/liabilities/'+legacyLoan,C,C,'PUT',{...terms,monthly_payment_krw:100,actual_principal_krw:90,actual_interest_krw:9})).status,400);
    const scheduled=await req('/liabilities/'+legacyLoan,C,C,'PUT',terms,'loan-scheduled-2027');
    assert.equal(scheduled.status,200);assert.equal(scheduled.data.loan_schedule.next.payment_krw,112000);
    assert.equal((await req('/liabilities?as_of=2020-01-31',C,C)).data.effective_monthly_payment_krw,112000);
    assert.equal((await req('/liabilities?as_of=2020-01-31',C,C)).data.items[0].balance_krw,1200000);
    const override=await req('/liabilities/'+legacyLoan,C,C,'PUT',{...terms,as_of:'2020-02-01',monthly_payment_krw:111000,actual_principal_krw:99000,actual_interest_krw:12000});
    assert.equal(override.status,200);assert.equal(override.data.payment_source,'recorded');assert.equal(override.data.effective_monthly_payment_krw,111000);
    assert.equal((await req('/liabilities/'+legacyLoan+'/history',C,C)).data.items[0].actual_interest_krw,12000);
    assert.deepEqual(db.prepare("SELECT * FROM liability_observations WHERE id=?").get(originalObservation),before);
    assert.equal((await req('/liabilities/'+legacyLoan,A,A,'PUT',terms)).status,404);
    db.prepare("INSERT INTO portfolio_shares(owner_user_id,shared_with_user_id,permission) VALUES (?,?,'view')").run(C,A);
    assert.equal((await req('/liabilities/'+legacyLoan+'/history',A,C)).status,200);
    assert.equal((await req('/liabilities/'+legacyLoan,A,C,'PUT',terms)).status,403);
    assert.deepEqual(db.prepare('SELECT * FROM transactions ORDER BY id').all(),oldTrades);
    assert.deepEqual(db.prepare('SELECT * FROM net_worth_snapshots ORDER BY id').all(),oldSnapshots);
  }finally{
    await new Promise(r=>srv.close(r));
    db.close();
  }
});
