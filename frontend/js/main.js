// API는 같은 서버(Express)에서 정적 파일과 함께 서빙되므로 상대경로만 써도 됩니다.
const API_BASE = '/api';

let activePortfolioOwnerId=null;
async function portfolioFetch(url,options={}){
 if(!activePortfolioOwnerId)throw new Error('포트폴리오를 먼저 선택해주세요.');
 const headers=new Headers(options.headers||{});headers.set('X-Portfolio-Owner',String(activePortfolioOwnerId));
 if(options.method==='POST'&&modalOperationId&&['/api/holdings','/api/transactions/sell','/api/cash','/api/real-estate'].includes(String(url)))headers.set('Idempotency-Key',modalOperationId);
 const res=await fetch(url,{...options,headers});
 if(!res.ok&&[400,403].includes(res.status)){
   const err=await res.clone().json().catch(()=>({}));
   if(err.code==='PORTFOLIO_PERMISSION_REVOKED'||err.code==='PORTFOLIO_CONTEXT_REQUIRED')throw new Error(err.error||'포트폴리오 권한을 다시 확인해주세요.');
 }
 return res;
}
async function requireSaved(res){if(!res.ok){const e=await res.json().catch(()=>({}));throw new Error(e.error||'저장에 실패했습니다. 입력값을 확인해주세요.');}return res;}


const CATEGORY_COLORS = {
  cash: '#a855f7',
  realEstate: '#ec4899',
  crypto: '#22d3ee',
  stock: '#eab308',
  insurance: '#22c55e',
};

const CATEGORY_LABELS = {
  cash: '현금',
  realEstate: '부동산',
  crypto: '코인',
  stock: '주식',
  insurance: '보험',
};

const SECTOR_COLORS = {
  '배당주': '#3b82f6',
  '기술주': '#f43f5e',
  'S&P500': '#eab308',
  '미분류': '#6b7280',
};

function formatKRW(value) {
  return Math.round(value).toLocaleString('ko-KR');
}

function formatPrice(value, currency) {
  if (!Number.isFinite(value)) return '—';
  if (currency === 'USD') {
    return `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `${formatKRW(value)}원`;
}

// Quote information refers to retrieval time, not a promise of a live exchange trade.
function quoteTime(value) {
  if(!value)return '';
  const d=new Date(value);
  return Number.isFinite(+d)?d.toLocaleString('ko-KR',{timeZone:'Asia/Seoul',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})+' KST':'';
}
const FX_LABELS={recent:'일별 환율',stale:'오래된 환율',cached:'환율 갱신 실패 · 이전 값',unknown:'환율 기준시각 미확인',estimated:'환율 추정치',unsupported:'환산 불가',not_needed:'원화'};
function quoteBadge(r){
  const label={recent:'최근 조회',stale:'이전 시세',legacy:'조회시각 미확인',missing:'시세 없음 · 매입가 추정'}[r.quote_status]||'조회시각 미확인';
  const status=r.quote_refresh_status==='error'?' · 갱신 실패':'';
  const meta=[r.quote_source||'출처 미확인',r.quote_status==='legacy'?r.last_price_date:quoteTime(r.quote_fetched_at),r.quote_observed_at?'거래 '+quoteTime(r.quote_observed_at):r.quote_source==='한국투자증권'?'체결시각 미제공':''].filter(Boolean).join(' · ');
  return '<span class="symbol-sub">'+escapeHtml(label+status)+'</span><span class="symbol-sub">'+escapeHtml(meta)+'</span>';
}
function fxBadge(r){
  if(r.currency!=='USD')return '';
  const details=[FX_LABELS[r.fx_status]||'환율 미확인',Number.isFinite(r.fx_rate)?formatPrice(r.fx_rate,'KRW')+'/USD':'',r.fx_source,quoteTime(r.fx_updated_at),r.cost_fx_estimated?'매입환율 미확인':''].filter(Boolean).join(' · ');
  return '<span class="symbol-sub">'+escapeHtml(details)+'</span>';
}
function signedAmount(v){return Number.isFinite(v)?(v>0?'+':'')+formatKRW(v)+'원':'확인 불가';}
function signedPercent(v){return Number.isFinite(v)?(v>0?'+':'')+v.toFixed(2)+'%':'—';}
function profitClass(v){return Number.isFinite(v)&&v!==0?(v>0?'value-up':'value-down'):'';}
function valuationText(r){return Number.isFinite(r.current_total_krw)?(r.valuation_estimated?'약 ':'')+formatKRW(r.current_total_krw)+'원':'환산 불가';}
function profitHtml(r){
  const text=Number.isFinite(r.profit_krw)?(r.valuation_estimated?'추정 ':'')+signedPercent(r.profit_rate_krw)+'<span class="profit-amount">'+signedAmount(r.profit_krw)+'</span>':'<span class="symbol-sub">원화손익 확인 불가</span>';
  const local=r.currency==='USD'?'<span class="symbol-sub">USD '+signedPercent(r.profit_rate)+'</span>':'';
  return text+local;
}
function groupMetrics(items){
  const all=items.every(r=>Number.isFinite(r.profit_krw)&&Number.isFinite(r.cost_total_krw));
  const val=items.reduce((s,r)=>s+(r.current_total_krw||0),0);
  const cost=items.reduce((s,r)=>s+(r.cost_total_krw||0),0);
  const profit=all?items.reduce((s,r)=>s+r.profit_krw,0):null;
  const localCost=items.reduce((s,r)=>s+(r.cost_total||0),0);
  const localProfit=items.every(r=>Number.isFinite(r.profit))?items.reduce((s,r)=>s+r.profit,0):null;
  return {current_total_krw:val,valuation_estimated:items.some(r=>r.valuation_estimated),profit_krw:profit,
    profit_rate_krw:all&&cost>0?100*profit/cost:null,
    profit_rate:localProfit!==null&&localCost>0?100*localProfit/localCost:null,currency:items[0]?.currency};
}

// 사용자가 입력한 텍스트(계좌명, 종목명 등)를 화면에 그릴 때 스크립트가 실행되지 않도록 이스케이프합니다.
// 공유 기능이 있어서, 다른 사람이 입력한 이름이 내 화면에도 그려질 수 있어 특히 중요합니다.
function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 각 테이블의 행 데이터를 id로 찾아쓰기 위한 캐시입니다.
// (수정/매도 버튼에서 데이터를 JSON으로 통째로 onclick 속성에 박아넣으면
//  이름에 작은따옴표가 섞였을 때 속성이 깨지면서 스크립트가 삽입될 수 있어, 이 방식으로 피합니다.)
let cashRowCache = {};
let realEstateRowCache = {};
let cryptoRowCache = {};
let holdingsRowCache = {};
let txRowCache = {};

/* ---------------------------------------------------------
   차트 인스턴스 (재렌더링 시 destroy 후 재생성하기 위해 보관)
--------------------------------------------------------- */
let allocationChartInstance = null;
let growthChartInstance = null;
let sectorChartInstance = null;
let stockGrowthChartInstance = null;
let stockDetailChartInstance = null;
let stockDetailCurrentRow = null;

/* ---------------------------------------------------------
   상단 요약 카드 + 자산 배분 도넛차트
--------------------------------------------------------- */
/* ---------------------------------------------------------
   상단 시장 지표 티커 (코스피/나스닥/환율/비트코인)
--------------------------------------------------------- */
async function loadMarketTicker() {
  try {
    const res = await fetch('/api/market/overview');
    if (!res.ok) throw new Error('market overview API 응답 오류');
    const data = await res.json();

    renderTickerItem('tickerKospi', data.kospi, (v) =>
      v.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
    renderTickerItem(
      'tickerNasdaq',
      data.nasdaq,
      (v) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      false
    );
    renderTickerItem(
      'tickerUsdKrw',
      data.usdKrw,
      (v) => `${v.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}원`,
      false
    );
    renderTickerItem('tickerBitcoin', data.bitcoin, (v) => `${formatKRW(v)}원`, false);
  } catch (err) {
    console.error('시장 지표 로딩 실패:', err);
  }
}

function renderTickerItem(elementId, info, formatValue, showChange = true) {
  const container = document.getElementById(elementId);
  const valueEl = container.querySelector('.ticker-value');
  const changeEl = container.querySelector('.ticker-change');

  if (!info || info.status !== 'ok') {
    valueEl.textContent = '조회 실패';
    changeEl.textContent = '-';
    changeEl.className = 'ticker-change';
    if (info?.error) {
      console.error(`[${elementId}] 시장 지표 조회 실패:`, info.error);
    }
    return;
  }

  valueEl.textContent = formatValue(info.price);
  if(info.fx_status){changeEl.textContent=FX_LABELS[info.fx_status]||'환율 미확인';changeEl.title=[info.source,quoteTime(info.updated_at),quoteTime(info.fetched_at)].filter(Boolean).join(' · ');return;}

  if (!showChange || info.change === undefined || info.change === null || Number.isNaN(Number(info.change))) {
    changeEl.textContent = '-';
    changeEl.className = 'ticker-change';
    return;
  }

  const change = Number(info.change);
  const changeRate = Number(info.changeRate);
  const arrow = change > 0 ? '▲' : change < 0 ? '▼' : '-';
  const sign = change > 0 ? '+' : '';
  changeEl.textContent = `${arrow}${Math.abs(change).toFixed(2)} (${sign}${changeRate.toFixed(2)}%)`;
  changeEl.className = `ticker-change ${change > 0 ? 'up' : change < 0 ? 'down' : ''}`;
}

async function loadEconomicCalendar() {
  const valueEl = document.querySelector('#tickerCalendar .ticker-value-calendar');
  try {
    const res = await fetch('/api/economic-calendar?days=14');
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || '경제일정 API 응답 오류');
    }
    const events = await res.json();

    if (events.length === 0) {
      valueEl.textContent = '예정된 발표 없음';
      valueEl.title = '';
      return;
    }

    const preview = events
      .slice(0, 2)
      .map((e) => {
        const [, month, day] = e.date.split('-');
        return `${Number(month)}/${Number(day)} ${e.title}`;
      })
      .join(' · ');

    const extra = events.length > 2 ? ` 외 ${events.length - 2}건` : '';
    valueEl.textContent = `${preview}${extra}`;
    valueEl.title = events
      .map((e) => {
        const [, month, day] = e.date.split('-');
        return `${Number(month)}/${Number(day)} ${e.title}`;
      })
      .join('\n');
  } catch (err) {
    console.error('경제일정 로딩 실패:', err);
    valueEl.textContent = '불러오기 실패';
    valueEl.title = err.message;
  }
}

/* ---------------------------------------------------------
   연도별 재무 목표
--------------------------------------------------------- */
function setupGoalYearSelect() {
  const select = document.getElementById('goalYearSelect');
  const currentYear = new Date().getFullYear();
  const years = [];
  for (let y = currentYear - 2; y <= currentYear + 20; y++) {
    years.push(y);
  }
  select.innerHTML = years.map((y) => `<option value="${y}">${y}년</option>`).join('');
  select.value = String(currentYear);
}

// 입력창에 숫자를 입력하는 동안 실시간으로 콤마(1,000단위 구분자)를 붙여줍니다.
function setupGoalInputFormatting() {
  const input = document.getElementById('goalTargetInput');
  input.addEventListener('input', () => {
    const digitsOnly = input.value.replace(/[^0-9]/g, '');
    input.value = digitsOnly ? Number(digitsOnly).toLocaleString('ko-KR') : '';
  });
}

function parseGoalInputValue() {
  const input = document.getElementById('goalTargetInput');
  return Number(input.value.replace(/[^0-9]/g, ''));
}

async function loadFinancialGoal() {
  const select = document.getElementById('goalYearSelect');
  const year = select.value;
  const input = document.getElementById('goalTargetInput');
  const fillEl = document.getElementById('goalProgressFill');
  const textEl = document.getElementById('goalProgressText');

  try {
    const res = await portfolioFetch(`${API_BASE}/financial-goals/${year}`);
    if (!res.ok) throw new Error('재무목표 API 응답 오류');
    const data = await res.json();

    input.value = data.target_amount ? Math.round(data.target_amount).toLocaleString('ko-KR') : '';

    if (!data.target_amount) {
      fillEl.style.width = '0%';
      textEl.innerHTML = `현재 자산 <span class="goal-highlight">${formatKRW(data.current_total)}원</span> · 목표를 설정해주세요.`;
      return;
    }

    const rate = Math.max(0, data.progress_rate);
    fillEl.style.width = `${Math.min(rate, 100)}%`;

    if (data.remaining_amount <= 0) {
      textEl.innerHTML = `🎉 목표 달성! 현재 <span class="goal-highlight">${formatKRW(data.current_total)}원</span> (목표 ${formatKRW(data.target_amount)}원, ${rate}%)`;
    } else {
      textEl.innerHTML = `현재 <span class="goal-highlight">${formatKRW(data.current_total)}원</span> / 목표 ${formatKRW(data.target_amount)}원 (${rate}%) · 남은 금액 <span class="goal-highlight">${formatKRW(data.remaining_amount)}원</span>`;
    }
  } catch (err) {
    console.error('재무목표 로딩 실패:', err);
  }
}

async function saveFinancialGoal() {
  const select = document.getElementById('goalYearSelect');
  const year = select.value;
  const targetAmount = parseGoalInputValue();

  if (!targetAmount || targetAmount <= 0) {
    alert('목표 금액을 입력해주세요.');
    return;
  }

  try {
    const res = await portfolioFetch(`${API_BASE}/financial-goals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ year, target_amount: targetAmount }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error || '저장 중 오류가 발생했습니다.');
      return;
    }
    loadFinancialGoal();
  } catch (err) {
    console.error('재무목표 저장 실패:', err);
  }
}

