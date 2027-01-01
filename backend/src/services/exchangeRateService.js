const { getUsdKrwQuote } = require('./fxService');
let cachedRate=1400, lastUpdatedAt=null, providerUpdatedAt=null, lastAttemptAt=null, lastAttemptStatus=null, source=null;
function getFxStatus(now=Date.now()) {
  const providerTime=providerUpdatedAt?Date.parse(providerUpdatedAt):null;
  let status='estimated';
  if(lastUpdatedAt) {
    status=now-lastUpdatedAt.getTime()>48*60*60*1000 || (providerTime!==null&&now-providerTime>48*60*60*1000)
      ? 'stale' : providerTime===null?'unknown':lastAttemptStatus==='error'?'cached':'recent';
  }
  return {rate:cachedRate,status,source,updated_at:providerUpdatedAt,fetched_at:lastUpdatedAt?.toISOString()||null,
    attempted_at:lastAttemptAt,attempt_status:lastAttemptStatus};
}
async function refreshExchangeRate() {
  const attempt=new Date().toISOString();
  try {
    const quote=await getUsdKrwQuote();
    if(lastAttemptAt&&lastAttemptAt>attempt) return getFxStatus();
    cachedRate=quote.rate;
    lastUpdatedAt=new Date();
    providerUpdatedAt=quote.updated_at;
    source=quote.source;
    lastAttemptAt=attempt;lastAttemptStatus='ok';
  }catch(err){
    if(!lastAttemptAt||lastAttemptAt<=attempt){lastAttemptAt=attempt;lastAttemptStatus='error';}
    console.error('환율 갱신 실패, 기존 값을 유지합니다:',err.message);
  }
  return getFxStatus();
}
function getCachedUsdKrwRate(){return cachedRate;}
function getLastUpdatedAt(){return lastUpdatedAt;}
function startExchangeRateRefresher(){refreshExchangeRate();setInterval(refreshExchangeRate,60*60*1000);}
module.exports={getCachedUsdKrwRate,getLastUpdatedAt,refreshExchangeRate,getFxStatus,startExchangeRateRefresher};
