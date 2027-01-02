const test=require('node:test');
const assert=require('node:assert/strict');
process.env.SQLITE_PATH=':memory:';
function stub(file,exports){const p=require.resolve('../src/services/'+file);require.cache[p]={id:p,filename:p,loaded:true,exports};}
stub('exchangeRateService',{getCachedUsdKrwRate:()=>1400,getLastUpdatedAt:()=>new Date(),getFxStatus:()=>({rate:1400,status:'recent',source:'fixture',updated_at:new Date().toISOString()}),refreshExchangeRate:async()=>({rate:1400,status:'recent'})});
const {db,initSchema}=require('../src/db');initSchema();
const {summarizeCashMovements,kstDay}=require('../src/services/cashMovement');
const express=require('express'),app=express();app.use(express.json());
app.use((req,res,next)=>{req.session={userId:Number(req.get('X-Test-User'))};next();});
for(const route of ['holdings','transactions','cash'])app.use('/api/'+route,require('../src/routes/'+route));
const user=email=>db.prepare('INSERT INTO users(email,password_hash) VALUES(?,?)').run(email,'fixture-only').lastInsertRowid;
const A=user('settle-a@example.invalid'),B=user('settle-b@example.invalid');
const account=(u,name,currency,balance)=>db.prepare('INSERT INTO cash_accounts(user_id,account_name,currency,balance) VALUES(?,?,?,?)').run(u,name,currency,balance).lastInsertRowid;
const krw=account(A,'krw','KRW',1000),usd=account(A,'usd','USD',500),foreign=account(B,'other','KRW',100000);
const balance=id=>db.prepare('SELECT balance FROM cash_accounts WHERE id=?').get(id).balance;
const holding=id=>db.prepare('SELECT * FROM holdings WHERE id=?').get(id);
const tx=id=>db.prepare('SELECT * FROM transactions WHERE id=?').get(id);
const events=()=>db.prepare('SELECT count(*) n FROM portfolio_attribution_events').get().n;
const date='2026-01-01';
const buy=(symbol,qty,price,cash_account_id,asset_type='domestic_stock',currency='KRW')=>({symbol,name:'fixture',asset_type,currency,institution:'demo',purchase_date:date,quantity:qty,avg_price:price,...(cash_account_id===undefined?{}:{cash_account_id})});
const sell=(holding_id,qty,price,cash_account_id)=>({holding_id,quantity:qty,price,trade_date:date,cash_account_id});
test('record-only trades do not change cash; historical links require explicit confirmation',async()=>{
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const base='http://127.0.0.1:'+server.address().port+'/api/';
 async function send(route,method,body,key,confirm=false){const h={'X-Test-User':String(A),'X-Portfolio-Owner':String(A)};if(key)h['Idempotency-Key']=key;if(confirm)h['X-Confirm-Legacy-Settlement']='yes';if(body!==undefined)h['Content-Type']='application/json';const r=await fetch(base+route,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,data:await r.json()};}
 try{
  const before=events();
  const rejected=await send('holdings','POST',buy('STALE',2,100,krw),'disabled-buy-fixture');
  assert.equal(rejected.status,409);assert.equal(balance(krw),1000);assert.equal(events(),before);
  assert.equal(db.prepare("SELECT count(*) n FROM holdings WHERE symbol='STALE'").get().n,0);
  const first=await send('holdings','POST',buy('005930',2,100),'record-only-buy-fixture');
  assert.equal(first.status,201,JSON.stringify(first));assert.equal(first.data.settlement,null);assert.equal(balance(krw),1000);
  const h=first.data.id,t=first.data.transaction_id;
  assert.equal(holding(h).quantity,2);
  const rejectedSale=await send('transactions/sell','POST',sell(h,1,150,krw),'disabled-sell-fixture');
  assert.equal(rejectedSale.status,409);assert.equal(balance(krw),1000);assert.equal(holding(h).quantity,2);
  const sale=await send('transactions/sell','POST',sell(h,1,150,null),'record-only-sale-fixture');
  assert.equal(sale.status,201,JSON.stringify(sale));assert.equal(balance(krw),1000);assert.equal(holding(h).quantity,1);
  assert.equal((await send('transactions/'+sale.data.id,'PUT',{quantity:1,price:160,trade_date:date},'record-only-edit-fixture')).status,200);
  assert.equal((await send('transactions/'+sale.data.id,'DELETE',undefined,'record-only-delete-fixture')).status,200);
  assert.equal(balance(krw),1000);assert.equal(holding(h).quantity,2);
  const foreignBuy=await send('holdings','POST',buy('USDTEST',2,100,undefined,'overseas_stock','USD'),'record-only-usd-test');
  assert.equal(foreignBuy.status,201);assert.equal(balance(usd),500);
  const coin=await send('holdings','POST',buy('KRW-TEST',0.5,100,undefined,'crypto'),'record-only-coin-test');
  assert.equal(coin.status,201);assert.equal(balance(krw),1000);assert.equal(balance(foreign),100000);
  assert.equal(db.prepare('SELECT count(*) n FROM trade_cash_links').get().n,0);
  // Reproduce a link already recorded before this release (not a production HTTP path).
  const {attachTrade}=require('../src/services/tradeSettlement');
  db.transaction(()=>attachTrade({ownerId:A,session:{userId:A},get:name=>name==='Idempotency-Key'?'legacy-fixture-key-01':undefined},t,krw,'KRW','buy',2,100))();
  assert.equal(balance(krw),800);
  assert.equal((await send('transactions','GET')).data.find(r=>r.id===t).cash_account_id,krw);
  assert.equal((await send('transactions/'+t,'PUT',{quantity:2,price:110,trade_date:date},'legacy-edit-not-confirmed')).status,409);
  assert.equal((await send('transactions/'+t,'DELETE',undefined,'legacy-delete-not-confirmed')).status,409);
  assert.equal(balance(krw),800);assert.equal(tx(t).price,100);
  const edit=await send('transactions/'+t,'PUT',{quantity:2,price:110,trade_date:date},'legacy-edit-confirmed-key',true);
  assert.equal(edit.status,200,JSON.stringify(edit));assert.equal(balance(krw),780);
  const remove=await send('transactions/'+t,'DELETE',undefined,'legacy-delete-confirmed-key',true);
  assert.equal(remove.status,200,JSON.stringify(remove));assert.equal(balance(krw),1000);
  assert.equal(db.prepare('SELECT count(*) n FROM trade_cash_links').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM trade_cash_settlement_events').get().n,3);
  assert.equal(summarizeCashMovements(A,kstDay().slice(0,7)).external_krw,0);
 }finally{await new Promise(r=>server.close(r));db.close();}
});