// A refresh owns one live valuation response shared by the allocation and evaluation charts.
let summaryRequest=null, summaryGeneration=0;
function loadSummary(){
  const owner=activePortfolioOwnerId, generation=++summaryGeneration;
  const promise=(async()=>{
    try{
      const res=await portfolioFetch(`${API_BASE}/summary`,{cache:'no-store'});
      if(!res.ok)throw new Error('summary API 응답 오류');
      const data=await res.json();
      if(generation!==summaryGeneration||owner!==activePortfolioOwnerId)return null;
    document.getElementById('cashValue').innerHTML =
      `${formatKRW(data.cash)}<span class="unit">원</span>`;
    document.getElementById('realEstateValue').innerHTML =
      `${formatKRW(data.realEstate)}<span class="unit">원</span>`;
    document.getElementById('cryptoValue').innerHTML =
      `${data.crypto_estimated?'약 ':''}${formatKRW(data.crypto)}<span class="unit">원</span>`;
    document.getElementById('stockValue').innerHTML =
      `${data.stock_estimated?'약 ':''}${formatKRW(data.stock)}<span class="unit">원</span>`;

    renderChangeBadge('cashChange', data.changes?.cash);
    renderChangeBadge('realEstateChange', data.changes?.realEstate);
    renderChangeBadge('cryptoChange', data.changes?.crypto);
    renderChangeBadge('stockChange', data.changes?.stock);

    const fxWarning=document.getElementById('fxWarning');if(fxWarning){const notes=[];if(data.fx_estimated)notes.push(FX_LABELS[data.fx?.status]||'환율 추정치');if(data.valuation_estimated)notes.push('일부 평가금액은 이전 시세 또는 매입가 추정치입니다.');if(data.missing_quote_count)notes.push('시세 미확인 '+data.missing_quote_count+'종목');if(data.stale_quote_count)notes.push('이전·갱신 실패 시세 '+data.stale_quote_count+'종목');if(data.unsupported_currencies?.length)notes.push('미환산 통화: '+data.unsupported_currencies.join(', ')+' (합계에서 제외)');fxWarning.textContent=notes.join(' · ');fxWarning.hidden=!notes.length;}
    renderAllocationChart(data);
      return data;
    }catch(err){
      console.error('요약 카드 로딩 실패:',err);
      if(generation===summaryGeneration&&owner===activePortfolioOwnerId){
        if(allocationChartInstance){allocationChartInstance.destroy();allocationChartInstance=null;}
        setChartNote('allocationChart','allocationBasisNote','현재 자산 평가를 조회하지 못했습니다. 새로고침해주세요.');
      }
      return null;
    }
  })();
  summaryRequest={owner,promise};
  return promise;
}
function sharedCurrentSummary(){
  return summaryRequest?.owner===activePortfolioOwnerId?summaryRequest.promise:loadSummary();
}
function setChartNote(canvasId,noteId,message){
  const canvas=document.getElementById(canvasId);
  if(!canvas)return;
  let note=document.getElementById(noteId);
  if(!note){note=document.createElement('p');note.id=noteId;note.className='field-hint';note.setAttribute('role','status');canvas.parentElement.insertAdjacentElement('afterend',note);}
  note.textContent=message;
}

function renderChangeBadge(elementId, changeInfo) {
  const el = document.getElementById(elementId);
  if (!changeInfo || changeInfo.change === null || changeInfo.change === undefined) {
    el.textContent = '-';
    el.className = 'change';
    return;
  }

  const { change, changeRate } = changeInfo;
  if (change === 0) {
    el.textContent = `- (0%)`;
    el.className = 'change';
    return;
  }

  const arrow = change > 0 ? '▲' : '▼';
  el.textContent = `${arrow}${formatKRW(Math.abs(change))} (${Math.abs(changeRate)}%)`;
  el.className = `change ${change > 0 ? 'up' : 'down'}`;
}

function renderAllocationChart(summary) {
  const ctx = document.getElementById('allocationChart');
  const entries = ['cash', 'realEstate', 'crypto', 'stock', 'insurance']
    .map((key) => ({ key, value: summary[key] }))
    .filter((e) => e.value > 0);

  const total = entries.reduce((sum, e) => sum + e.value, 0);
  const signedTotal=summary.total;
  const hasNegative=['cash','realEstate','crypto','stock','insurance'].some(k=>Number.isFinite(summary[k])&&summary[k]<0);
  setChartNote('allocationChart','allocationBasisNote','현재 자산 장부 기준 · 별도 등록 부채를 차감하기 전 (기존 음수 항목은 그대로 포함).'+(hasNegative?' 도넛 비중은 양수 자산에 한하며, 가운데 합계에는 음수도 반영됩니다.':'')+(summary.valuation_estimated?' 일부 평가 추정치 포함.':''));

  const centerTextPlugin = {
    id: 'allocationCenterText',
    beforeDraw(chart) {
      const { ctx, chartArea } = chart;
      if (!chartArea) return;
      const centerX = (chartArea.left + chartArea.right) / 2;
      const centerY = (chartArea.top + chartArea.bottom) / 2;

      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      ctx.font = '600 13px sans-serif';
      ctx.fillStyle = '#9a9aa8';
      ctx.fillText('자산 장부 합계', centerX, centerY - 14);

      ctx.font = '700 22px sans-serif';
      ctx.fillStyle = '#f5f5f7';
      ctx.fillText(Number.isFinite(signedTotal)?`${summary.valuation_estimated?'약 ':''}${formatKRW(signedTotal)}원`:'미확인', centerX, centerY + 12);

      ctx.restore();
    },
  };

  if (allocationChartInstance) {
    allocationChartInstance.destroy();
  }
  allocationChartInstance = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: entries.map((e) => {
        const pct = total > 0 ? ((e.value / total) * 100).toFixed(1) : 0;
        return `${CATEGORY_LABELS[e.key]} ${pct}%`;
      }),
      datasets: [
        {
          data: entries.map((e) => e.value),
          backgroundColor: entries.map((e) => CATEGORY_COLORS[e.key]),
          borderColor: '#16161f',
          borderWidth: 2,
        },
      ],
    },
    plugins: [centerTextPlugin],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '65%',
      plugins: {
        legend: {
          position: 'bottom',
          labels: { color: '#f5f5f7', boxWidth: 12, padding: 12 },
        },
        tooltip: {
          callbacks: {
            label: (context) => {
              const pct = total > 0 ? ((context.raw / total) * 100).toFixed(1) : 0;
              const name = CATEGORY_LABELS[entries[context.dataIndex].key];
              return `${name}: ${formatKRW(context.raw)}원 (${pct}%)`;
            },
          },
        },
      },
    },
  });
}

/* ---------------------------------------------------------
   월별 자산 성장 추이 (스택 막대그래프)
--------------------------------------------------------- */
// Never overwrite or duplicate a historical snapshot in storage. A separate current column is
// computed from the exact /summary object displayed above, even when today's snapshot is stale.
function growthRows(recorded,summary,today){
  const rows=recorded.map(r=>({...r,source:'recorded'}));
  if(summary&&Number.isFinite(summary.total)){
    const fields={cash_total:'cash',real_estate_total:'realEstate',crypto_total:'crypto',stock_total:'stock',insurance_total:'insurance',total:'total'};
    const row={snapshot_date:today,source:'current',valuation_basis:'asset_ledger_before_registered_liabilities',valuation_estimated:!!summary.valuation_estimated};
    Object.entries(fields).forEach(([dest,src])=>{row[dest]=Number.isFinite(summary[src])?summary[src]:null;});
    rows.push(row);
  }
  return rows;
}
function growthLabel(row){return row.source==='current'?'현재 평가':row.snapshot_date;}
function growthTooltipTitle(items,rows){
  const row=rows[items[0]?.dataIndex];
  return row?(row.source==='current'?row.snapshot_date+' (한국시간) · 현재 평가'+(row.valuation_estimated?' (추정 포함)':''):row.snapshot_date+' · 저장된 해당 일자 기록'):'';
}
async function fetchGrowthRows(days){
  const summaryPromise=sharedCurrentSummary(); // same promise as the doughnut, not a second valuation call
  let history=[],historyFailed=false,today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
  try{
    const res=await portfolioFetch(`${API_BASE}/net-worth-history?days=${encodeURIComponent(days)}`,{cache:'no-store'});
    if(!res.ok)throw new Error('net-worth-history API 응답 오류');
    const data=await res.json();
    if(!Array.isArray(data))throw new Error('기록 형식 오류');
    history=data;
    const day=res.headers.get('X-Portfolio-As-Of');
    if(day&&/^\d{4}-\d{2}-\d{2}$/.test(day))today=day;
  }catch(err){historyFailed=true;console.error('자산 기록 조회 실패:',err);}
  const summary=await summaryPromise;
  return {rows:growthRows(history,summary,today),historyFailed,currentAvailable:!!summary&&Number.isFinite(summary.total)};
}
let growthGeneration=0;
async function loadNetWorthHistory(days = 365) {
  const gen=++growthGeneration,owner=activePortfolioOwnerId;
  const result=await fetchGrowthRows(days);
  if(gen!==growthGeneration||owner!==activePortfolioOwnerId)return;
  renderGrowthChart(result.rows);
  const details=['현재 평가: 한눈에 보기와 동일한 기준 (별도 등록 부채 차감 전).','이전 날짜: 저장 당시 자산 기록을 그대로 표시합니다. 과거 부동산에 대출을 음수로 넣었던 경우 현재 평가와 기준이 다를 수 있으며, 과거 대출은 추정하여 수정하지 않습니다.'];
  if(result.historyFailed)details.push('이전 기록을 조회하지 못했습니다.');
  if(!result.currentAvailable)details.push('현재 평가 조회 실패 · 이전 기록만 표시.');
  else if(result.rows.at(-1)?.valuation_estimated)details.push('현재 평가에는 확인되지 않은 시세·환율 추정치가 포함될 수 있습니다.');
  setChartNote('growthChart','growthBasisNote',details.join(' '));
}

