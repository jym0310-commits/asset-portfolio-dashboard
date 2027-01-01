const FX_API_URL = 'https://open.er-api.com/v6/latest/USD';
async function getUsdKrwQuote() {
  const res = await fetch(FX_API_URL);
  if (!res.ok) throw new Error(`환율 조회 실패 (${res.status})`);
  const data=await res.json(), rate=Number(data?.rates?.KRW);
  if (!Number.isFinite(rate)||rate<=0) throw new Error('환율 응답에 유효한 KRW 값이 없습니다.');
  const timestamp=Number(data?.time_last_update_unix);
  const updatedAt=timestamp>0&&Number.isFinite(timestamp)&&timestamp<Date.now()/1000+60 ? new Date(timestamp*1000).toISOString():null;
  return {rate,updated_at:updatedAt,source:'ExchangeRate-API (일별)'};
}
async function getUsdKrwRate() { return (await getUsdKrwQuote()).rate; }
module.exports={getUsdKrwRate,getUsdKrwQuote};
