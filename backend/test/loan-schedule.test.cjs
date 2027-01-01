const test=require('node:test'),assert=require('node:assert/strict');
const L=require('../src/services/loanSchedule');
const example={as_of:'2027-01-31',balance_krw:1200000,annual_rate_percent:12,maturity_date:'2028-01-31'};
test('all amortization methods, month-end and zero rate',()=>{
  const expected={equal_payment:[94619,12000,106619],equal_principal:[100000,12000,112000],interest_only:[0,12000,12000]};
  for(const method of Object.keys(expected)){
    const s=L.schedule({...example,repayment_method:method});
    assert.equal(s.remaining_periods,12);
    assert.equal(s.next.due_date,'2027-02-28');
    assert.deepEqual([s.next.principal_krw,s.next.interest_krw,s.next.payment_krw],expected[method]);
    assert.equal(s.rows.reduce((x,r)=>x+r.principal_krw,0),example.balance_krw);
    assert.equal(s.rows.at(-1).estimated_remaining_krw,0);
    assert.ok(s.rows.every(r=>r.payment_krw===r.principal_krw+r.interest_krw));
    const zero=L.schedule({...example,annual_rate_percent:0,repayment_method:method});
    assert.ok(zero.rows.every(r=>r.interest_krw===0));
    assert.equal(zero.rows.reduce((x,r)=>x+r.principal_krw,0),example.balance_krw);
  }
  assert.equal(L.schedule({...example,repayment_method:null}).status,'unknown');
  assert.equal(L.schedule({...example,maturity_date:'2027-01-31',repayment_method:'equal_payment'}).status,'overdue_or_due');
  const manual=L.describe({...example,repayment_method:'equal_payment',monthly_payment_krw:12345});
  assert.equal(manual.payment_source,'recorded');assert.equal(manual.effective_monthly_payment_krw,12345);assert.equal(manual.loan_schedule.next.payment_krw,106619);
  assert.equal(L.describe({...example,repayment_method:null,monthly_payment_krw:null}).effective_monthly_payment_krw,null);
});