function renderGrowthChart(rows) {
  const ctx = document.getElementById('growthChart');
  if (growthChartInstance) growthChartInstance.destroy();
  const series=[['cash','cash_total'],['stock','stock_total'],['realEstate','real_estate_total'],['crypto','crypto_total'],['insurance','insurance_total']];
  growthChartInstance=new Chart(ctx,{
    type:'bar',
    data:{labels:rows.map(growthLabel),datasets:series.map(([name,key])=>({
      label:CATEGORY_LABELS[name],data:rows.map(r=>Number.isFinite(r[key])?r[key]:null),
      backgroundColor:CATEGORY_COLORS[name],
      borderColor:rows.map(r=>r.source==='current'?'#f5f5f7':CATEGORY_COLORS[name]),
      borderWidth:rows.map(r=>r.source==='current'?1.5:0),
    }))},
    options:{responsive:true,maintainAspectRatio:false,
      scales:{x:{stacked:true,ticks:{color:'#9a9aa8',maxTicksLimit:12,autoSkip:true,callback:function(v){return this.getLabelForValue(v);}},grid:{display:false}},y:{stacked:true,ticks:{color:'#9a9aa8'},grid:{color:'#262633'}}},
      plugins:{legend:{labels:{color:'#f5f5f7'}},tooltip:{mode:'index',intersect:false,callbacks:{
        title:items=>growthTooltipTitle(items,rows),
        label:context=>context.dataset.label+': '+(Number.isFinite(context.raw)?formatKRW(context.raw)+'원':'미확인'),
        footer:items=>{const row=rows[items[0]?.dataIndex];return Number.isFinite(row?.total)?'장부 합계: '+formatKRW(row.total)+'원':'';},
      }}}}
  });
}

/* ---------------------------------------------------------
   현금 / 부동산 / 코인 테이블 (추가·수정·삭제 버튼 포함)
--------------------------------------------------------- */
async function loadCashTable() {
  try {
    const res = await portfolioFetch(`${API_BASE}/cash`);
    if (!res.ok) throw new Error('cash API 응답 오류');
    const rows = await res.json();

    cashRowCache = {};
    rows.forEach((r) => {
      cashRowCache[r.id] = r;
    });

    const tbody = document.querySelector('#cashTable tbody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="loading-text">데이터가 없습니다.</td></tr>';
      return;
    }
    tbody.innerHTML = rows
      .map(
        (r) => `<tr>
          <td>${escapeHtml(r.account_name)}</td>
          <td>${escapeHtml(r.currency)}</td>
          <td>${Number(r.balance).toLocaleString('ko-KR',{maximumFractionDigits:8})}</td>
          <td class="action-cell">
            <button class="btn btn-sm btn-primary" type="button" ${document.getElementById('portfolioSwitchSelect').selectedOptions[0]?.textContent.includes('(읽기 전용)')?'disabled':''} onclick="openCashDeltaForm(cashRowCache[${r.id}])">입출금 +/-</button>
            <button class="btn btn-sm btn-edit" onclick="openCashForm(cashRowCache[${r.id}])">수정</button>
            <button class="btn btn-sm btn-danger" onclick="deleteCash(${r.id})">삭제</button>
          </td>
        </tr>`
      )
      .join('');
  } catch (err) {
    console.error('현금 테이블 로딩 실패:', err);
  }
}

async function loadRealEstateTable() {
  try {
    const res = await portfolioFetch(`${API_BASE}/real-estate`);
    if (!res.ok) throw new Error('real-estate API 응답 오류');
    const rows = await res.json();

    realEstateRowCache = {};
    rows.forEach((r) => {
      realEstateRowCache[r.id] = r;
    });

    const tbody = document.querySelector('#realEstateTable tbody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="loading-text">데이터가 없습니다.</td></tr>';
      return;
    }
    tbody.innerHTML = rows
      .map(
        (r) => `<tr>
          <td>${escapeHtml(r.item_name)}</td>
          <td>${escapeHtml(r.currency)}</td>
          <td>${Number(r.balance).toLocaleString('ko-KR',{maximumFractionDigits:8})}</td>
          <td class="action-cell">
            <button class="btn btn-sm btn-edit" onclick="openRealEstateForm(realEstateRowCache[${r.id}])">수정</button>
            <button class="btn btn-sm btn-danger" onclick="deleteRealEstate(${r.id})">삭제</button>
          </td>
        </tr>`
      )
      .join('');
  } catch (err) {
    console.error('부동산 테이블 로딩 실패:', err);
  }
}

async function loadCryptoTable() {
  try {
    const res = await portfolioFetch(`${API_BASE}/holdings?type=crypto`);
    if (!res.ok) throw new Error('holdings(crypto) API 응답 오류');
    const rows = await res.json();
    const metrics=groupMetrics(rows);
    const totalEl=document.getElementById('cryptoSummaryTotal'),profitEl=document.getElementById('cryptoSummaryProfit');
    if(totalEl)totalEl.textContent=valuationText(metrics);
    if(profitEl){profitEl.textContent=rows.length===0?'보유 종목 없음':Number.isFinite(metrics.profit_krw)?(metrics.valuation_estimated?'추정 ':'')+signedAmount(metrics.profit_krw)+' ('+signedPercent(metrics.profit_rate_krw)+')':'손익 확인 불가';profitEl.className='stat-subvalue '+profitClass(metrics.profit_krw);}

    cryptoRowCache = {};
    rows.forEach((r) => {
      cryptoRowCache[r.id] = r;
    });

    const tbody = document.querySelector('#cryptoTable tbody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="loading-text">데이터가 없습니다.</td></tr>';
      return;
    }
    tbody.innerHTML = rows
      .map(
        (r) => `<tr>
          <td>${escapeHtml(r.name)}<span class="symbol-sub">${escapeHtml(r.symbol)} · ${formatPrice(r.current_price,r.currency)}</span>${quoteBadge(r)}</td>
          <td>${escapeHtml(r.currency)}</td>
          <td>${valuationText(r)}<span class="${profitClass(r.profit_krw)}">${profitHtml(r)}</span></td>
          <td class="action-cell">
            <button class="btn btn-sm btn-ghost" onclick="openStockDetailChart(cryptoRowCache[${r.id}])">차트</button>
            <button class="btn btn-sm btn-primary" onclick="openSellForm(cryptoRowCache[${r.id}])">매도</button>
            <button class="btn btn-sm btn-edit" onclick="openHoldingForm(cryptoRowCache[${r.id}])">수정</button>
            <button class="btn btn-sm btn-danger" onclick="deleteHolding(${r.id})">삭제</button>
          </td>
        </tr>`
      )
      .join('');
  } catch (err) {
    console.error('코인 테이블 로딩 실패:', err);
  }
}

async function loadHoldingsTable(filters = {}) {
  try {
    const { market = 'all', institution = 'all' } = filters;
    const params = new URLSearchParams();
    if (institution !== 'all') params.set('institution', institution);

    let rows = [];
    if (market === 'all') {
      const [domesticRes, overseasRes] = await Promise.all([
        portfolioFetch(`${API_BASE}/holdings?type=domestic_stock&${params.toString()}`),
        portfolioFetch(`${API_BASE}/holdings?type=overseas_stock&${params.toString()}`),
      ]);
      if (!domesticRes.ok || !overseasRes.ok) throw new Error('holdings API 응답 오류');
      const domestic = await domesticRes.json();
      const overseas = await overseasRes.json();
      rows = [...domestic, ...overseas];
    } else {
      const res = await portfolioFetch(`${API_BASE}/holdings?type=${market}&${params.toString()}`);
      if (!res.ok) throw new Error('holdings API 응답 오류');
      rows = await res.json();
    }

    rows.sort((a, b) => b.current_total_krw - a.current_total_krw);

    holdingsRowCache = {};
    rows.forEach((r) => {
      holdingsRowCache[r.id] = r;
    });

    const tbody = document.querySelector('#holdingsTable tbody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="loading-text">보유 종목이 없습니다.</td></tr>';
      return;
    }

    // 같은 종목(symbol)이 여러 계좌에 나뉘어 있으면 하나의 요약 행으로 묶어서 보여줍니다.
    // (예: TIGER 미국S&P500을 3개 계좌에 나눠 갖고 있어도 목록에는 1줄만 표시)
    const groupsBySymbol = Object.create(null);
    rows.forEach((r) => {
      if (!groupsBySymbol[r.asset_type+':'+r.symbol+':'+r.currency]) {
        groupsBySymbol[r.asset_type+':'+r.symbol+':'+r.currency] = {
          symbol: r.symbol,
          name: r.name,
          currency: r.currency,
          current_price: r.current_price,
          quantity: 0,
          current_total_krw: 0,
          profit_krw: 0,
          items: [],
        };
      }
      const g = groupsBySymbol[r.asset_type+':'+r.symbol+':'+r.currency];
      g.quantity += r.quantity;
      g.current_total_krw += r.current_total_krw;
      g.profit_krw += r.profit_krw||0;
      g.items.push(r);
    });

    const groupList = Object.values(groupsBySymbol).sort((a, b) => b.current_total_krw - a.current_total_krw);

    const buildActionCell = (r) => `
      <button class="btn btn-sm btn-ghost" onclick="openStockDetailChart(holdingsRowCache[${r.id}])">차트</button>
      <button class="btn btn-sm btn-primary" onclick="openSellForm(holdingsRowCache[${r.id}])">매도</button>
      <button class="btn btn-sm btn-edit" onclick="openHoldingForm(holdingsRowCache[${r.id}])">수정</button>
      <button class="btn btn-sm btn-danger" onclick="deleteHolding(${r.id})">삭제</button>`;

    tbody.innerHTML = groupList
      .map((g) => {
        // 계좌가 하나뿐인 종목은 기존과 동일하게 한 줄로만 표시
        if (g.items.length === 1) {
          const r = g.items[0];
          const pnlClass=profitClass(r.profit_krw);
          return `<tr>
            <td>${escapeHtml(r.name)}<span class="symbol-sub">${escapeHtml(r.symbol)}${r.institution ? ' · ' + escapeHtml(r.institution) : ''}</span></td>
            <td class="${pnlClass}">${profitHtml(r)}${fxBadge(r)}</td>
            <td>${formatPrice(r.current_price,r.currency)}${quoteBadge(r)}</td>
            <td>${valuationText(r)}</td>
            <td>${r.quantity.toLocaleString('ko-KR')}주</td>
            <td class="action-cell">${buildActionCell(r)}</td>
          </tr>`;
        }

        // 계좌가 여러 개인 종목은 합산된 요약 행 + 클릭 시 펼쳐지는 계좌별 상세 행으로 표시
        const groupKey = `hg_${g.items[0].asset_type}_${g.symbol}_${g.currency}`.replace(/[^a-zA-Z0-9_]/g, '_');
        const metrics=groupMetrics(g.items);

        const headerRow = `<tr class="holding-group-row" onclick="toggleHoldingGroup('${groupKey}')">
          <td>
            <span class="group-arrow" data-group="${groupKey}">▶</span>${escapeHtml(g.name)}<span class="symbol-sub">${escapeHtml(g.symbol)} · ${g.items.length}개 계좌</span>
          </td>
          <td class="${profitClass(metrics.profit_krw)}">${profitHtml(metrics)}${fxBadge(g.items[0])}</td>
          <td>${formatPrice(g.current_price,g.currency)}${quoteBadge(g.items[0])}</td>
          <td>${valuationText(metrics)}</td>
          <td>${g.quantity.toLocaleString('ko-KR')}주</td>
          <td class="action-cell">
            <button class="btn btn-sm btn-ghost" onclick="event.stopPropagation(); openStockDetailChart(holdingsRowCache[${g.items[0].id}])">차트</button>
          </td>
        </tr>`;

        const subRows = g.items
          .map((r) => {
            const pnlClass=profitClass(r.profit_krw);
            return `<tr class="holding-subrow hidden" data-group="${groupKey}">
              <td class="subrow-indent">${escapeHtml(r.institution || '-')}</td>
              <td class="${pnlClass}">${profitHtml(r)}${fxBadge(r)}</td>
              <td>${formatPrice(r.current_price,r.currency)}${quoteBadge(r)}</td>
              <td>${valuationText(r)}</td>
              <td>${r.quantity.toLocaleString('ko-KR')}주</td>
              <td class="action-cell">${buildActionCell(r)}</td>
            </tr>`;
          })
          .join('');

        return headerRow + subRows;
      })
      .join('');
  } catch (err) {
    console.error('보유 종목 테이블 로딩 실패:', err);
  }
}

