const express=require('express');
const {db}=require('../db');
const {requireAuth}=require('../middleware/requireAuth');
const {resolveOwner}=require('../middleware/resolveOwner');
const {withMutation}=require('../services/tradeIntegrity');
const A=require('../services/wealthAccounting');
function privateRouter(){
  const router=express.Router();
  router.use(requireAuth,resolveOwner,(req,res,next)=>{res.set('Cache-Control','no-store');next();});
  return router;
}
function idParam(value){
  if(typeof value!=='string'||!/^[1-9]\d*$/.test(value)||!Number.isSafeInteger(Number(value)))
    throw A.issue('INVALID_ID','올바른 항목을 선택해주세요.');
  return Number(value);
}
function failure(res,e){
  if(e.status&&e.status>=400&&e.status<500){
    const messages={
      MUTATION_CONFLICT:'이전 저장 요청과 내용이 다릅니다. 등록 결과를 확인해주세요.',
      INVALID_TRADE:'올바른 저장 요청 키를 사용해주세요.',
    };
    return res.status(e.status).json({code:e.code||e.message,error:messages[e.message]||e.message});
  }
  console.error('Wealth accounting failure:',e.code||e.name);
  return res.status(500).json({code:'ACCOUNTING_ERROR',error:'자산 계산 또는 저장 중 오류가 발생했습니다.'});
}
const handle=fn=>(req,res)=>{try{return fn(req,res);}catch(e){return failure(res,e);}};

const wealthRouter=privateRouter();
wealthRouter.get('/',handle((req,res)=>{
  const asOf=A.validDate(req.query.as_of??A.kstDate());
  return res.json(A.wealth(req.ownerId,asOf));
}));

const liabilitiesRouter=privateRouter();
liabilitiesRouter.get('/',handle((req,res)=>{
  const asOf=A.validDate(req.query.as_of??A.kstDate());
  const data=A.debtAsOf(req.ownerId,asOf), assets=A.wealth(req.ownerId,asOf);
  return res.json({...data,legacy_negative_asset_count:assets.legacy_negative_asset_count,coverage_warning:assets.coverage_warning});
}));
liabilitiesRouter.get('/:id/history',handle((req,res)=>res.json(A.debtHistory(req.ownerId,idParam(req.params.id)))));
liabilitiesRouter.post('/',handle((req,res)=>{
  const value=A.valueDebt(req.body),actor=Number(req.session.userId);
  const result=withMutation(req,'liability-add',()=>A.recordDebt(req.ownerId,actor,value));
  return res.status(201).json(result);
}));
liabilitiesRouter.put('/:id',handle((req,res)=>{
  const id=idParam(req.params.id),value=A.valueDebt(req.body),actor=Number(req.session.userId);
  return res.json(withMutation(req,'liability-revise-'+id,()=>A.recordDebt(req.ownerId,actor,value,id)));
}));

const reconciliationRouter=privateRouter();
reconciliationRouter.get('/',handle((req,res)=>{
  const items=db.prepare('SELECT month,status,change_krw,unclassified_krw,closed_at,opening_net_assets_krw,closing_net_assets_krw FROM monthly_reconciliations WHERE user_id=? ORDER BY month DESC LIMIT 120').all(req.ownerId);
  return res.json({items});
}));
reconciliationRouter.get('/:month',handle((req,res)=>res.json(A.reconciliation(req.ownerId,req.params.month))));
reconciliationRouter.put('/:month',handle((req,res)=>{
  const month=req.params.month;
  A.monthRange(month);
  return res.json(withMutation(req,'reconciliation-'+month,()=>A.saveDraft(req.ownerId,month,req.body)));
}));
reconciliationRouter.post('/:month/close',handle((req,res)=>{
  return res.json(A.closeMonth(req.ownerId,Number(req.session.userId),req.params.month,req.body||{}));
}));
module.exports={wealthRouter,liabilitiesRouter,reconciliationRouter};
