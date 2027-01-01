const test=require('node:test');
const assert=require('node:assert/strict');
process.env.SQLITE_PATH=':memory:';
const fxPath=require.resolve('../src/services/exchangeRateService');
let fxStatus={rate:1400,status:'recent',source:'fixture',updated_at:'2026-01-01T00:00:00Z'};
require.cache[fxPath]={id:fxPath,filename:fxPath,loaded:true,exports:{
 getCachedUsdKrwRate:()=>fxStatus.rate,getLastUpdatedAt:()=>new Date(),
 getFxStatus:()=>fxStatus,refreshExchangeRate:async()=>fxStatus,
}};
const {db,initSchema}=require('../src/db');initSchema();
const {kstDay,recordCashMovement,summarizeCashMovements}=require('../src/services/cashMovement');
const {reconciliation,saveDraft}=require('../src/services/wealthAccounting');
const express=require('express');
const app=express();app.use(express.json());
app.use((req,res,next)=>{req.session={userId:Number(req.get('X-Test-User'))};next();});
app.use('/api/cash',require('../src/routes/cash'));
const user=email=>db.prepare('INSERT INTO users(email,password_hash) VALUES(?,?)').run(email,'fixture-only').lastInsertRowid;
const A=user('cash-a@example.invalid'),B=user('cash-b@example.invalid');
const month=kstDay().slice(0,7);
const original=db.prepare('INSERT INTO cash_accounts(user_id,account_name,currency,balance) VALUES(?,?,?,?)').run(A,'original','KRW',1000).lastInsertRowid;
const body=(name,balance,currency='KRW')=>({account_name:name,balance,currency});
const delta=(amount,direction,classification='unclassified',currency='KRW',external_confirmed=false)=>({amount,direction,classification,currency,external_confirmed});
test('cash changes: append-only, safe classifications, owner scopes, no prior history',async()=>{
  assert.equal(kstDay(Date.parse('2026-01-31T15:01:00Z')),'2026-02-01');
  assert.equal(summarizeCashMovements(A,month).net_krw,null);
  assert.equal(summarizeCashMovements(A,'2020-01').entry_count,0);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  async function req(path,owner,method,body=user,actor=owner,key){
    const h={'X-Test-User':String(actor),'X-Portfolio-Owner':String(owner)};
    if(method!=='GET'&&method!=='DELETE')h['Content-Type']='application/json';
    if(key)h['Idempotency-Key']=key;
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/cash'+path,{method,headers:h,
      body:method==='GET'||method==='DELETE'?undefined:JSON.stringify(body)});
    return {status:res.status,data:await res.json()};
  }
  try{
    const r=await req('/',A,'POST',body('new',100));
    assert.equal(r.status,201);const id=r.data.id;
    assert.equal(summarizeCashMovements(A,month).net_krw,100);
    assert.equal((await req('/'+id,A,'PUT',body('renamed',100))).status,200);
    assert.equal(summarizeCashMovements(A,month).entry_count,1);
    const inc=delta(200,'add','external','KRW',true);
    const a=await req('/'+id+'/delta',A,'POST',inc,A,'fixture-delta-idempotent-123');
    assert.equal(a.status,200);assert.equal(a.data.balance,300);
    assert.deepEqual(await req('/'+id+'/delta',A,'POST',inc,A,'fixture-delta-idempotent-123'),a);
    assert.equal((await req('/'+id+'/delta',A,'POST',delta(1,'add','external'))).status,400);
    assert.equal((await req('/'+id+'/delta',A,'POST',delta(50,'subtract','transfer'))).status,200);
    assert.equal((await req('/'+original+'/delta',A,'POST',delta(50,'add','transfer'))).status,200);
    let s=summarizeCashMovements(A,month);assert.equal(s.net_krw,300);assert.equal(s.external_krw,200);assert.equal(s.transfer_krw,0);
    // Existing manual monthly contribution is not overwritten or added to verified cash audit.
    saveDraft(A,month,{contribution_krw:42});
    let m=reconciliation(A,month);
    assert.equal(m.contribution_krw,200);assert.equal(m.automatic.legacy_manual_values.contribution_krw,42);assert.equal(db.prepare('SELECT contribution_krw FROM monthly_reconciliations WHERE user_id=? AND month=?').get(A,month).contribution_krw,42);assert.equal(m.cash_movement.net_krw,300);
    assert.equal(m.opening.net_assets_krw,null);assert.equal(m.change_krw,null);
    assert.equal((await req('/'+id,A,'PUT',body('renamed',200))).status,200);
    assert.equal((await req('/'+id,A,'DELETE')).status,200);
    assert.equal(summarizeCashMovements(A,month).net_krw,50);
    // Repeated deletion and cross-owner requests must not record extra movements.
    assert.equal((await req('/'+id,A,'DELETE')).status,404);
    assert.equal((await req('/'+original+'/delta',B,'POST',delta(10,'add'))).status,404);
    db.prepare("INSERT INTO portfolio_shares(owner_user_id,shared_with_user_id,permission) VALUES (?,?,'view')").run(A,B);
    assert.equal((await req('/'+original+'/delta',A,'POST',delta(10,'add'),B)).status,403);
    assert.equal(summarizeCashMovements(B,month).entry_count,0);
    assert.equal(summarizeCashMovements(A,'2020-01').entry_count,0);
    const usd=await req('/',A,'POST',body('usd',1,'USD'));assert.equal(usd.status,201);
    assert.equal(summarizeCashMovements(A,month).net_krw,1450);
    fxStatus={rate:1400,status:'estimated'};
    await req('/'+usd.data.id+'/delta',A,'POST',delta(1,'add','unclassified','USD'));
    s=summarizeCashMovements(A,month);
    assert.equal(s.net_krw,null);assert.equal(s.known_net_krw,1450);assert.equal(s.unconverted_count,1);
    assert.equal(reconciliation(A,month).cash_movement.net_krw,null);
    assert.equal(reconciliation(A,month).contribution_krw,200);
    assert.equal(reconciliation(A,month).automatic.legacy_manual_values.contribution_krw,42);
  }finally{await new Promise(r=>server.close(r));db.close();}
});