// 계좌별로 묶인 종목 요약 행을 클릭했을 때, 아래 숨겨진 계좌별 상세 행을 펼치거나 접습니다.
function toggleHoldingGroup(groupKey) {
  const subRows = document.querySelectorAll(`tr.holding-subrow[data-group="${groupKey}"]`);
  const arrow = document.querySelector(`.group-arrow[data-group="${groupKey}"]`);
  if (subRows.length === 0) return;
  const willExpand = subRows[0].classList.contains('hidden');
  subRows.forEach((row) => row.classList.toggle('hidden', !willExpand));
  if (arrow) arrow.classList.toggle('expanded', willExpand);
}

/* ---------------------------------------------------------
   섹터별 도넛차트 / 주식 평가금액 추이 / 매도실현손익 / 총보유현황
--------------------------------------------------------- */
async function loadSectorChart(filters = {}) {
  try {
    const { market = 'all', institution = 'all' } = filters;
    const params = new URLSearchParams({ market, institution });
    const res = await portfolioFetch(`${API_BASE}/holdings/sector-breakdown?${params.toString()}`);
    if (!res.ok) throw new Error('sector-breakdown API 응답 오류');
    const rows = await res.json();

    const ctx = document.getElementById('sectorChart');
    if (sectorChartInstance) {
      sectorChartInstance.destroy();
    }
    sectorChartInstance = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: rows.map((r) => `${r.sector} (${r.ratio}%)`),
        datasets: [
          {
            data: rows.map((r) => r.value),
            backgroundColor: rows.map((r) => SECTOR_COLORS[r.sector] || '#9a9aa8'),
            borderColor: '#16161f',
            borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: '#f5f5f7', boxWidth: 12, padding: 12 } },
          tooltip: {
            callbacks: {
              label: (context) => `${formatKRW(context.raw)}원`,
            },
          },
        },
      },
    });
  } catch (err) {
    console.error('섹터 차트 로딩 실패:', err);
  }
}

let stockGrowthGeneration=0;
async function loadStockGrowthChart(days = 365) {
  const gen=++stockGrowthGeneration,owner=activePortfolioOwnerId;
  try {
    const result=await fetchGrowthRows(days);
    if(gen!==stockGrowthGeneration||owner!==activePortfolioOwnerId)return;
    const rows=result.rows;
    setChartNote('stockGrowthChart','stockGrowthBasisNote','일별 기록과 현재 평가를 별도로 표시합니다. 매수·매도에 따른 평가금액 변화이며 손익률은 아닙니다.'+(result.historyFailed?' 이전 기록 조회 실패.':'')+(!result.currentAvailable?' 현재 평가 조회 실패.':''));

    const ctx = document.getElementById('stockGrowthChart');
    if (stockGrowthChartInstance) {
      stockGrowthChartInstance.destroy();
    }
    stockGrowthChartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels: rows.map(growthLabel),
        datasets: [
          {
            label: '주식 평가금액',
            data: rows.map((r) => r.stock_total),
            borderColor: '#f43f5e',
            backgroundColor: 'rgba(244, 63, 94, 0.25)',
            fill: true,
            tension: 0.2,
            pointRadius: rows.map(r=>r.source==='current'?4:0),
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { ticks: { color: '#9a9aa8', maxTicksLimit: 10 }, grid: { display: false } },
          y: { ticks: { color: '#9a9aa8' }, grid: { color: '#262633' } },
        },
        plugins: {
          legend: { labels: { color: '#f5f5f7' } },
          tooltip: {
            callbacks: {
              title:items=>growthTooltipTitle(items,rows),
              label: (context) => Number.isFinite(context.raw)?`${formatKRW(context.raw)}원`:'미확인',
            },
          },
        },
      },
    });
  } catch (err) {
    console.error('주식 성장 추이 차트 로딩 실패:', err);
  }
}

let cryptoGrowthChartInstance=null,cryptoFlowGeneration=0;
async function loadCryptoGrowthChart(days=365){
  const ctx=document.getElementById('cryptoGrowthChart');if(!ctx)return;
  const generation=++cryptoFlowGeneration,owner=activePortfolioOwnerId,mode=document.getElementById('cryptoGrowthModeSelect')?.value||'valuation',status=document.getElementById('cryptoFlowStatus');
  const isRealized=mode==='realized';if(status)status.textContent='기록 조회 중…';
  try{
    let rows,result;
    if(isRealized){const res=await portfolioFetch(API_BASE+'/transactions?assetType=crypto&tradeType=sell',{cache:'no-store'});if(!res.ok)throw Error('history');rows=await res.json();}
    else{result=await fetchGrowthRows(days);rows=result.rows;}
    if(generation!==cryptoFlowGeneration||owner!==activePortfolioOwnerId)return;
    let labels=[],values=[],unknown=0;
    if(isRealized){
      const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
      const from=new Date(Date.parse(today+'T00:00:00Z')-(Math.max(1,days)-1)*86400000).toISOString().slice(0,10);
      const group=new Map();
      for(const row of rows){const date=String(row.trade_date||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<from||date>today)continue;const g=group.get(date)||{sum:0,missing:false};if(Number.isFinite(row.realized_pnl))g.sum+=row.realized_pnl;else {g.missing=true;unknown++;}group.set(date,g);}
      labels=[...group.keys()].sort();values=labels.map(d=>group.get(d).missing?null:group.get(d).sum);
      if(status)status.textContent=labels.length?'거래 원장에 기록된 매도 실현손익 (원) · 확인 불가 기록 '+unknown+'건은 그래프에서 제외':'선택한 기간에 코인 매도 기록이 없습니다.';
    }else{labels=rows.map(growthLabel);values=rows.map(r=>r.crypto_total??null);if(status)status.textContent=(labels.length?'일별 기록과 현재 평가 · 매수·매도에 따라 달라지며 과거 손익률은 제공되지 않습니다.':'선택한 기간에 코인 평가금액 기록이 없습니다.')+(result.historyFailed?' 이전 기록 조회 실패.':'')+(!result.currentAvailable?' 현재 평가 조회 실패.':'');}
    if(cryptoGrowthChartInstance)cryptoGrowthChartInstance.destroy();
    cryptoGrowthChartInstance=new Chart(ctx,{type:isRealized?'bar':'line',data:{labels,datasets:[{label:isRealized?'기록된 실현손익':'코인 평가금액 (손익률 아님)',data:values,borderColor:isRealized?values.map(v=>v!==null&&v<0?'#60a5fa':'#f87171'):'#22d3ee',backgroundColor:isRealized?values.map(v=>v!==null&&v<0?'#60a5fa':'#f87171'):'rgba(34,211,238,0.16)',fill:!isRealized,tension:.2,pointRadius:2,maxBarThickness:48,spanGaps:false}]},options:{responsive:true,maintainAspectRatio:false,scales:{x:{ticks:{color:'#9a9aa8',maxTicksLimit:10},grid:{display:false}},y:{ticks:{color:'#9a9aa8'},grid:{color:'#262633'}}},plugins:{tooltip:{callbacks:{title:items=>isRealized?(items[0]?.label||''):growthTooltipTitle(items,rows),label:context=>Number.isFinite(context.raw)?(isRealized?signedAmount(context.raw):formatKRW(context.raw)+'원'):'기록 없음'}},legend:{labels:{color:'#f5f5f7'}}}}});
  }catch(err){if(generation===cryptoFlowGeneration&&owner===activePortfolioOwnerId){if(cryptoGrowthChartInstance){cryptoGrowthChartInstance.destroy();cryptoGrowthChartInstance=null;}if(status)status.textContent='기록 조회에 실패했습니다. 다시 시도해주세요.';}console.error('코인 흐름 로딩 실패',err);}
}
async function loadCryptoRealizedPnl(){
 const el=document.getElementById('cryptoRealizedPnlValue'),select=document.getElementById('cryptoRealizedPnlYearSelect');if(!el)return;
 try{const res=await portfolioFetch(API_BASE+'/holdings/realized-pnl?market=crypto&year='+encodeURIComponent(select?.value||new Date().getFullYear()));if(!res.ok)throw Error('pnl');
 const data=await res.json(),known=data.trade_count>data.unresolved_count;
 el.textContent=data.trade_count===0?'매도 기록 없음':known?signedAmount(data.realized_pnl)+(data.unresolved_count?' · 손익 기록 부족 '+data.unresolved_count+'건':''):'손익 기록 부족';el.className='stat-value '+(known?profitClass(data.realized_pnl):'');
 }catch{el.textContent='손익 조회 실패';}
}
async function loadCryptoRealizedPnlYears(){
 const select=document.getElementById('cryptoRealizedPnlYearSelect');if(!select)return;
 const selected=select.value,year=String(new Date().getFullYear());
 try {const res=await portfolioFetch(API_BASE+'/transactions/sell-years');const years=res.ok?await res.json():[];const values=[...new Set([year,...years.map(String)])].filter(v=>/^\d{4}$/.test(v)).sort().reverse();select.innerHTML=values.map(y=>'<option value="'+y+'">'+y+'년</option>').join('');if(values.includes(selected))select.value=selected;}
 catch{select.innerHTML='<option value="'+year+'">'+year+'년</option>';}
 await loadCryptoRealizedPnl();
}

async function loadRealizedPnl(filters = {}) {
  try {
    const { market = 'all' } = filters;
    const yearSelect = document.getElementById('realizedPnlYearSelect');
    const year = yearSelect && yearSelect.value ? yearSelect.value : new Date().getFullYear();
    const res = await portfolioFetch(`${API_BASE}/holdings/realized-pnl?year=${year}&market=${market}`);
    if (!res.ok) throw new Error('realized-pnl API 응답 오류');
    const data = await res.json();

    const el = document.getElementById('realizedPnlValue');
    el.textContent = `${data.realized_pnl >= 0 ? '+' : ''}${formatKRW(data.realized_pnl)}원`;
    el.className = `stat-value ${data.realized_pnl >= 0 ? 'value-up' : 'value-down'}`; if(data.unresolved_count)el.textContent+=' (환율 미확인 '+data.unresolved_count+'건 제외)';
  } catch (err) {
    console.error('매도 실현손익 로딩 실패:', err);
  }
}

async function loadRealizedPnlYears() {
  const select = document.getElementById('realizedPnlYearSelect');
  const currentYear = new Date().getFullYear().toString();
  try {
    const res = await portfolioFetch(`${API_BASE}/transactions/sell-years`);
    if (!res.ok) throw new Error('sell-years API 응답 오류');
    const years = await res.json();
    select.innerHTML = years.map((y) => `<option value="${y}">${y}년</option>`).join('');
  } catch (err) {
    console.error('매도 실현손익 연도 목록 로딩 실패:', err);
    select.innerHTML = `<option value="${currentYear}">${currentYear}년</option>`;
  }
}

async function loadStockSummary(filters = {}) {
  try {
    const { market = 'all', institution = 'all' } = filters;
    const params = new URLSearchParams({ market, institution });
    const res = await portfolioFetch(`${API_BASE}/holdings/stock-summary?${params.toString()}`);
    if (!res.ok) throw new Error('stock-summary API 응답 오류');
    const data = await res.json();

    document.getElementById('stockSummaryTotal').textContent = `${data.valuation_estimated?'약 ':''}${formatKRW(data.current_total)}원`;
    const profitEl = document.getElementById('stockSummaryProfit');
    profitEl.textContent=Number.isFinite(data.profit)?signedAmount(data.profit)+' ('+signedPercent(data.profit_rate)+')':'손익 확인 불가 ('+(data.unresolved_count||0)+'종목)';
    profitEl.className='stat-subvalue '+profitClass(data.profit);
  } catch (err) {
    console.error('주식 총보유현황 로딩 실패:', err);
  }
}

async function loadInstitutionOptions() {
  try {
    const res = await portfolioFetch(`${API_BASE}/holdings/institutions`);
    if (!res.ok) throw new Error('institutions API 응답 오류');
    const institutions = await res.json();

    const select = document.getElementById('institutionFilter');
    const currentValue = select.value;
    select.innerHTML = '<option value="all">전체</option>';
    institutions.forEach((inst) => {
      const opt = document.createElement('option');
      opt.value = inst;
      opt.textContent = inst;
      select.appendChild(opt);
    });
    if (institutions.includes(currentValue)) {
      select.value = currentValue;
    }
  } catch (err) {
    console.error('증권사 목록 로딩 실패:', err);
  }
}

