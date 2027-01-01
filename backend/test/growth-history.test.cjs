const test=require('node:test');
const assert=require('node:assert/strict');
process.env.SQLITE_PATH=':memory:';
const fxPath=require.resolve('../src/services/exchangeRateService');
require.cache[fxPath]={id:fxPath,filename:fxPath,loaded:true,exports:{
  getCachedUsdKrwRate:()=>1400,getLastUpdatedAt:()=>new Date(),
  getFxStatus:()=>({rate:1400,status:'recent',source:'fixture',updated_at:new Date().toISOString(),fetched_at:new Date().toISOString()}),
}};
const {db,initSchema}=require('../src/db');initSchema();
const {kstDay}=require('../src/services/cashMovement');
const express=require('express');
const app=express();
app.use((req,res,next)=>{req.session={userId:Number(req.get('X-Test-User'))};next();});
app.use('/api/net-worth-history',require('../src/routes/netWorthHistory'));
app.use('/api/summary',require('../src/routes/summary'));
const user=email=>db.prepare('INSERT INTO users(email,password_hash) VALUES(?,?)').run(email,'fixture-only').lastInsertRowid;
const A=user('history-a@example.invalid'),B=user('history-b@example.invalid');
const today=kstDay(),yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
test('history remains immutable when current real estate and debt representation change',async()=>{
  db.prepare('INSERT INTO real_estates(user_id,item_name,currency,balance) VALUES(?,?,?,?)').run(A,'property','KRW',600000000);
  db.prepare('INSERT INTO cash_accounts(user_id,account_name,currency,balance) VALUES(?,?,?,?)').run(A,'legacy signed cash','KRW',-1000000);
  db.prepare('INSERT INTO insurances(user_id,product_name,currency,balance) VALUES(?,?,?,?)').run(A,'insurance','KRW',5000000);
  const save=db.prepare('INSERT INTO net_worth_snapshots(user_id,snapshot_date,cash_total,real_estate_total,crypto_total,stock_total,insurance_total,total) VALUES(?,?,?,?,?,?,?,?)');
  save.run(A,yesterday,10,300000000,20,30,40,300000100);
  save.run(A,today,10,305000000,20,30,40,305000100);
  save.run(B,today,10,987654321,20,30,40,987654421);
  const stored=db.prepare('SELECT * FROM net_worth_snapshots ORDER BY id').all();
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  async function req(path,user,owner){let r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{headers:{'X-Test-User':String(user),'X-Portfolio-Owner':String(owner)}});return{status:r.status,data:await r.json(),cache:r.headers.get('cache-control'),day:r.headers.get('x-portfolio-as-of')};}
  try{
    let h=await req('net-worth-history?days=365',A,A);
    assert.equal(h.status,200);assert.equal(h.cache,'no-store');assert.equal(h.day,today);
    assert.equal(h.data.length,2);assert.equal(h.data[1].real_estate_total,305000000);
    assert.equal(h.data[1].source,'recorded');assert.equal(h.data[1].valuation_basis,'recorded_unverified');
    assert.equal((await req('net-worth-history?days=1',A,A)).data.length,1);
    const current=(await req('summary',A,A)).data;
    assert.equal(current.realEstate,600000000);assert.equal(current.cash,-1000000);
    assert.equal(current.insurance,5000000);assert.equal(current.total,604000000);
    assert.equal((await req('net-worth-history?days=365',B,A)).status,403);
    assert.equal((await req('net-worth-history?days=365',B,B)).data[0].real_estate_total,987654321);
    db.prepare("INSERT INTO portfolio_shares(owner_user_id,shared_with_user_id,permission) VALUES (?,?,'view')").run(A,B);
    assert.equal((await req('net-worth-history?days=365',B,A)).status,200);
    assert.deepEqual(db.prepare('SELECT * FROM net_worth_snapshots ORDER BY id').all(),stored);
  }finally{await new Promise(r=>server.close(r));db.close();}
});
