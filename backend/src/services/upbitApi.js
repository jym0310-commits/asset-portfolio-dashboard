// Upbit public ticker. Preserve the numeric price-map interface for other callers.
const UPBIT_TICKER_URL='https://api.upbit.com/v1/ticker';
async function getTickerQuotes(markets) {
  if(!markets?.length)return {};
  const res=await fetch(`${UPBIT_TICKER_URL}?markets=${markets.map(encodeURIComponent).join(',')}`);
  if(!res.ok)throw new Error(`Upbit 시세 조회 실패 (${res.status})`);
  const data=await res.json(), result=Object.create(null);
  if(!Array.isArray(data))throw new Error('Upbit 시세 응답 형식이 올바르지 않습니다.');
  for(const item of data){
    const price=item.trade_price, stamp=item.trade_timestamp;
    if(typeof price!=='number'||!Number.isFinite(price)||price<=0)continue;
    const observed_at=typeof stamp==='number'&&Number.isFinite(stamp)&&stamp>0&&stamp<Date.now()+60000?new Date(stamp).toISOString():null;
    result[item.market]={price,observed_at};
  }
  return result;
}
async function getTickerPrices(markets){
  return Object.fromEntries(Object.entries(await getTickerQuotes(markets)).map(([symbol,q])=>[symbol,q.price]));
}
module.exports={getTickerPrices,getTickerQuotes};