function getCurrentFilters() {
  return {
    market: document.getElementById('marketFilter').value,
    institution: document.getElementById('institutionFilter').value,
  };
}

function reloadFilteredSections() {
  const filters = getCurrentFilters();
  loadSectorChart(filters);
  loadStockSummary(filters);
  loadRealizedPnl(filters);
  loadHoldingsTable(filters);
}

function setupFilterListeners() {
  document.getElementById('marketFilter').addEventListener('change', reloadFilteredSections);
  document.getElementById('institutionFilter').addEventListener('change', reloadFilteredSections);
}

/* ---------------------------------------------------------
   전체 데이터 갱신 (추가/수정/삭제 후 호출)
--------------------------------------------------------- */
async function refreshAll() {
  window.PortfolioWealth?.refresh();
  loadSummary();
  loadCashTable();
  loadRealEstateTable();
  loadCryptoTable();
  loadNetWorthHistory(Number(document.getElementById('growthRangeSelect').value));
  loadStockGrowthChart(Number(document.getElementById('stockGrowthRangeSelect').value));
  loadCryptoGrowthChart(Number(document.getElementById('cryptoGrowthRangeSelect')?.value||365));
  loadCryptoRealizedPnlYears();
  await loadInstitutionOptions();
  reloadFilteredSections();

  if (!document.getElementById('txHistoryModal').classList.contains('hidden')) {
    loadTransactionHistory();
  }
}

/* ---------------------------------------------------------
   공통 모달 (추가/수정 폼)
--------------------------------------------------------- */
const modalEl = document.getElementById('formModal');
const modalTitleEl = document.getElementById('modalTitle');
const modalBodyEl = document.getElementById('modalBody');
const modalFormEl = document.getElementById('modalForm');
let modalSubmitHandler = null;
let modalOperationId = null;

// Mobile keyboards resize the visual viewport without always resizing CSS vh.
function syncModalViewport() {
  const viewport = window.visualViewport;
  const root = document.documentElement;
  if (viewport && Math.abs(viewport.scale - 1) < 0.01) {
    root.style.setProperty('--modal-viewport-height', viewport.height + 'px');
    root.style.setProperty('--modal-viewport-top', viewport.offsetTop + 'px');
  } else {
    root.style.removeProperty('--modal-viewport-height');
    root.style.removeProperty('--modal-viewport-top');
  }
}
window.visualViewport?.addEventListener('resize', syncModalViewport);
window.visualViewport?.addEventListener('scroll', syncModalViewport);
window.addEventListener('resize', syncModalViewport);
syncModalViewport();


function openModal(title, fieldsHtml, onSubmit) {
  modalTitleEl.textContent = title;
  modalBodyEl.innerHTML = fieldsHtml;
  modalSubmitHandler = onSubmit;
  modalOperationId=crypto.randomUUID?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
  modalEl.classList.remove('hidden');
  syncModalViewport();
  modalEl.querySelector('.modal').scrollTop = 0;
}

function closeModal() {
  modalEl.classList.add('hidden');
  modalSubmitHandler = null;
}

let modalSaving = false;
modalFormEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!modalSubmitHandler || modalSaving) return;
  const handler=modalSubmitHandler, formData=new FormData(modalFormEl);
  const save=modalFormEl.querySelector('button[type=submit]'),cancel=document.getElementById('modalCancelBtn');
  const original=save.textContent;modalSaving=true;save.disabled=true;cancel.disabled=true;save.textContent='저장 중…';
  try{await handler(formData);}catch(err){alert(err.message||'저장 실패. 입력값을 유지했습니다.');}finally{modalSaving=false;save.disabled=false;cancel.disabled=false;save.textContent=original;}
});

document.getElementById('modalCancelBtn').addEventListener('click', closeModal);

/* ---------------------------------------------------------
   현금 계좌 추가/수정/삭제
--------------------------------------------------------- */
function openCashForm(row) {
  const isEdit = !!row;
  const fieldsHtml = `
    <div class="form-field">
      <label>계좌명</label>
      <input name="account_name" required value="${isEdit ? escapeHtml(row.account_name) : ''}">
    </div>
    <div class="form-field">
      <label>기관</label>
      <input name="institution" value="${isEdit ? escapeHtml(row.institution || '') : ''}">
    </div>
    <div class="form-field">
      <label>통화</label>
      <input name="currency" required value="${isEdit ? escapeHtml(row.currency) : 'KRW'}">
    </div>
    <div class="form-field">
      <label>잔액</label>
      <input name="balance" type="number" step="any" required value="${escapeHtml(isEdit ? row.balance : 0)}">
      <p class="field-hint">변경된 잔액은 이번 달 현금 변동에 미분류로 자동 기록됩니다. 실제 외부 입출금은 저장 후 입출금 기능을 이용하세요.</p>
    </div>
  `;

  openModal(isEdit ? '현금 계좌 수정' : '현금 계좌 추가', fieldsHtml, async (formData) => {
    const payload = Object.fromEntries(formData.entries());
    payload.balance = Number(payload.balance);

    const url = isEdit ? `${API_BASE}/cash/${row.id}` : `${API_BASE}/cash`;
    const method = isEdit ? 'PUT' : 'POST';

    const savedRes = await portfolioFetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key':modalOperationId },
      body: JSON.stringify(payload),
    });
    await requireSaved(savedRes);

    closeModal();
    refreshAll();
  });
}

function openCashDeltaForm(row) {
  if(!row||!['KRW','USD'].includes(row.currency)){alert('지원되는 통화의 계좌를 선택해주세요.');return;}
  const fieldsHtml=`
    <div class="form-field"><label>계좌</label>
      <input disabled value="${escapeHtml(row.account_name)} · ${escapeHtml(row.currency)}">
      <p class="field-hint">현재 잔액: ${Number(row.balance).toLocaleString('ko-KR',{maximumFractionDigits:8})} ${escapeHtml(row.currency)}</p>
    </div>
    <div class="form-field"><label>방향</label>
      <select name="direction"><option value="add">+ 입금 (잔액 증가)</option><option value="subtract">− 출금 (잔액 감소)</option></select>
    </div>
    <div class="form-field"><label>금액 (${escapeHtml(row.currency)})</label><input name="amount" type="number" min="0.00000001" step="any" required inputmode="decimal" placeholder="0"></div>
    <div class="form-field"><label>현금 변동 유형</label>
      <select name="classification"><option value="unclassified" selected>미분류 (기본)</option><option value="external">외부 실제 입출금</option><option value="transfer">내 계좌·투자 간 이동</option><option value="correction">잔액·장부 보정</option></select>
      <p class="field-hint">계좌·투자 간 이동이나 보정은 순저축·지출로 자동 계산하지 않습니다.</p>
    </div>
    <div class="form-field"><label><input type="checkbox" name="external_confirmed"> 외부 실제 입출금 선택 시: 포트폴리오 밖에서 실제로 들어오거나 나간 금액임을 확인합니다.</label>
      <p class="field-hint">기록은 이번 달 순자산 변동에 별도로 표시되며 기존 순저축 입력값을 덮어쓰지 않습니다.</p>
    </div>`;
  openModal('현금 입출금',fieldsHtml,async(formData)=>{
    const amount=Number(formData.get('amount')),classification=String(formData.get('classification'));
    if(!Number.isFinite(amount)||amount<=0)throw Error('0보다 큰 금액을 입력해주세요.');
    const external_confirmed=formData.has('external_confirmed');
    if(classification==='external'&&!external_confirmed)throw Error('실제 외부 입출금 여부를 확인해주세요.');
    const payload={amount,direction:String(formData.get('direction')),classification,external_confirmed,currency:row.currency};
    await requireSaved(await portfolioFetch(API_BASE+'/cash/'+encodeURIComponent(row.id)+'/delta',{
      method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':modalOperationId},body:JSON.stringify(payload),
    }));
    closeModal();refreshAll();
  });
}

async function deleteCash(id) {
  if (!confirm('이 현금 계좌를 삭제하시겠습니까? 장부 잔액 제거는 이번 달 미분류 현금 변동으로 기록되며 실제 지출로 분류되지 않습니다.')) return;
  try { await requireSaved(await portfolioFetch(`${API_BASE}/cash/${id}`, { method: 'DELETE' })); } catch(err) { alert(err.message); return; }
  refreshAll();
}

/* ---------------------------------------------------------
   부동산 추가/수정/삭제
--------------------------------------------------------- */
function openRealEstateForm(row) {
  const isEdit = !!row;
  const fieldsHtml = `
    <div class="form-field">
      <label>항목명</label>
      <input name="item_name" required value="${isEdit ? escapeHtml(row.item_name) : ''}">
    </div>
    <div class="form-field">
      <label>통화</label>
      <input name="currency" required value="${isEdit ? escapeHtml(row.currency) : 'KRW'}">
    </div>
    <div class="form-field">
      <label>잔액</label>
      <input name="balance" type="number" step="any" required value="${escapeHtml(isEdit ? row.balance : 0)}">
    </div>
  `;

  openModal(isEdit ? '부동산 항목 수정' : '부동산 항목 추가', fieldsHtml, async (formData) => {
    const payload = Object.fromEntries(formData.entries());
    payload.balance = Number(payload.balance);

    const url = isEdit ? `${API_BASE}/real-estate/${row.id}` : `${API_BASE}/real-estate`;
    const method = isEdit ? 'PUT' : 'POST';

    const savedRes = await portfolioFetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await requireSaved(savedRes);

    closeModal();
    refreshAll();
  });
}

async function deleteRealEstate(id) {
  if (!confirm('이 부동산 항목을 삭제하시겠습니까?')) return;
  try { await requireSaved(await portfolioFetch(`${API_BASE}/real-estate/${id}`, { method: 'DELETE' })); } catch(err) { alert(err.message); return; }
  refreshAll();
}

/* ---------------------------------------------------------
   보유 종목(주식/코인) 추가/수정/삭제
--------------------------------------------------------- */
function setupSymbolLookup() {
  const input=document.getElementById('symbolLookup');
  if(!input) return;
  const list=document.getElementById('symbolLookupResults');
  const status=document.getElementById('symbolLookupStatus');
  let pending, timer, generation=0, composing=false;
  function clear() { clearTimeout(timer);pending?.abort();generation++;list.replaceChildren(); }
  function choose(row) {
    clear();
    modalFormEl.elements.symbol.value=row.symbol;
    modalFormEl.elements.name.value=row.name;
    modalFormEl.elements.asset_type.value=row.asset_type;
    modalFormEl.elements.exchange.value=row.exchange||'';
    modalFormEl.elements.currency.value=row.currency;
    modalFormEl.elements.asset_type.dispatchEvent(new Event('change'));
    input.value=row.name+' ('+row.symbol+')';
    status.textContent='선택 완료. 수량과 매수단가를 입력하세요.';
  }
  function queue() {
    clear();const q=input.value.trim();
    if(!q || composing) {status.textContent='';return;}
    const id=generation;
    timer=setTimeout(async()=>{
      pending=new AbortController();status.textContent='종목 검색 중…';
      try {
        const res=await fetch(API_BASE+'/market/symbols?q='+encodeURIComponent(q),{signal:pending.signal});
        if(!res.ok) throw new Error('lookup failed');
        const data=await res.json();
        if(id!==generation || !input.isConnected || modalEl.classList.contains('hidden')) return;
        for(const row of data.items||[]) {
          const button=document.createElement('button');button.type='button';button.className='symbol-option';
          const name=document.createElement('strong');name.textContent=row.name;
          const detail=document.createElement('span');detail.textContent=row.symbol+' · '+row.market+' · '+row.currency;
          button.append(name,detail);button.addEventListener('click',()=>choose(row));list.append(button);
        }
        status.textContent=list.children.length?(data.partial?'일부 시장 목록을 불러오지 못했어요.':'종목을 선택하세요.'):'검색 결과가 없어요. 아래에서 직접 입력할 수 있어요.';
      } catch(err) {if(err.name!=='AbortError' && id===generation && input.isConnected) status.textContent='검색이 일시적으로 불가능해요. 직접 입력해 주세요.';}
    },250);
  }
  input.addEventListener('compositionstart',()=>{composing=true;clear();});
  input.addEventListener('compositionend',()=>{composing=false;queue();});
  input.addEventListener('input',queue);
  input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();list.querySelector('button')?.focus();}if(e.key==='Escape'){clear();status.textContent='';}});
}

