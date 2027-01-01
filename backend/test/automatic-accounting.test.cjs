const test=require('node:test'),assert=require('node:assert/strict');
process.env.SQLITE_PATH=':memory:';
const fxPath=require.resolve('../src/services/exchangeRateService');
let rate=1000;
require.cache[fxPath]={id:fxPath,filename:fxPath,loaded:true,exports:{
 getFxStatus:()=>({rate,status:'recent',source:'fixture'}),getCachedUsdKrwRate:()=>rate,getLastUpdatedAt:()=>new Date()
}};
const {db,initSchema}=require('../src/db');
const A=require('../src/services/automaticAccounting');
const W=require('../src/services/wealthAccounting');
const Q=require('../src/services/quoteQuality');
const C=require('../src/services/cashMovement');
const day1=Date.parse('2020-01-31T12:00:00Z'),day2=Date.parse('2020-02-29T12:00:00Z');
test('verified automatic monthly attribution, external flows, allocation, immutable closure, history and unknowns',()=>{
 initSchema();
 const owner=db.prepare("INSERT INTO users(email,password_hash) VALUES('auto@example.invalid','fixture')").run().lastInsertRowid;
 const other=db.prepare("INSERT INTO users(email,password_hash) VALUES('other@example.invalid','fixture')").run().lastInsertRowid;
 const h=db.prepare("INSERT INTO holdings(user_id,symbol,name,asset_type,currency,quantity,avg_price) VALUES(?,'USDTEST','fixture','overseas_stock','USD',10,100)").run(owner).lastInsertRowid;
 const cash=db.prepare("INSERT INTO cash_accounts(user_id,account_name,currency,balance) VALUES(?,'fixture','KRW',1000000)").run(owner).lastInsertRowid;
 function quote(day,price){const at=new Date(day).toISOString();Q.recordQuote('USDTEST','overseas_stock',at.slice(0,10),price,at,'fixture',at);}
 quote(day1,100);
 const opening=A.capture(owner,day1);
 assert.equal(opening.complete,true);assert.equal(opening.total_krw,2000000);
 assert.equal(A.detail(other,'2020-01-31'),null);
 const trade=(date,qty,price,fx,type='buy')=>db.prepare('INSERT INTO transactions(user_id,symbol,asset_type,trade_type,quantity,price,trade_date,holding_id,fx_rate) VALUES(?,?,?,?,?,?,?,?,?)').run(owner,'USDTEST','overseas_stock',type,qty,price,date,h,fx);
 trade('2020-02-10',2,110,1050);
 db.prepare('UPDATE holdings SET quantity=12 WHERE id=?').run(h);
 rate=1100;quote(day2,120);
 const move=(delta,classification)=>{const before=db.prepare('SELECT * FROM cash_accounts WHERE id=?').get(cash);const after={...before,balance:before.balance+delta};db.prepare('UPDATE cash_accounts SET balance=? WHERE id=?').run(after.balance,cash);C.recordCashMovement({ownerId:owner,actorId:owner,accountId:cash,operation:'delta',before,after,classification,now:day2});};
 move(100000,'external');move(-20000,'transfer');move(5000,'correction');move(3000,'unclassified');
 const close=A.capture(owner,day2);
 assert.equal(close.complete,true);assert.equal(close.categories.overseas_stock,1584000);
 const r=W.reconciliation(owner,'2020-02',Date.parse('2020-03-01T12:00:00Z'));
 // local return (1440 - 1000 - 220)*1100 = 242000; total KRW return 1584000 - 1000000 - 231000 = 353000.
 assert.equal(r.automatic.investment_return_krw,242000);
 assert.equal(r.automatic.fx_krw,111000);assert.equal(r.automatic.total_investment_return_krw,353000);
 assert.equal(r.automatic.net_trade_capital_krw,231000);
 assert.equal(r.automatic.contribution_krw,100000);assert.equal(r.automatic.adjustment_krw,5000);
 assert.equal(r.automatic.cash_transfer_krw,-20000);assert.equal(r.automatic.cash_unclassified_krw,3000);
 assert.equal(r.automatic.allocation_source,'verified_detail');assert.equal(r.automatic.allocation_total_krw,2672000);
 assert.equal(r.change_krw,672000);assert.equal(r.unclassified_krw,214000);
 const oldManual=W.saveDraft(owner,'2020-02',{contribution_krw:123},Date.parse('2020-03-01T12:00:00Z'));
 assert.equal(oldManual.contribution_krw,100000);assert.equal(oldManual.automatic.legacy_manual_values.contribution_krw,123);
 const frozen=W.closeMonth(owner,owner,'2020-02',{confirm_unknown:true},Date.parse('2020-03-01T12:00:00Z'));
 trade('2020-02-20',1,100,1000); // backdated insertion after historical capture
 assert.deepEqual(W.reconciliation(owner,'2020-02',Date.parse('2020-03-01T12:00:00Z')),frozen);
 assert.equal(A.auditedReturn(owner,opening,close).investment_return_krw,undefined);
 assert.equal(A.detail(owner,'2020-01-31').total_krw,2000000);
 assert.equal(W.reconciliation(other,'2020-02',Date.parse('2020-03-01T12:00:00Z')).automatic.investment_return_krw,null);
 assert.equal(A.portfolioReturn(opening,close,[{holding_id:h,symbol:'USDTEST',asset_type:'overseas_stock',trade_type:'buy',quantity:2,price:110,fx_rate:null}]).investment_return_krw,undefined);
 assert.equal(A.portfolioReturn(opening,close,[]).investment_return_krw,undefined);
 const noQuote=day2+86400000*5;
 assert.equal(A.valuation(owner,noQuote).complete,false);
 // No previous-month boundary: a real earlier day provides strictly partial coverage.
 const partialOwner=db.prepare("INSERT INTO users(email,password_hash) VALUES('partial@example.invalid','fixture')").run().lastInsertRowid;
 db.prepare("INSERT INTO holdings(user_id,symbol,name,asset_type,currency,quantity,avg_price) VALUES(?,'KRWTEST','fixture','domestic_stock','KRW',2,100)").run(partialOwner);
 const mid=Date.parse('2020-02-15T12:00:00Z');
 function localQuote(day,price){const at=new Date(day).toISOString();Q.recordQuote('KRWTEST','domestic_stock',at.slice(0,10),price,at,'fixture',at);}
 localQuote(mid,100);A.capture(partialOwner,mid);
 localQuote(day2,130);A.capture(partialOwner,day2);
 const partial=W.reconciliation(partialOwner,'2020-02',Date.parse('2020-03-01T12:00:00Z'));
 assert.equal(partial.automatic.investment_coverage,'partial');
 assert.equal(partial.automatic.partial_from,'2020-02-15');assert.equal(partial.automatic.partial_captured_at,new Date(mid).toISOString());
 assert.equal(partial.automatic.investment_return_krw,60);assert.equal(partial.automatic.fx_krw,0);
 assert.match(partial.automatic.source_labels.investment_return_krw,/부분 손익/);
 assert.match(partial.automatic.coverage_note,/월 전체 수익이 아니/);
 const manualPartial=W.saveDraft(partialOwner,'2020-02',{investment_return_krw:77},Date.parse('2020-03-01T12:00:00Z'));
 assert.equal(manualPartial.automatic.investment_return_krw,77);assert.equal(manualPartial.automatic.partial_investment_return_krw,60);assert.equal(manualPartial.automatic.partial_preserves_manual,true);
 assert.equal(manualPartial.automatic.fx_krw,null);
 const onlyDay=db.prepare("INSERT INTO users(email,password_hash) VALUES('same-day@example.invalid','fixture')").run().lastInsertRowid;
 A.capture(onlyDay,day2);
 const noPartial=W.reconciliation(onlyDay,'2020-02',Date.parse('2020-03-01T12:00:00Z'));
 assert.equal(noPartial.automatic.investment_coverage,'unknown');assert.equal(noPartial.automatic.investment_return_krw,null);assert.equal(noPartial.automatic.partial_from,null);
 db.close();
});
