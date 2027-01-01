'use strict';
// Constant-rate illustration anchored at the recorded balance date. No DB writes.
const methods = ['equal_payment','equal_principal','interest_only'];
function error(message){return Object.assign(new Error(message),{code:'INVALID_LOAN_TERMS',status:400});}
function normalizeTerms(body, asOf, krw) {
  const rateRaw=body.annual_rate_percent;
  const annual_rate_percent=rateRaw===null||rateRaw===undefined||rateRaw===''?null:
    (typeof rateRaw==='number'||(typeof rateRaw==='string'&&/^\d+(\.\d{1,6})?$/.test(rateRaw)))?Number(rateRaw):NaN;
  if(annual_rate_percent!==null&&(!Number.isFinite(annual_rate_percent)||annual_rate_percent<0||annual_rate_percent>100||Math.abs(annual_rate_percent*1e6-Math.round(annual_rate_percent*1e6))>1e-6))throw error('연 이자율은 0~100% (소수점 6자리 이하)로 입력해주세요.');
  const maturity_date=body.maturity_date||null;
  if(maturity_date!==null){
    if(typeof maturity_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(maturity_date)||maturity_date<'1900-01-01'||maturity_date>'2200-12-31')throw error('유효한 만기일을 입력해주세요.');
    const d=new Date(maturity_date+'T00:00:00Z');
    if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==maturity_date)throw error('유효한 만기일을 입력해주세요.');
  }
  const repayment_method=body.repayment_method||null;
  if(repayment_method!==null&&!methods.includes(repayment_method))throw error('올바른 상환 방식을 선택해주세요.');
  const actual_principal_krw=krw(body.actual_principal_krw,{nullable:true,label:'확인한 상환 원금'});
  const actual_interest_krw=krw(body.actual_interest_krw,{nullable:true,label:'확인한 이자'});
  if(actual_principal_krw!==null||actual_interest_krw!==null){
    const actual=krw(body.monthly_payment_krw,{nullable:true,label:'실제 상환액'});
    if(actual===null||actual_principal_krw===null||actual_interest_krw===null||actual!==actual_principal_krw+actual_interest_krw)
      throw error('실제 월 상환액과 원금·이자를 모두 입력하고 합계를 일치시켜 주세요.');
  }
  return {annual_rate_percent,maturity_date,repayment_method,actual_principal_krw,actual_interest_krw};
}
function schedule(row, maxRows=12){
  const asOf=row.as_of,balance=row.balance_krw,rate=row.annual_rate_percent, maturity=row.maturity_date,method=row.repayment_method;
  if(!asOf||balance===null||balance===undefined)return {status:'unknown',reason:'잔액 기준일 자료 없음',rows:[]};
  if(balance===0)return {status:'paid',reason:'잔액 0원',rows:[]};
  if(rate===null||rate===undefined||!maturity||!methods.includes(method))return {status:'unknown',reason:'금리·만기일·상환 방식 필요',rows:[]};
  if(maturity<=asOf)return {status:'overdue_or_due',reason:'만기일 도래 또는 경과 · 은행 확인 필요',rows:[]};
  const end=new Date(maturity+'T00:00:00Z'),anchor=new Date(asOf+'T00:00:00Z');
  const endIndex=end.getUTCFullYear()*12+end.getUTCMonth(),start=anchor.getUTCFullYear()*12+anchor.getUTCMonth();
  const day=end.getUTCDate();
  function due(index){const y=Math.floor(index/12),m=index%12,dd=Math.min(day,new Date(Date.UTC(y,m+1,0)).getUTCDate());return new Date(Date.UTC(y,m,dd)).toISOString().slice(0,10);}
  let first=start;if(due(first)<=asOf)first++;
  const periods=endIndex-first+1;
  if(periods<1||periods>3600)return {status:'unknown',reason:'잔여 회차 확인 필요',rows:[]};
  const r=rate/1200, fixedPayment=r===0?balance/periods:balance*r/(-Math.expm1(-periods*Math.log1p(r)));
  const equalPrincipal=balance/periods;
  let remaining=balance;const rows=[];
  for(let i=0;i<Math.min(periods,maxRows)&&remaining>0;i++){
    const interest=Math.round(remaining*r),final=i===periods-1;
    let principal=final?remaining:method==='interest_only'?0:method==='equal_principal'?Math.min(remaining,Math.round(equalPrincipal)):Math.min(remaining,Math.max(0,Math.round(fixedPayment)-interest));
    if(!final&&principal>=remaining&&remaining>0)principal=Math.max(0,remaining-1); // final payment remains explicit; rounding adjustment there
    const total=principal+interest;
    if(!Number.isSafeInteger(total))return {status:'unknown',reason:'금액 범위 초과',rows:[]};
    rows.push({due_date:due(first+i),principal_krw:principal,interest_krw:interest,payment_krw:total,estimated_remaining_krw:remaining-principal});
    remaining-=principal;
  }
  return {status:'estimated',remaining_periods:periods,next:rows[0]||null,rows,assumption:'기준일 이후 만기일의 일자(말일 보정)에 매월 상환한다고 가정. 현재 금리 고정·월 이율·원 단위 반올림, 마지막 회차 정산. 일할이자·수수료·중도상환·금리변동 미반영. 실제 잔액은 변경하지 않습니다.'};
}
function describe(row){
  const projected=schedule(row);
  const manual=row.monthly_payment_krw!==null&&row.monthly_payment_krw!==undefined;
  return {...row,loan_schedule:projected,
    payment_source:manual?'recorded':projected.next?'estimated':row.balance_krw===0?'paid':'unknown',
    effective_monthly_payment_krw:manual?row.monthly_payment_krw:projected.next?.payment_krw??(row.balance_krw===0?0:null),
  };
}
module.exports={normalizeTerms,schedule,describe};