// Optional same-currency book-entry settlement: default is record-only; no brokerage action.
const settlementAmountText=(value,currency)=>{
  if(!Number.isFinite(value))return '미확인';
  const amount=value.toLocaleString('ko-KR',{maximumFractionDigits:8});
  return amount+' '+currency;
};
function settlementGross(quantity,price){
  if(quantity==null||price==null||String(quantity).trim()===''||String(price).trim()==='')return null;
  const q=Number(quantity),p=Number(price),gross=q*p;
  return Number.isFinite(gross)&&q>0&&p>=0&&gross<=100_000_000_000_000?Number(gross.toFixed(8)):null;
}
function settlementPickerHtml(){
 return `<div class="form-field">
   <label for="tradeSettlementAccount">예수금 계좌 (선택)</label>
   <select name="cash_account_id" id="tradeSettlementAccount"><option value="">연결 안 함 · 거래 기록만 저장</option></select>
   <p class="field-hint" id="tradeSettlementPreview" role="status">예수금 계좌 확인 중…</p>
   <p class="field-hint">같은 통화의 현금 계좌를 선택하면 장부 잔액만 자동 반영됩니다. 실제 증권사·거래소 주문은 하지 않습니다. 수량 × 단가 (수수료·세금 미반영, 소수점 최대 8자리).</p>
 </div>`;
}
async function setupSettlementPicker(type,fixedCurrency){
 const select=document.getElementById('tradeSettlementAccount'),status=document.getElementById('tradeSettlementPreview');
 if(!select||!status)return;
 const owner=activePortfolioOwnerId,form=modalFormEl,qty=form.elements.quantity,price=form.elements[type==='buy'?'avg_price':'price'];
 const currency=()=>fixedCurrency||form.elements.currency?.value;
 let accounts=[],loaded=false,failed=false;
 function preview(){
   if(!select.isConnected)return;
   const account=accounts.find(a=>String(a.id)===select.value&&a.currency===currency()),gross=settlementGross(qty.value,price.value);
   if(!account){
     status.textContent=(loaded?(failed?'예수금 계좌 조회 실패. 연결 없이 저장할 수 있습니다.':accounts.some(a=>a.currency===currency())?'연결 안 함 · 현금 잔액은 변경되지 않습니다.':'같은 통화의 현금 계좌가 없습니다. 연결 없이 저장됩니다.'):'예수금 계좌 확인 중…')+(gross!==null?' 거래금액 '+settlementAmountText(gross,currency()):'');
     return;
   }
   const signed=type==='buy'?-gross:gross;
   status.textContent=gross===null?'수량과 단가를 입력하세요.':(type==='buy'?'차감 ':'입금 ')+settlementAmountText(gross,currency())+' · 현재 잔액 '+settlementAmountText(account.balance,currency())+' · 예상 잔액 '+settlementAmountText(account.balance+signed,currency())+(type==='buy'&&account.balance<gross?' (잔액 부족: 저장되지 않습니다.)':'');
 }
 function rebuild(){
   if(!select.isConnected)return;
   const prior=select.value,matching=accounts.filter(a=>a.currency===currency());
   const none=new Option('연결 안 함 · 거래 기록만 저장','');
   select.replaceChildren(none,...matching.map(a=>new Option(a.account_name+' · '+settlementAmountText(a.balance,a.currency),String(a.id))));
   if(matching.some(a=>String(a.id)===prior))select.value=prior;
   else select.value='';
   preview();
 }
 select.addEventListener('change',preview);qty.addEventListener('input',preview);price.addEventListener('input',preview);
 if(!fixedCurrency){form.elements.currency?.addEventListener('change',rebuild);form.elements.asset_type?.addEventListener('change',rebuild);}
 preview();
 try{
   const res=await portfolioFetch(API_BASE+'/cash',{cache:'no-store'});
   if(!res.ok)throw Error('cash lookup');
   const rows=await res.json();
   if(activePortfolioOwnerId!==owner||!select.isConnected||modalEl.classList.contains('hidden'))return;
   accounts=Array.isArray(rows)?rows.filter(a=>Number.isSafeInteger(a.id)&&Number.isFinite(a.balance)&&['KRW','USD'].includes(a.currency)):[];
 }catch(err){failed=true;}
 loaded=true;
 if(activePortfolioOwnerId===owner&&select.isConnected)rebuild();
}
function settlementResultText(data){
 const s=data?.settlement;
 return s&&Number.isFinite(s.applied_delta)?'\n예수금 '+(s.applied_delta<0?'차감 ':s.applied_delta>0?'입금 ':'변동 없음 ')+settlementAmountText(Math.abs(s.applied_delta),s.currency)+' · 잔액 '+settlementAmountText(s.balance,s.currency):'';
}
function openHoldingForm(row, defaultAssetType) {
  const isEdit = !!row;
  const assetType = isEdit ? row.asset_type : (defaultAssetType || 'domestic_stock');
  const today = new Date().toISOString().slice(0, 10);

  const exchangeOptions = [
    { value: '', label: '선택 안함' },
    { value: 'NAS', label: 'NAS (나스닥)' },
    { value: 'NYS', label: 'NYS (뉴욕)' },
    { value: 'AMS', label: 'AMS (아멕스)' },
  ];
  const currentExchange = isEdit ? (row.exchange || '') : '';

  const currencyOptions = ['KRW', 'USD'];
  const currentCurrency = isEdit ? row.currency : (assetType === 'overseas_stock' ? 'USD' : 'KRW');

  const fieldsHtml = `
    ${!isEdit ? `<div class="form-field symbol-search"><label for="symbolLookup">종목 검색</label><input id="symbolLookup" type="search" placeholder="삼성전자, AAPL, 비트코인" autocomplete="off" maxlength="60"><div id="symbolLookupStatus" class="field-hint" aria-live="polite"></div><div id="symbolLookupResults" class="symbol-results"></div></div>` : ''}
    <div class="form-field">
      <label>종목코드 (symbol)</label>
      <input name="symbol" required value="${isEdit ? escapeHtml(row.symbol) : ''}" ${isEdit ? 'readonly' : ''}>
      <p class="field-hint" id="symbolHint"></p>
    </div>
    <div class="form-field">
      <label>종목명</label>
      <input name="name" required value="${isEdit ? escapeHtml(row.name) : ''}">
    </div>
    <div class="form-field">
      <label>구분</label>
      <select name="asset_type" id="assetTypeSelect" ${isEdit ? 'disabled' : ''}>
        <option value="domestic_stock" ${assetType === 'domestic_stock' ? 'selected' : ''}>국내 주식</option>
        <option value="overseas_stock" ${assetType === 'overseas_stock' ? 'selected' : ''}>해외 주식</option>
        <option value="crypto" ${assetType === 'crypto' ? 'selected' : ''}>코인</option>
      </select>
    </div>
    <div class="form-field">
      <label>매수일 (자산 변화 추적 시작 기준)</label>
      <input name="purchase_date" type="date" required value="${escapeHtml(isEdit ? (row.purchase_date || today) : today)}">
    </div>
    <div class="form-field">
      <label>섹터 (선택, 예: 배당주/기술주/S&P500)</label>
      <input name="sector" value="${isEdit ? escapeHtml(row.sector || '') : ''}">
    </div>
    <div class="form-field">
      <label>증권사/거래소 (한국투자증권 등)</label>
      <input name="institution" value="${isEdit ? escapeHtml(row.institution || '') : ''}">
    </div>
    <div class="form-field">
      <label>해외거래소 코드 (해외주식만)</label>
      <select name="exchange" id="exchangeSelect">
        ${exchangeOptions
          .map(
            (o) =>
              `<option value="${o.value}" ${o.value === currentExchange ? 'selected' : ''}>${o.label}</option>`
          )
          .join('')}
      </select>
    </div>
    <div class="form-field">
      <label>수량</label>
      <input name="quantity" type="number" step="any" required value="${escapeHtml(isEdit ? row.quantity : 0)}">
    </div>
    <div class="form-field">
      <label>평단가 (매수 원가)</label>
      <input name="avg_price" type="number" step="any" required value="${escapeHtml(isEdit ? row.avg_price : 0)}">
    </div>
    <div class="form-field">
      <label>통화</label>
      <select name="currency" id="currencySelect" required>
        ${currencyOptions
          .map((c) => `<option value="${c}" ${c === currentCurrency ? 'selected' : ''}>${c}</option>`)
          .join('')}
      </select>
    </div>
    ${!isEdit?settlementPickerHtml():''}
    ${!isEdit ? `<div class="form-field" id="buyFxField"><label>매수 당시 원/달러 환율 (선택)</label><input name="fx_rate" type="number" min="0.0001" step="any" placeholder="확인된 실제 환율만 입력"><p class="field-hint">과거 환율이 없으면 추정 원가로 표시합니다.</p></div>` : ''}
  `;

  openModal(isEdit ? '보유 종목 수정' : '보유 종목 추가', fieldsHtml, async (formData) => {
    const payload = Object.fromEntries(formData.entries());
    payload.quantity = Number(payload.quantity);
    payload.avg_price = Number(payload.avg_price);
    if (isEdit) {
      payload.asset_type = row.asset_type; // 수정 시 구분은 변경 불가(select disabled라 폼에 안 실려서 직접 추가)
    }

    const url = isEdit ? `${API_BASE}/holdings/${row.id}` : `${API_BASE}/holdings`;
    const method = isEdit ? 'PUT' : 'POST';

    const res = await portfolioFetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error || '저장 중 오류가 발생했습니다.');
      return;
    }

    const data = await res.json().catch(() => ({}));
    closeModal();

    if (!isEdit && data.merged) {
      alert(
        `이미 보유중인 종목이라 합산했어요.\n합산 후 수량: ${data.quantity}\n합산 후 평단가: ${data.avg_price}`+settlementResultText(data)
      );
    }else if(!isEdit&&data.settlement){alert('매수가 등록됐어요.'+settlementResultText(data));}

    refreshAll();
  });

  // 종목 구분(국내/해외/코인)에 따라 종목코드 입력 힌트를 다르게 보여줍니다.
  const assetTypeSelect = document.getElementById('assetTypeSelect');
  const symbolHint = document.getElementById('symbolHint');

  function updateSymbolHint() {
    const v = assetTypeSelect.value;
    if(!isEdit)modalFormEl.elements.currency.value=v==='overseas_stock'?'USD':'KRW';
    const fx=document.getElementById('buyFxField');if(fx)fx.hidden=v!=='overseas_stock';
    if (v === 'domestic_stock') {
      symbolHint.textContent = '국내 주식: 종목코드 6자리 (예: 005930)';
    } else if (v === 'overseas_stock') {
      symbolHint.textContent = '해외 주식: 티커 심볼 (예: GOOGL, AAPL)';
    } else if (v === 'crypto') {
      symbolHint.textContent =
        '코인: "KRW-" 접두사를 꼭 붙여주세요 (예: KRW-BTC, KRW-ETH). "BTC"만 입력하면 시세를 못 가져와요.';
    }
  }

  updateSymbolHint();
  assetTypeSelect.addEventListener('change', updateSymbolHint);
  setupSymbolLookup();
  if(!isEdit)void setupSettlementPicker('buy');
}

async function deleteHolding(id) {
  if (!confirm('이 보유 종목을 삭제하시겠습니까?')) return;
  try { await requireSaved(await portfolioFetch(`${API_BASE}/holdings/${id}`, { method: 'DELETE' })); } catch(err) { alert(err.message); return; }
  refreshAll();
}

