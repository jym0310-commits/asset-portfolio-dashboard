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
test('atomic trade cash settlement, same-currency scope, links and exact reversal',async()=>{
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const base='http://127.0.0.1:'+server.address().port+'/api/';
 async function req(route,method,body,key,actor=A,owner=A){const h={'X-Test-User':String(actor),'X-Portfolio-Owner':String(owner)};if(key)h['Idempotency-Key']=key;if(body!==undefined)h['Content-Type']='application/json';const r=await fetch(base+route,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,data:await r.json()};}
 const send=(route,method,body,key)=>req(route,method,body,key);
 try{
  const a=buy('005930',2,100,krw);
  const first=await send('holdings','POST',a,'settle-buy-fixture-one');
  assert.equal(first.status,201,JSON.stringify(first));assert.equal(balance(krw),800);
  const h=first.data.id,t=first.data.transaction_id;
  assert.equal(holding(h).quantity,2);assert.equal(first.data.settlement.settlement_delta,-200);
  assert.deepEqual(await send('holdings','POST',a,'settle-buy-fixture-one'),first);
  assert.equal(balance(krw),800);
  const before=events();
  assert.equal((await send('holdings','POST',buy('FAIL1',1,100,usd),'settle-invalid-currency')).status,400);
  assert.equal((await send('holdings','POST',buy('FAIL2',100,10,krw),'settle-insufficient-cash')).status,409);
  assert.equal((await send('holdings','POST',buy('FAIL3',1,1,foreign),'settle-foreign-account')).status,404);
  assert.equal((await send('holdings','POST',buy('FAIL4',1,1,krw))).status,400);
  assert.equal(balance(krw),800);assert.equal(balance(foreign),100000);assert.equal(events(),before);
  assert.equal(db.prepare("SELECT count(*) n FROM holdings WHERE symbol LIKE 'FAIL%'").get().n,0);
  db.prepare("INSERT INTO portfolio_shares(owner_user_id,shared_with_user_id,permission) VALUES (?,?,'view')").run(A,B);
  assert.equal((await req('holdings','POST',a,'settle-viewer-denied',B,A)).status,403);
  assert.equal((await send('cash/'+krw,'DELETE')).status,409);
  assert.equal((await send('cash/'+krw,'PUT',{account_name:'krw',currency:'USD',balance:800})).status,409);
  assert.equal((await send('holdings/'+h,'DELETE')).status,409);

  const sale=await send('transactions/sell','POST',sell(h,1,150,krw),'settle-sale-fixture-one');
  assert.equal(sale.status,201,JSON.stringify(sale));assert.equal(balance(krw),950);
  assert.equal(holding(h).quantity,1);
  assert.deepEqual(await send('transactions/sell','POST',sell(h,1,150,krw),'settle-sale-fixture-one'),sale);
  assert.equal(balance(krw),950);
  let list=(await send('transactions','GET')).data;
  assert.equal(list.find(r=>r.id===t).cash_account_id,krw);
  assert.equal(list.find(r=>r.id===t).cash_account_name,'krw');
  const edit=await send('transactions/'+t,'PUT',{quantity:2,price:110,trade_date:date},'settle-edit-buy-one');
  assert.equal(edit.status,200,JSON.stringify(edit));assert.equal(balance(krw),930);
  assert.equal(holding(h).avg_price,110);assert.equal(tx(sale.data.id).realized_pnl,40);
  assert.deepEqual(await send('transactions/'+t,'PUT',{quantity:2,price:110,trade_date:date},'settle-edit-buy-one'),edit);
  assert.equal(balance(krw),930);
  const editSale=await send('transactions/'+sale.data.id,'PUT',{quantity:1,price:160,trade_date:date},'settle-edit-sale-one');
  assert.equal(editSale.status,200);assert.equal(balance(krw),940);
  // Cannot detach old link or remove a buy that a later sale depends on.
  assert.equal((await send('transactions/'+t,'PUT',{quantity:2,price:110,trade_date:date,cash_account_id:null},'settle-immutable-link')).status,409);
  assert.equal((await send('transactions/'+t,'DELETE',undefined,'settle-delete-dependency')).status,409);
  assert.equal(balance(krw),940);assert.equal(tx(t).quantity,2);
  const delSale=await send('transactions/'+sale.data.id,'DELETE',undefined,'settle-delete-sale-one');
  assert.equal(delSale.status,200);assert.equal(balance(krw),780);assert.equal(holding(h).quantity,2);
  assert.deepEqual(await send('transactions/'+sale.data.id,'DELETE',undefined,'settle-delete-sale-one'),delSale);
  const delBuy=await send('transactions/'+t,'DELETE',undefined,'settle-delete-buy-one');
  assert.equal(delBuy.status,200);assert.equal(balance(krw),1000);assert.equal(holding(h).quantity,0);
  assert.equal(db.prepare('SELECT count(*) n FROM trade_cash_links').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM trade_cash_settlement_events').get().n,6);
  let movement=summarizeCashMovements(A,kstDay().slice(0,7));
  assert.equal(movement.transfer_krw,0);assert.equal(movement.external_krw,0);assert.equal(movement.entry_count,6);
  assert.equal(db.prepare("SELECT count(*) n FROM cash_balance_movements WHERE classification!='transfer'").get().n,0);
  assert.equal(db.prepare("SELECT count(*) n FROM trade_cash_settlement_events WHERE cash_movement_id IS NULL").get().n,0);

  const legacy=await send('holdings','POST',buy('LEGACY',1,100));
  assert.equal(legacy.status,201);assert.equal(balance(krw),1000);assert.equal(legacy.data.settlement,null);
  assert.equal((await send('transactions/'+legacy.data.transaction_id,'PUT',{quantity:1,price:100,trade_date:date,cash_account_id:krw},'settle-no-retro-link')).status,409);
  const foreignBuy=await send('holdings','POST',buy('USDTEST',2,100,usd,'overseas_stock','USD'),'settle-usd-buy-one');
  assert.equal(foreignBuy.status,201);assert.equal(balance(usd),300);assert.equal(balance(krw),1000);
  const coin=await send('holdings','POST',buy('KRW-TEST',0.5,100,krw,'crypto'),'settle-coin-buy-one');
  assert.equal(coin.status,201);assert.equal(balance(krw),950);
  const coinSale=await send('transactions/sell','POST',sell(coin.data.id,0.5,120,krw),'settle-coin-sale-one');
  assert.equal(coinSale.status,201);assert.equal(balance(krw),1010);
  // If proceeds were spent, reversing a sale cannot create a negative balance.
  db.prepare('UPDATE cash_accounts SET balance=10 WHERE id=?').run(krw);
  assert.equal((await send('transactions/'+coinSale.data.id,'DELETE',undefined,'settle-reverse-insufficient')).status,409);
  assert.equal(balance(krw),10);assert.equal(holding(coin.data.id).quantity,0);assert.ok(tx(coinSale.data.id));
 }finally{await new Promise(r=>server.close(r));db.close();}
});