/* ---------------------------------------------------------
   포트폴리오 공유 / 전환
--------------------------------------------------------- */
async function loadPortfolioSwitcher(user){
 const select=document.getElementById('portfolioSwitchSelect'),me=String(user.id);
 const raw=new URL(location.href).searchParams.get('portfolio'),wanted=raw||me;
 select.replaceChildren(new Option('내 포트폴리오',me));
 try{
  const res=await fetch('/api/shares/shared-with-me');if(!res.ok)throw Error('공유 목록 조회 실패');
  const shared=await res.json();for(const s of shared)select.add(new Option((s.display_name||s.email)+'님의 포트폴리오'+(s.permission==='view'?' (읽기 전용)':''),String(s.owner_id)));
  if([...select.options].some(o=>o.value===wanted)){select.value=wanted;activePortfolioOwnerId=Number(wanted);return true;}
 }catch(err){if(wanted===me){select.value=me;activePortfolioOwnerId=Number(me);return true;}}
 select.add(new Option('접근 불가 · 다시 선택',wanted));select.value=wanted;activePortfolioOwnerId=null;
 alert('공유 권한이 없거나 조회할 수 없습니다. 내 포트폴리오를 직접 선택해주세요.');return false;
}
function switchPortfolio(value){if(!/^[1-9]\d*$/.test(value))return;const url=new URL(location.href);url.searchParams.set('portfolio',value);location.assign(url.href);}

function openShareModal() {
  const fieldsHtml = `
    <div class="form-field">
      <label>공유할 사람 이메일 또는 공유용 주소</label>
      <input name="email" type="email" required placeholder="example@email.com 또는 공유용 주소">
    </div>
<div class="form-field"><label>공유 권한</label><select name="permission"><option value="view">읽기 전용</option><option value="edit">수정 가능</option></select></div>
    <div id="shareListContainer" class="share-list"></div>
  `;

  openModal('포트폴리오 공유', fieldsHtml, async (formData) => {
    const email = formData.get('email');

    const res = await fetch('/api/shares', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, permission:formData.get('permission') }),
    });
    const data = await res.json();

    if (!res.ok) {
      alert(data.error || '공유 중 오류가 발생했습니다.');
      return;
    }

    modalFormEl.reset();
    renderShareList();
  });

  renderShareList();
}

async function renderShareList() {
  const container = document.getElementById('shareListContainer');
  if (!container) return;

  try {
    const res = await fetch('/api/shares/my-shares');
    const rows = await res.json();

    if (rows.length === 0) {
      container.innerHTML = '<p class="loading-text">아직 공유한 사람이 없어요.</p>';
      return;
    }

    container.innerHTML = rows
      .map(
        (r) => `<div class="share-item">
          <span>${escapeHtml(r.display_name || r.email)} · ${r.permission==='view'?'읽기 전용':'수정 가능'}</span>
          <button type="button" class="btn btn-sm btn-danger" onclick="revokeShare(${r.id})">취소</button>
        </div>`
      )
      .join('');
  } catch (err) {
    console.error('공유 목록 로딩 실패:', err);
  }
}

async function revokeShare(id) {
  if (!confirm('공유를 취소하시겠습니까?')) return;
  try { await requireSaved(await fetch(`/api/shares/${id}`, { method: 'DELETE' })); } catch(err) { alert(err.message); return; }
  renderShareList();
}

/* ---------------------------------------------------------
   매도 등록
--------------------------------------------------------- */
function openSellForm(row) {
  const today = new Date().toISOString().slice(0, 10);

  const fieldsHtml = `
    <div class="form-field">
      <label>종목</label>
      <input value="${escapeHtml(row.name)} (${escapeHtml(row.symbol)})" disabled>
    </div>
    <div class="form-field">
      <label>보유 수량</label>
      <input value="${escapeHtml(row.quantity)}" disabled>
    </div>
    <div class="form-field">
      <label>매도 수량</label>
      <input name="quantity" type="number" step="any" min="0" max="${escapeHtml(row.quantity)}" required value="${escapeHtml(row.quantity)}">
    </div>
    <div class="form-field">
      <label>매도 단가 (${escapeHtml(row.currency)})</label>
      <input name="price" type="number" step="any" required value="${row.quote_status==='recent'&&row.quote_refresh_status!=='error'?escapeHtml(row.current_price):''}" placeholder="실제 매도 단가 입력">
    </div>
    <div class="form-field">
      <label>매도 일자</label>
      <input name="trade_date" type="date" required value="${today}">
    </div>
    ${settlementPickerHtml()}
    ${row.currency==='USD' ? `<div class="form-field"><label>거래 당시 원/달러 환율 (선택)</label><input name="fx_rate" type="number" min="0.0001" step="any" placeholder="확인된 실제 환율만 입력"><p class="field-hint">과거 환율 미입력 시 손익은 미확인 처리하거나 기존 기록을 보호합니다.</p></div>` : ''}
  `;

  openModal(`매도 등록 - ${row.name}`, fieldsHtml, async (formData) => {
    const payload = Object.fromEntries(formData.entries());
    payload.holding_id = row.id;
    payload.quantity = Number(payload.quantity);
    payload.price = Number(payload.price);

    const res = await portfolioFetch(`${API_BASE}/transactions/sell`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error || '매도 등록 중 오류가 발생했습니다.');
      return;
    }

    const data = await res.json();
    closeModal();
    alert(
      `매도가 등록됐어요.\n실현손익: ${data.realized_pnl===null?'환율 미확인':(data.realized_pnl>=0?'+':'')+formatKRW(data.realized_pnl)+'원'}\n남은 수량: ${data.remaining_quantity}`+settlementResultText(data)
    );
    refreshAll();
  });
  void setupSettlementPicker('sell',row.currency);
}

/* ---------------------------------------------------------
   종목별 상세 가격 차트
--------------------------------------------------------- */
function openStockDetailChart(row) {
  stockDetailCurrentRow = row;
  document.getElementById('chartModalTitle').textContent = `${row.name} (${row.symbol})`;
  document.getElementById('chartModal').classList.remove('hidden');

  const days = Number(document.getElementById('stockDetailRangeSelect').value);
  loadStockDetailChart(row, days);
}

function closeStockDetailChart() {
  document.getElementById('chartModal').classList.add('hidden');
  if (stockDetailChartInstance) {
    stockDetailChartInstance.destroy();
    stockDetailChartInstance = null;
  }
  stockDetailCurrentRow = null;
}

async function loadStockDetailChart(row, days) {
  try {
    const params = new URLSearchParams({ assetType: row.asset_type, days });
    const res = await portfolioFetch(`${API_BASE}/holdings/${encodeURIComponent(row.symbol)}/price-history?${params.toString()}`);
    if (!res.ok) throw new Error('price-history API 응답 오류');
    const rows = await res.json();

    const ctx = document.getElementById('stockDetailChart');
    if (stockDetailChartInstance) {
      stockDetailChartInstance.destroy();
    }

    if (rows.length === 0) {
      stockDetailChartInstance = null;
      ctx.getContext('2d').clearRect(0, 0, ctx.width, ctx.height);
      return;
    }

    stockDetailChartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels: rows.map((r) => r.date),
        datasets: [
          {
            label: '종가',
            data: rows.map((r) => r.close_price),
            borderColor: '#a855f7',
            backgroundColor: 'rgba(168, 85, 247, 0.15)',
            fill: true,
            tension: 0.2,
            pointRadius: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { ticks: { color: '#9a9aa8', maxTicksLimit: 10 }, grid: { display: false } },
          y: { ticks: { color: '#9a9aa8' }, grid: { color: '#262633' } },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (context) => formatPrice(context.raw, row.currency),
            },
          },
        },
      },
    });
  } catch (err) {
    console.error('종목 상세 차트 로딩 실패:', err);
  }
}


/* ---------------------------------------------------------
   거래내역(매수/매도) 히스토리
--------------------------------------------------------- */
function openTransactionHistory(assetType='all') {
  document.getElementById('txAssetTypeFilter').value=['crypto','domestic_stock','overseas_stock'].includes(assetType)?assetType:'all';
  document.getElementById('txHistoryModal').classList.remove('hidden');
  loadTransactionHistory();
}

function closeTransactionHistory() {
  document.getElementById('txHistoryModal').classList.add('hidden');
}

async function loadTransactionHistory() {
  const tbody = document.querySelector('#txHistoryTable tbody');
  const tradeType = document.getElementById('txTypeFilter').value;
  const assetType = document.getElementById('txAssetTypeFilter').value;

  const params = new URLSearchParams();
  if (tradeType !== 'all') params.set('tradeType', tradeType);
  if (assetType !== 'all') params.set('assetType', assetType);

  try {
    const res = await portfolioFetch(`${API_BASE}/transactions?${params.toString()}`);
    if (!res.ok) throw new Error('거래내역 API 응답 오류');
    const rows = await res.json();

    txRowCache = {};
    rows.forEach((t) => {
      txRowCache[t.id] = t;
    });

    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="loading-text">거래내역이 없어요.</td></tr>';
      return;
    }

    tbody.innerHTML = rows
      .map((t) => {
        const currency = t.asset_type === 'overseas_stock' ? 'USD' : 'KRW';
        const isBuy = t.trade_type === 'buy';
        const badge = isBuy
          ? '<span class="trade-type-badge buy">매수</span>'
          : '<span class="trade-type-badge sell">매도</span>';
        const displayName = t.holding_name ? escapeHtml(t.holding_name) : escapeHtml(t.symbol);
        // 같은 종목코드를 증권사 여러 곳에 나눠 보유한 경우 구분할 수 있도록 증권사명도 같이 보여줍니다.
        const institutionSuffix = t.holding_institution ? ` · ${escapeHtml(t.holding_institution)}` : '';
        const pnlCell =
          t.trade_type === 'sell' && t.realized_pnl !== null
            ? `<span class="${t.realized_pnl >= 0 ? 'value-up' : 'value-down'}">${t.realized_pnl >= 0 ? '+' : ''}${formatKRW(t.realized_pnl)}원</span>`
            : (isBuy?'-':'환율 미확인');
        // 연결된 보유 종목이 없는 예전 거래도 이제는 수정/삭제가 가능합니다
        // (수정 시 보유수량 재계산은 연결된 종목이 있을 때만 자동으로 이루어집니다).
        const manageCell = `<button class="btn btn-sm btn-edit" onclick="openEditTransactionForm(txRowCache[${t.id}])">수정</button>
             <button class="btn btn-sm btn-danger" onclick="deleteTransaction(${t.id})">삭제</button>`;

        return `<tr>
          <td>${escapeHtml(t.trade_date)}</td>
          <td>${displayName}<span class="symbol-sub">${escapeHtml(t.symbol)}${institutionSuffix}</span>${t.cash_account_id?`<span class="symbol-sub">예수금 연결 · ${escapeHtml(t.cash_account_name||'계좌')} · ${escapeHtml(settlementAmountText(t.settlement_delta,t.settlement_currency))}</span>`:''}</td>
          <td>${badge}</td>
          <td>${t.quantity.toLocaleString('ko-KR')}</td>
          <td>${formatPrice(t.price, currency)}</td>
          <td>${pnlCell}</td>
          <td class="action-cell">${manageCell}</td>
        </tr>`;
      })
      .join('');
  } catch (err) {
    console.error('거래내역 로딩 실패:', err);
    tbody.innerHTML = '<tr><td colspan="7" class="loading-text">불러오지 못했어요.</td></tr>';
  }
}

/* ---------------------------------------------------------
   거래내역 수정 / 삭제
--------------------------------------------------------- */
function openEditTransactionForm(tx) {
  const currency = tx.asset_type === 'overseas_stock' ? 'USD' : 'KRW';
  const displayName = tx.holding_name || tx.symbol;
  const typeLabel = tx.trade_type === 'buy' ? '매수' : '매도';

  const fieldsHtml = `
    <div class="form-field">
      <label>종목</label>
      <input value="${escapeHtml(displayName)} (${escapeHtml(tx.symbol)}) · ${typeLabel}" disabled>
    </div>
    <div class="form-field">
      <label>수량</label>
      <input name="quantity" type="number" step="any" min="0" required value="${escapeHtml(tx.quantity)}">
    </div>
    <div class="form-field">
      <label>단가 (${currency})</label>
      <input name="price" type="number" step="any" min="0" required value="${escapeHtml(tx.price)}">
    </div>
    <div class="form-field">
      <label>거래일자</label>
      <input name="trade_date" type="date" required value="${escapeHtml(tx.trade_date)}">
    </div>
    ${tx.cash_account_id?`<div class="form-field"><label>연결된 예수금</label>
      <input disabled value="${escapeHtml(tx.cash_account_name||'연결 계좌')} · ${escapeHtml(tx.settlement_currency)}">
      <p class="field-hint" id="settlementEditPreview" role="status"></p>
      <p class="field-hint">수량·단가 수정 시 기존 예수금 반영액과 변경액의 차이만 장부에 반영합니다. 수수료·세금 미반영. 연결 계좌 변경은 불가합니다.</p></div>`:'<p class="field-hint">예수금 미연결 거래입니다. 잔액은 변경되지 않습니다.</p>'}
    ${currency==='USD' ? `<div class="form-field"><label>거래 당시 원/달러 환율 (선택)</label><input name="fx_rate" type="number" min="0.0001" step="any" placeholder="확인된 실제 환율만 입력"><p class="field-hint">과거 환율 미입력 시 손익은 미확인 처리하거나 기존 기록을 보호합니다.</p></div>` : ''}
  `;

  openModal(`거래 수정 - ${displayName}`, fieldsHtml, async (formData) => {
    const payload = Object.fromEntries(formData.entries());
    payload.quantity = Number(payload.quantity);
    payload.price = Number(payload.price);

    const res = await portfolioFetch(`${API_BASE}/transactions/${tx.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json','Idempotency-Key':modalOperationId },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error || '거래 수정 중 오류가 발생했습니다.');
      return;
    }

    const data=await res.json();closeModal();
    if(data.settlement)alert('거래 수정이 완료됐어요.'+settlementResultText(data));
    refreshAll();
  });
  if(tx.cash_account_id){const qty=modalFormEl.elements.quantity,price=modalFormEl.elements.price,status=document.getElementById('settlementEditPreview');const preview=()=>{const gross=settlementGross(qty.value,price.value);if(gross===null){status.textContent='수량과 단가를 확인해주세요.';return;}const delta=Number(((tx.trade_type==='buy'?-gross:gross)-tx.settlement_delta).toFixed(8));status.textContent='예상 추가 반영: '+(delta<0?'차감 ':delta>0?'입금 ':'변동 없음 ')+settlementAmountText(Math.abs(delta),tx.settlement_currency);};qty.addEventListener('input',preview);price.addEventListener('input',preview);preview();}
}

async function deleteTransaction(id) {
  const tx=txRowCache[id];
  if (!confirm('이 거래를 삭제하시겠습니까? 보유수량/평단가가 다시 계산돼요.'+(tx?.cash_account_id?' 연결된 예수금 반영액도 취소됩니다.':''))) return;

  const res = await portfolioFetch(`${API_BASE}/transactions/${id}`, {method:'DELETE',headers:{'Idempotency-Key':crypto.randomUUID?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')}});
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    alert(err.error || '거래 삭제 중 오류가 발생했습니다.');
    return;
  }

  refreshAll();
}

/* ---------------------------------------------------------
   거래내역 화면에서 매도 거래 추가 (매도할 종목 먼저 선택)
--------------------------------------------------------- */
async function openSellPicker(assetType='all') {
  try {
    const res = await portfolioFetch(`${API_BASE}/holdings`);
    if (!res.ok) throw new Error('holdings API 응답 오류');
    const holdings = await res.json();

    const sellable = holdings.filter((h) => h.quantity > 0 && (assetType==='all'||!['crypto','domestic_stock','overseas_stock'].includes(assetType)||h.asset_type===assetType));
    if (sellable.length === 0) {
      alert('매도할 수 있는 보유 종목이 없어요.');
      return;
    }

    const optionsHtml = sellable
      .map(
        (h) =>
          `<option value="${h.id}">${escapeHtml(h.name)} (${escapeHtml(h.symbol)})${h.institution ? ` · ${escapeHtml(h.institution)}` : ''} · 보유 ${h.quantity.toLocaleString('ko-KR')}</option>`
      )
      .join('');

    const fieldsHtml = `
      <div class="form-field">
        <label>매도할 종목</label>
        <select name="holding_id" required>${optionsHtml}</select>
      </div>
    `;

    openModal('매도할 종목 선택', fieldsHtml, (formData) => {
      const holdingId = Number(formData.get('holding_id'));
      const row = sellable.find((h) => h.id === holdingId);
      closeModal();
      if (row) openSellForm(row);
    });
  } catch (err) {
    console.error('보유 종목 로딩 실패:', err);
    alert('보유 종목을 불러오지 못했어요.');
  }
}

/* ---------------------------------------------------------
   초기화
--------------------------------------------------------- */
async function refreshLivePrices() {
  const btn = document.getElementById('refreshPricesBtn');
  const originalText = btn.textContent;
  btn.textContent = '새로고침 중...';
  btn.disabled = true;

  try {
    const res = await requireSaved(await portfolioFetch(`${API_BASE}/holdings/refresh-prices`, { method: 'POST' }));
    const data = await res.json();

    renderRefreshResults(data.results||[]);

    const succeeded=data.results.filter(r=>r.status==='ok').length;
    const failedCount=data.results.length-succeeded;
    const outcome=data.results.length===0?'조회할 종목 없음':succeeded===0?'갱신 실패':failedCount?'일부 성공':'갱신 성공';
    document.getElementById('lastRefreshedAt').textContent=outcome+' · 성공 '+succeeded+' / 실패 '+failedCount+' · '+quoteTime(data.completed_at||data.updated_at)+(data.fx?' · '+(FX_LABELS[data.fx.status]||'환율 미확인'):'');

    const failed = data.results.filter((r) => r.status === 'error');
    if (failed.length > 0) {
      console.error('일부 종목 시세 갱신 실패:', failed);
    }

    await refreshAll();
  } catch (err) {
    console.error('시세 새로고침 실패:', err);
    document.getElementById('lastRefreshedAt').textContent='갱신 실패 · 이전 가격 유지';
    alert('시세 새로고침에 실패했습니다. 이전 가격을 유지합니다.');
  } finally {
    btn.textContent = originalText;
    btn.disabled = false;
  }
}

function renderRefreshResults(results) {
  const panel = document.getElementById('refreshResultsPanel');
  const body = document.getElementById('refreshResultsBody');
  const toggleBtn = document.getElementById('toggleRefreshResultsBtn');
  const tbody = document.querySelector('#refreshResultsTable tbody');

  panel.classList.remove('hidden');
  body.classList.remove('hidden');
  toggleBtn.textContent = '접기';

  tbody.innerHTML = results
    .map((r) => {
      if (r.status === 'ok') {
        return `<tr>
          <td>${escapeHtml(r.name)}</td>
          <td>${escapeHtml(r.symbol)}</td>
          <td>${formatPrice(r.price, r.currency)}</td>
          <td class="value-up">성공<span class="symbol-sub">${escapeHtml(r.source||'')} · ${escapeHtml(quoteTime(r.fetched_at))}</span></td>
        </tr>`;
      }
      return `<tr>
        <td>${escapeHtml(r.name)}</td>
        <td>${escapeHtml(r.symbol)}</td>
        <td>-</td>
        <td class="value-down" title="${escapeHtml(r.error || '')}">실패</td>
      </tr>`;
    })
    .join('');
}

function setupRefreshResultsToggle() {
  const toggleBtn = document.getElementById('toggleRefreshResultsBtn');
  const body = document.getElementById('refreshResultsBody');

  toggleBtn.addEventListener('click', () => {
    const isCollapsed = body.classList.toggle('hidden');
    toggleBtn.textContent = isCollapsed ? '펼치기' : '접기';
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  const user = await requireAuthOrRedirect();
  if (!user) return; // 로그인 안 되어있으면 이미 login.html로 이동됨
  setupUserBar(user);

  document.getElementById('portfolioSwitchSelect').addEventListener('change', (e) => {
    switchPortfolio(e.target.value);
  });
  document.getElementById('shareBtn').addEventListener('click', openShareModal);
  if(!(await loadPortfolioSwitcher(user))) return;
  window.PortfolioWealth?.init({ownerId:activePortfolioOwnerId,canEdit:!document.getElementById('portfolioSwitchSelect').selectedOptions[0]?.textContent.includes('(읽기 전용)')});

  loadMarketTicker();
  loadEconomicCalendar();
  loadSummary();
  setupGoalYearSelect();
  setupGoalInputFormatting();
  loadFinancialGoal();
  loadNetWorthHistory();
  loadCashTable();
  loadRealEstateTable();
  loadCryptoTable();
  loadStockGrowthChart();
  loadCryptoGrowthChart();
  loadCryptoRealizedPnlYears();
  document.getElementById('cryptoGrowthRangeSelect')?.addEventListener('change',e=>loadCryptoGrowthChart(Number(e.target.value)));
  document.getElementById('cryptoGrowthModeSelect')?.addEventListener('change',()=>loadCryptoGrowthChart(Number(document.getElementById('cryptoGrowthRangeSelect')?.value||365)));
  document.getElementById('cryptoRealizedPnlYearSelect')?.addEventListener('change',loadCryptoRealizedPnl);

  await loadInstitutionOptions();
  await loadRealizedPnlYears();
  setupFilterListeners();
  reloadFilteredSections();

  document.getElementById('addCashBtn').addEventListener('click', () => openCashForm(null));
  document.getElementById('addRealEstateBtn').addEventListener('click', () => openRealEstateForm(null));
  document.getElementById('addCryptoBtn').addEventListener('click',()=>openTransactionHistory('crypto'));
  document.getElementById('addStockBtn').addEventListener('click',()=>openTransactionHistory(document.getElementById('marketFilter').value));
  document.getElementById('refreshPricesBtn').addEventListener('click', refreshLivePrices);
  document.getElementById('txHistoryCloseBtn').addEventListener('click', closeTransactionHistory);
  document.getElementById('txTypeFilter').addEventListener('change', loadTransactionHistory);
  document.getElementById('txAssetTypeFilter').addEventListener('change', loadTransactionHistory);
  document.getElementById('addBuyTxBtn').addEventListener('click',()=>{const type=document.getElementById('txAssetTypeFilter').value;openHoldingForm(null,type==='all'?'domestic_stock':type);});
  document.getElementById('addSellTxBtn').addEventListener('click',()=>openSellPicker(document.getElementById('txAssetTypeFilter').value));
  document.getElementById('exportHoldingsBtn').addEventListener('click', exportHoldingsCsv);
  document.getElementById('exportTxHistoryBtn').addEventListener('click', exportTransactionsCsv);

  setupRefreshResultsToggle();

  document.getElementById('growthRangeSelect').addEventListener('change', (e) => {
    loadNetWorthHistory(Number(e.target.value));
  });

  document.getElementById('goalYearSelect').addEventListener('change', loadFinancialGoal);
  document.getElementById('goalSaveBtn').addEventListener('click', saveFinancialGoal);

  document.getElementById('chartModalCloseBtn').addEventListener('click', closeStockDetailChart);
  document.getElementById('stockDetailRangeSelect').addEventListener('change', (e) => {
    if (stockDetailCurrentRow) {
      loadStockDetailChart(stockDetailCurrentRow, Number(e.target.value));
    }
  });

  document.getElementById('stockGrowthRangeSelect').addEventListener('change', (e) => {
    loadStockGrowthChart(Number(e.target.value));
  });

  document.getElementById('realizedPnlYearSelect').addEventListener('change', () => {
    loadRealizedPnl(getCurrentFilters());
  });
});

/* ---------------------------------------------------------
   CSV 내보내기
--------------------------------------------------------- */
function exportHoldingsCsv() {
  window.location.href = `${API_BASE}/export/holdings?ownerId=${encodeURIComponent(activePortfolioOwnerId)}`;
}

function exportTransactionsCsv() {
  const tradeType = document.getElementById('txTypeFilter').value;
  const assetType = document.getElementById('txAssetTypeFilter').value;
  const params = new URLSearchParams();
  params.set('ownerId',String(activePortfolioOwnerId));
  if (tradeType !== 'all') params.set('tradeType', tradeType);
  if (assetType !== 'all') params.set('assetType', assetType);
  window.location.href = `${API_BASE}/export/transactions?${params.toString()}`;
}