/* Account-scoped, additive net assets, debt and monthly reconciliation UI.
   main.js must call PortfolioWealth.init after a validated portfolio switch
   and PortfolioWealth.refresh after existing mutation/quote refresh. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const amountFormatter = new Intl.NumberFormat('ko-KR', {maximumFractionDigits:0});
  const state = {ownerId:null,canEdit:false,ready:false,wealth:null,liabilities:null,monthData:null,
    month:'',wealthGeneration:0,monthGeneration:0,monthDirty:false,monthBusy:false,debtBusy:false,debtId:null,debtKey:null};
  const fields = [
    ['contribution_krw','wealthContribution','순저축','#ad9aee'],
    ['investment_return_krw','wealthInvestment','투자 손익','#e99eac'],
    ['fx_krw','wealthFx','환율 효과','#77bacb'],
    ['adjustment_krw','wealthAdjustment','기타 조정','#b7cfa4']
  ];
  const hasNumber = n => typeof n==='number' && Number.isFinite(n);
  const won = n => hasNumber(n) ? amountFormatter.format(n)+'원' : '미확인';
  const signed = n => !hasNumber(n) ? '미확인' : n===0 ? '0원' : (n>0?'+':'−')+won(Math.abs(n));
  const fieldValue = n => hasNumber(n) ? String(n) : '';
  function el(tag, className, value) {
    const n=document.createElement(tag); if(className)n.className=className;
    if(value!==undefined)n.textContent=String(value);
    return n;
  }
  function text(id,value){$(id).textContent=value;}
  function notice(id,value){
    const n=$(id);n.textContent=value||'';n.hidden=!value;
  }
  function setSigned(n,value){
    n.textContent=signed(value);n.classList.toggle('wn-positive',hasNumber(value)&&value>0);
    n.classList.toggle('wn-negative',hasNumber(value)&&value<0);n.classList.toggle('wn-unknown',!hasNumber(value));
  }
  function today(){
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
    const part=type=>parts.find(p=>p.type===type).value;
    return part('year')+'-'+part('month')+'-'+part('day');
  }
  function validMonth(value){return /^\d{4}-(0[1-9]|1[0-2])$/.test(value)&&value<=today().slice(0,7);}
  function parseMoney(id,label,{required=false,nonnegative=false}={}){
    const raw=$(id).value.trim().replace(/−/g,'-');
    if(raw===''){if(required)throw Error(label+'을(를) 입력해주세요.');return null;}
    if(!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw))throw Error(label+'은(는) 원 단위 정수로 입력해주세요.');
    const n=Number(raw.replace(/,/g,''));
    if(!Number.isSafeInteger(n)||(nonnegative&&n<0))throw Error(label+' 금액을 확인해주세요.');
    return n;
  }
  function key(){
    return window.crypto?.randomUUID?window.crypto.randomUUID():
      Array.from(window.crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  }
  function guardedOwner(){
    if(!state.ready||!state.ownerId||typeof portfolioFetch!=='function'||Number(activePortfolioOwnerId)!==state.ownerId)
      throw Error('포트폴리오를 다시 선택해주세요.');
  }
  async function api(path,options={}){
    guardedOwner();
    const owner=state.ownerId;
    const res=await portfolioFetch(path,options);
    if(state.ownerId!==owner||Number(activePortfolioOwnerId)!==owner)throw Error('포트폴리오가 변경되었습니다.');
    let body;try{body=await res.json();}catch{throw Error('서버 응답을 읽을 수 없습니다. 다시 확인해주세요.');}
    if(!res.ok){const err=new Error(typeof body.error==='string'?body.error:'요청에 실패했습니다. 다시 확인해주세요.');err.status=res.status;throw err;}
    return body;
  }
  function jsonOptions(method,payload,idempotencyKey){
    const headers={'Content-Type':'application/json'};
    if(idempotencyKey)headers['Idempotency-Key']=idempotencyKey;
    return {method,headers,body:JSON.stringify(payload)};
  }
  function fetchError(error){
    return error?.message||'일시적인 조회 오류입니다. 다시 확인해주세요.';
  }
  function renderWealth(w,l){
    state.wealth=w;state.liabilities=l;
    text('wealthAsOf',w?.as_of ? w.as_of+' · 한국시간 기준':'기준일 미확인');
    text('wealthNet',won(w?.net_assets_krw));text('wealthAssets',won(w?.asset_total_krw));
    text('wealthAssetLabel',w?.legacy_negative_asset_count>0?'기존 자산 장부 합계':'자산 장부 합계');
    text('wealthDeduction',won(w?.deducted_liabilities_krw));
    text('wealthNetNote',hasNumber(w?.net_assets_krw)
      ? '자산 장부 합계에서 별도 등록 부채를 차감한 값입니다.'
      : '확인된 자산 및 부채 기준일 정보가 부족합니다.');
    const registered=hasNumber(w?.registered_liability_count)?w.registered_liability_count:l?.items?.length;
    text('wealthDebt',registered===0?'등록 없음':won(w?.liability_total_krw));
    text('wealthPayment',registered===0?'등록 없음':won(w?.monthly_payment_krw));
    const r=hasNumber(w?.asset_total_krw)&&w.asset_total_krw>0&&hasNumber(w?.liability_total_krw)
      ? w.liability_total_krw/w.asset_total_krw*100:null;
    text('wealthDebtRatio',hasNumber(r)?r.toFixed(1)+'%':'미확인');
    $('wealthDebtMeter').style.width=hasNumber(r)?Math.max(0,Math.min(100,r))+'%':'0%';
    text('wealthDebtExcluded',hasNumber(w?.liability_excluded_krw)&&w.liability_excluded_krw>0
      ? '기존 자산에서 이미 차감된 부채 '+won(w.liability_excluded_krw)+'은(는) 추가 차감하지 않았습니다.'
      : '등록 부채는 사용자가 기록한 잔액 기준입니다.');
    const warnings=[];
    if(typeof w?.coverage_warning==='string'&&w.coverage_warning)warnings.push(w.coverage_warning);
    if(w?.legacy_negative_asset_count>0)warnings.push('기존 음수 자산 '+w.legacy_negative_asset_count+'건이 장부에 포함되어 있습니다. 같은 대출을 새로 등록할 때 이미 차감된 부채인지 확인하세요.');
    if(w?.fx_estimated)warnings.push('환율이 확인되지 않아 자산 평가가 추정치일 수 있습니다.');
    if(Array.isArray(w?.unsupported_currencies)&&w.unsupported_currencies.length)warnings.push('미환산 통화: '+w.unsupported_currencies.map(String).join(', '));
    if(w?.asset_as_of&&w.asset_as_of!==w.as_of)warnings.push('자산 장부 기준일: '+w.asset_as_of);
    if(registered===0&&!warnings.some(x=>x.includes('등록')))warnings.push('별도 등록된 부채가 없습니다. 미등록 부채가 없는지 확인해주세요.');
    notice('wealthCoverage',warnings.join('\n'));
    renderDebts(Array.isArray(l?.items)?l.items:[]);
  }
  function renderDebts(items){
    text('wealthDebtCount',items.length+'건');
    const list=$('wealthDebtList');list.replaceChildren();
    if(!items.length){list.append(el('li','wn-muted','등록된 부채가 없습니다. 기존 자산에 포함된 부채는 그대로 유지합니다.'));return;}
    items.forEach(item=>{
      const row=el('li'), content=el('div','wn-debt-item'), desc=el('div'), money=el('div','wn-debt-money');
      desc.append(el('strong','wn-debt-item-name',item.name||'부채'),el('span','wn-debt-item-sub',
        (item.kind||'부채')+' · '+(item.as_of||'잔액 기준일 미확인')+(item.already_in_assets?' · 기존 자산에 반영':' · 별도 차감')));
      money.append(el('strong','',won(item.balance_krw)),el('span','wn-debt-item-sub',
        item.balance_krw===0?'상환 완료':hasNumber(item.monthly_payment_krw)?'월 약정 '+won(item.monthly_payment_krw):'월 약정액 미확인'));
      content.append(desc,money);
      if(state.canEdit){const edit=el('button','wn-button wn-secondary','잔액 기록');edit.type='button';edit.addEventListener('click',()=>openDebt(item));content.append(edit);}
      const history=el('details','wn-history'), summary=el('summary','','잔액 이력'), historyList=el('ul','wn-history-list');
      historyList.append(el('li','','선택하면 이력을 불러옵니다.'));history.append(summary,historyList);
      let loaded=false,loading=false;
      history.addEventListener('toggle',async()=>{
        if(!history.open||loaded||loading)return;loading=true;historyList.replaceChildren(el('li','','불러오는 중…'));
        try{const body=await api('/api/liabilities/'+encodeURIComponent(String(item.id))+'/history');
          if(!history.isConnected)return;
          const records=Array.isArray(body.items)?body.items:[];
          historyList.replaceChildren(...records.map(r=>el('li','','기준 '+(r.as_of||'미확인')+' · 잔액 '+won(r.balance_krw)+(hasNumber(r.monthly_payment_krw)?' · 월 '+won(r.monthly_payment_krw):'')+' · '+(r.already_in_assets?'기존 차감':'별도 차감')+(r.recorded_at?' · 기록 '+r.recorded_at:''))));
          if(!records.length)historyList.append(el('li','','저장된 잔액 이력이 없습니다.'));loaded=true;
        }catch(err){historyList.replaceChildren(el('li','',fetchError(err)+' · 접었다가 다시 열어주세요.'));}finally{loading=false;}
      });
      row.append(content,history);list.append(row);
    });
  }
  async function loadWealth(){
    if(!state.ready)return;
    const gen=++state.wealthGeneration;
    $('wealthReloadBtn').disabled=true;
    const date=today(),q='?as_of='+encodeURIComponent(date);
    try{
      const [w,l]=await Promise.all([api('/api/wealth'+q),api('/api/liabilities'+q)]);
      if(gen!==state.wealthGeneration)return;
      notice('wealthError','');renderWealth(w,l);
    }catch(err){
      if(gen!==state.wealthGeneration)return;
      renderWealth(null,null);text('wealthDebtCount','조회 실패');
      $('wealthDebtList').replaceChildren(el('li','wn-muted','부채 기록을 조회하지 못했습니다.'));
      notice('wealthError',fetchError(err));
    }finally{if(gen===state.wealthGeneration)$('wealthReloadBtn').disabled=false;}
  }
  const sources={verified_detail:'기준일 상세 기록',closed_snapshot:'마감 기록',legacy_snapshot:'기존 스냅샷',snapshot:'기존 스냅샷',live:'현재 자산 조회',manual:'확인 후 직접 입력',missing:'정확한 기준일 자료 없음'};
  function boundarySource(b){
    if(!b)return '기준일 자료 없음';
    const desc=sources[b.source]||'기준일 자료 미확인';
    const candidate=b.asset_as_of&&b.asset_as_of!==b.as_of?' · 참고 자산일 '+b.asset_as_of:'';
    return (b.as_of?b.as_of+' · ':'')+desc+candidate;
  }
  function setMonthControls(){
    const d=state.monthData,open=!!d&&d.status!=='closed',writable=state.canEdit&&open&&!state.monthBusy;
    ['wealthContribution','wealthInvestment','wealthFx','wealthAdjustment','wealthManualOpen','wealthManualClose','wealthManualConfirm','wealthUnknownConfirm'].forEach(id=>$(id).disabled=!writable);
    $('wealthDraftSave').disabled=!writable;
    $('wealthMonthClose').disabled=!writable||!d?.can_close||state.monthDirty||!!(d.requires_confirmation&&!$('wealthUnknownConfirm').checked);
    $('wealthMonth').disabled=state.monthBusy;
    $('wealthDraftSave').textContent=state.monthBusy?'처리 중…':'결산 저장';
    $('wealthMonthClose').textContent=d?.status==='closed'?'마감 완료':'월 마감 확정';
  }
  function displayFlow(d,key){
    const automatic=d?.automatic, manual=d?.[key];
    if(d?.status==='closed')return {value:manual,source:hasNumber(manual)?'마감 확정 기록':'마감 시 미확인'};
    if(hasNumber(automatic?.[key]))return {value:automatic[key],source:String(automatic.source_labels?.[key]||'자동 집계')};
    if(hasNumber(manual))return {value:manual,source:'기존 직접 기록'};
    return {value:null,source:String(automatic?.source_labels?.[key]||'확인 가능한 기록 없음')};
  }
  function renderFlows(d){
    const amounts=fields.map(([k])=>displayFlow(d,k));
    const magnitude=amounts.reduce((sum,item)=>sum+(hasNumber(item.value)?Math.abs(item.value):0),0);
    const composition=$('wealthComposition');composition.replaceChildren();
    const rows=fields.map(([key,id,name,color],i)=>{
      const item=amounts[i], row=el('div','wn-flow-row'),label=el('div','wn-flow-label'),swatch=el('span','wn-swatch'),description=el('div','wn-flow-description');
      swatch.style.background=color;description.append(el('strong','',name),el('small','',item.source));label.append(swatch,description);
      const value=el('strong','wn-flow-value');setSigned(value,item.value);row.append(label,value);
      if(magnitude>0&&hasNumber(item.value)&&item.value!==0){
        const segment=el('span');segment.style.flexGrow=String(Math.abs(item.value));segment.style.background=color;composition.append(segment);
      }
      return row;
    });
    $('wealthFlowRows').replaceChildren(...rows);
    text('wealthCompositionNote',magnitude>0?'확인된 항목의 변동 절댓값 비율':'확인된 변동 없음');
    text('wealthAutomaticCoverage',d?.status==='closed'?'마감 당시 저장된 변동 원인만 표시됩니다.':String(d?.automatic?.coverage_note||'확인 가능한 기록만 표시되며 미확인 금액은 0원으로 간주하지 않습니다.'));
    const known=amounts.filter(x=>hasNumber(x.value));
    const residual=d?.status==='closed'?d?.unclassified_krw:hasNumber(d?.change_krw)&&known.length?d.change_krw-known.reduce((sum,x)=>sum+x.value,0):null;
    text('wealthUnclassified',(known.length<amounts.length?'미분류·미확인 잔여: ':'미분류 변동: ')+signed(residual));
    renderAllocation(d);
    renderCashMovement(d);
  }
  const allocationColors={'현금':'#9d89ef','국내주식':'#dc8bb3','해외주식':'#efbc76','코인':'#7cb8df','부동산':'#78c9ad','보험':'#bbc99d'};
  function renderAllocation(d){
    const auto=d?.automatic||{},items=Array.isArray(auto.allocation)?auto.allocation:Array.isArray(d?.allocation)?d.allocation:[];
    const total=auto.allocation_total_krw??d?.allocation_total_krw,asOf=auto.allocation_as_of??d?.allocation_as_of,source=auto.allocation_source??d?.allocation_source;
    const allocationSource={verified_detail:'기준일 상세 기록',live:'현재 장부',snapshot:'기준일 스냅샷',closed_snapshot:'마감 스냅샷',legacy_snapshot:'기존 스냅샷',missing:'자료 없음'}[source]||source;
    const donut=$('wealthAllocationDonut');donut.style.background='';
    text('wealthAllocationTotal',won(total));
    text('wealthAllocationSource',items.length?[asOf,allocationSource].filter(Boolean).join(' · ')||'기준월 확인 자료':'정확한 기준월 자산 배분 자료 없음');
    const colors=['#9d89ef','#dc8bb3','#efbc76','#7cb8df','#78c9ad','#bbc99d'];
    const normalized=items.map((item,i)=>{const label=String(item.label||'기타'),color=allocationColors[label.replace(/\\s/g,'')]||colors[i%colors.length];return {label,color,amount:item.amount_krw,percent:item.percent};});
    const rows=normalized.map(item=>{
      const row=el('div','wn-allocation-row'),label=el('span'),dot=el('span','wn-allocation-dot');dot.style.background=item.color;
      label.append(dot,el('span','',item.label));row.append(label,el('strong','',won(item.amount)),el('span','wn-allocation-percent',hasNumber(item.percent)&&item.percent>=0?new Intl.NumberFormat('ko-KR',{maximumFractionDigits:1}).format(item.percent)+'%':'—'));return row;
    });
    $('wealthAllocationRows').replaceChildren(...rows);
    const valid=normalized.filter(x=>hasNumber(x.amount)&&x.amount>0&&hasNumber(x.percent)&&x.percent>0);
    const percentTotal=valid.reduce((sum,x)=>sum+x.percent,0);
    // Draw only complete, server-backed proportions (tolerate one-decimal rounding).
    if(valid.length&&Math.abs(percentTotal-100)<1&&normalized.every(x=>hasNumber(x.amount)&&x.amount>=0&&hasNumber(x.percent))){
      let pos=0;donut.style.background='conic-gradient('+valid.map(x=>{const start=pos;pos+=x.percent/percentTotal*100;return x.color+' '+start+'% '+pos+'%';}).join(',')+')';
    }
    const note=['등록 부채 추가 차감 전 장부 기준'];
    if(auto.allocation_warning)note.push(String(auto.allocation_warning));
    if(!items.length)note.push('기준일 자료가 부족하여 임의 배분하지 않습니다.');
    else if(normalized.some(x=>hasNumber(x.amount)&&x.amount<0))note.push('음수 잔액이 포함되어 구성 비율은 표시하지 않습니다.');
    else if(normalized.some(x=>!hasNumber(x.amount)||!hasNumber(x.percent))||!valid.length||Math.abs(percentTotal-100)>=1)note.push('확인되지 않은 비율은 임의 계산하지 않습니다.');
    text('wealthAllocationNote',note.join(' · '));
  }
  function renderCashMovement(d){
    // This cash ledger is informative, separate from confirmed monthly reconciliation categories.
    const movement=d?.cash_movement;
    if($('wealthCashMovement')){
      const net=$('wealthCashMovement'),note=$('wealthCashMovementNote');
      if(!movement?.entry_count){
        setSigned(net,null);net.textContent=d?'기록 없음':'조회 중';
        if(note)note.textContent='앞으로 현금 계좌 추가·입출금·잔액 수정·삭제 시 자동 기록됩니다. 이전 기록은 추정하지 않습니다.';
      }else{
        setSigned(net,movement.net_krw);
        if(!hasNumber(movement.net_krw))net.textContent='환산 미확인';
        const detail=[movement.entry_count+'건 · '+movement.coverage_since+'부터 기록',hasNumber(movement.inflow_krw)?'증가 '+signed(movement.inflow_krw):'',hasNumber(movement.outflow_krw)?'감소 '+signed(movement.outflow_krw):'',
          hasNumber(movement.unclassified_krw)&&movement.unclassified_krw!==0?'미분류 '+signed(movement.unclassified_krw):'',hasNumber(movement.external_krw)&&movement.external_krw!==0?'외부 입출금 '+signed(movement.external_krw):'',
          hasNumber(movement.transfer_krw)&&movement.transfer_krw!==0?'계좌·투자 이동 '+signed(movement.transfer_krw):'',hasNumber(movement.correction_krw)&&movement.correction_krw!==0?'잔액 보정 '+signed(movement.correction_krw):''];
        if(movement.unconverted_count){detail.push('환율 미확인 '+movement.unconverted_count+'건'+(hasNumber(movement.known_net_krw)?' · 환산 확인분 '+signed(movement.known_net_krw):''));}
        detail.push('현금 증감 자체는 순저축·투자수익이 아닙니다. 이동·보정은 별도로 구분됩니다.');
        if(note)note.textContent=detail.filter(Boolean).join(' · ');
      }
    }
  }
  function renderMonth(d){
    state.monthData=d;
    state.monthDirty=false;
    text('wealthMonthStatus',!d?'조회 불가':d.status==='closed'?'마감 완료':'자동 조회');
    setSigned($('wealthChange'),d?.change_krw);
    text('wealthOpening',won(d?.opening?.net_assets_krw));text('wealthOpeningSource',boundarySource(d?.opening));
    text('wealthClosing',won(d?.closing?.net_assets_krw));text('wealthClosingSource',boundarySource(d?.closing));
    text('wealthMonthExplanation',d?.status==='closed'?'마감 확정된 기록으로 이후 현재 자산 변화와 무관하게 유지됩니다.':
      state.month===today().slice(0,7)?'이번 달은 진행 중입니다. 월말 값은 확정 전 현재 기준 값입니다.':
      '정확한 월초·월말 순자산을 확인해야 변동액이 계산됩니다.');
    renderFlows(d);
    fields.forEach(([k,id])=>$(id).value=fieldValue(d?.automatic?.legacy_manual_values && Object.prototype.hasOwnProperty.call(d.automatic.legacy_manual_values,k)?d.automatic.legacy_manual_values[k]:d?.[k]));
    const openEditable=!!d&&d.status!=='closed'&&(!hasNumber(d.opening?.net_assets_krw)||d.opening?.source==='manual');
    const closeEditable=!!d&&d.status!=='closed'&&state.month<today().slice(0,7)&&(!hasNumber(d.closing?.net_assets_krw)||d.closing?.source==='manual');
    $('wealthManualFields').hidden=!(state.canEdit&&(openEditable||closeEditable));
    $('wealthManualOpenRow').hidden=!openEditable;$('wealthManualCloseRow').hidden=!closeEditable;
    $('wealthManualOpen').value=d?.opening?.source==='manual'?fieldValue(d.opening.net_assets_krw):'';
    $('wealthManualClose').value=d?.closing?.source==='manual'?fieldValue(d.closing.net_assets_krw):'';
    $('wealthManualConfirm').checked=false;$('wealthUnknownConfirm').checked=false;
    const warnings=Array.isArray(d?.warnings)?d.warnings.map(String).filter(Boolean):[];
    notice('wealthMonthWarnings',warnings.join('\n'));
    $('wealthUnknownRow').hidden=!(state.canEdit&&d?.status!=='closed'&&d?.requires_confirmation&&d?.can_close);
    text('wealthCloseNote',d?.status==='closed'
      ? '마감 일시: '+(d.closed_at||'기록됨')+' · 확정된 기록은 수정할 수 없습니다.'
      : '지난달까지의 기록만 마감할 수 있습니다. 수정한 결산은 저장 후 마감하세요.');
    setMonthControls();
  }
  async function loadMonth(force=false){
    if(!state.ready||!validMonth(state.month)||((state.monthDirty||state.monthBusy)&&!force))return;
    const selected=state.month,gen=++state.monthGeneration;
    $('wealthDraftSave').disabled=true;$('wealthMonthClose').disabled=true;
    try{
      const d=await api('/api/reconciliations/'+encodeURIComponent(selected));
      if(gen!==state.monthGeneration||selected!==state.month)return;
      // An edit begun after the request started must never be overwritten by an automatic refresh.
      if(!force&&state.monthDirty){renderCashMovement(d);setMonthControls();return;}
      notice('wealthMonthError','');renderMonth(d);
    }catch(err){
      if(gen!==state.monthGeneration||selected!==state.month)return;
      if(!state.monthDirty)renderMonth(null);notice('wealthMonthError',fetchError(err));
    }
  }
  function checkMonthChanged(){
    const value=$('wealthMonth').value;
    if(!validMonth(value)){notice('wealthMonthError','올바른 지난 월 또는 이번 달을 선택해주세요.');$('wealthMonth').value=state.month;return;}
    if(state.monthBusy){$('wealthMonth').value=state.month;return;}
    if(state.monthDirty&&!window.confirm('저장하지 않은 결산 기록이 있습니다. 다른 달로 이동할까요?')){$('wealthMonth').value=state.month;return;}
    $('wealthAdvanced').open=false;state.month=value;state.monthDirty=false;state.monthData=null;++state.monthGeneration;
    text('wealthMonthWriteMessage','');renderMonth(null);text('wealthMonthStatus','조회 중…');void loadMonth(true);
  }
  function markDirty(){
    if(state.monthBusy||!state.monthData||state.monthData.status==='closed')return;
    state.monthDirty=true;$('wealthUnknownConfirm').checked=false;setMonthControls();
  }
  function draftPayload(){
    const d=state.monthData,payload={};
    fields.forEach(([key,id,name])=>payload[key]=parseMoney(id,name));
    let changed=false;
    const manualPairs=[['wealthManualOpenRow','wealthManualOpen','opening_net_assets_krw',d?.opening],
      ['wealthManualCloseRow','wealthManualClose','closing_net_assets_krw',d?.closing]];
    if(!$('wealthManualFields').hidden)manualPairs.forEach(([row,id,key,b])=>{
      if($(row).hidden)return;
      const n=parseMoney(id,'기준일 순자산'),original=b?.source==='manual'?b.net_assets_krw:null;
      if(n===null&&hasNumber(original))throw Error('이미 직접 확인한 순자산을 임의로 삭제할 수 없습니다. 확인된 값을 유지하거나 수정해주세요.');
      if(n!==null&&n!==original){payload[key]=n;changed=true;}
    });
    if(changed){if(!$('wealthManualConfirm').checked)throw Error('직접 입력한 금액이 해당 기준일의 순자산인지 확인해주세요.');payload.confirm_manual_values=true;}
    return payload;
  }
  async function saveMonth(event){
    event.preventDefault();
    if(!state.canEdit||state.monthBusy||!state.monthData||state.monthData.status==='closed')return;
    try{
      const payload=draftPayload(),selected=state.month;
      state.monthBusy=true;setMonthControls();text('wealthMonthWriteMessage','저장 중…');
      await api('/api/reconciliations/'+encodeURIComponent(selected),jsonOptions('PUT',payload));
      state.monthDirty=false;text('wealthMonthWriteMessage','결산을 저장했습니다.');await loadMonth(true);
    }catch(err){text('wealthMonthWriteMessage',fetchError(err)+' 입력값을 유지했습니다.');}
    finally{state.monthBusy=false;setMonthControls();}
  }
  async function closeMonth(){
    const d=state.monthData;
    if(!state.canEdit||state.monthBusy||state.monthDirty||!d?.can_close||d.status==='closed')return;
    const confirmUnknown=!!$('wealthUnknownConfirm').checked;
    if(d.requires_confirmation&&!confirmUnknown)return;
    if(!window.confirm(state.month+' 월 결산을 마감할까요? 확정된 기록은 수정되지 않습니다.'))return;
    try{
      state.monthBusy=true;setMonthControls();text('wealthMonthWriteMessage','마감 처리 중…');
      await api('/api/reconciliations/'+encodeURIComponent(state.month)+'/close',jsonOptions('POST',{confirm_unknown:confirmUnknown}));
      text('wealthMonthWriteMessage','월 결산이 마감되었습니다.');state.monthDirty=false;await loadMonth(true);
    }catch(err){text('wealthMonthWriteMessage',fetchError(err));}
    finally{state.monthBusy=false;setMonthControls();}
  }
  function openDebt(item){
    if(!state.canEdit||state.debtBusy)return;
    state.debtId=item?.id??null;state.debtKey=key();
    text('wealthDebtDialogTitle',item?'부채 잔액 수정 기록':'부채 추가');
    $('wealthDebtForm').reset();$('wealthDebtName').value=item?.name||'';$('wealthDebtKind').value=item?.kind||'';
    $('wealthDebtDate').value=today();$('wealthDebtDate').max=today();
    $('wealthDebtPrincipal').value=fieldValue(item?.principal_krw);$('wealthDebtBalance').value=fieldValue(item?.balance_krw);$('wealthDebtPayment').value=fieldValue(item?.monthly_payment_krw);
    document.querySelectorAll('[name="wealthDebtIncluded"]').forEach(r=>r.checked=!!item&&typeof item.already_in_assets==='boolean'&&r.value===String(item.already_in_assets));
    text('wealthDebtFormMessage','');$('wealthDebtSave').disabled=false;
    const dialog=$('wealthDebtDialog');
    if(!dialog.open&&typeof dialog.showModal==='function')dialog.showModal();
    else if(!dialog.open)dialog.setAttribute('open','');
  }
  function closeDebt(){
    if(state.debtBusy)return;const dialog=$('wealthDebtDialog');
    if(typeof dialog.close==='function')dialog.close();else dialog.removeAttribute('open');
    state.debtId=null;state.debtKey=null;
  }
  async function saveDebt(event){
    event.preventDefault();if(!state.canEdit||state.debtBusy)return;
    const name=$('wealthDebtName').value.trim(),kind=$('wealthDebtKind').value.trim(),date=$('wealthDebtDate').value;
    const included=document.querySelector('[name="wealthDebtIncluded"]:checked');
    try{
      if(!name||name.length>100)throw Error('부채명을 입력해주세요.');
      if(!kind||kind.length>40)throw Error('부채 종류를 입력해주세요.');
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>today()||!$('wealthDebtDate').checkValidity())throw Error('올바른 잔액 기준일을 입력해주세요.');
      if(!included)throw Error('기존 자산에 이미 반영된 부채인지 선택해주세요.');
      const payload={name,kind,as_of:date,balance_krw:parseMoney('wealthDebtBalance','대출 잔액',{required:true,nonnegative:true}),
        principal_krw:parseMoney('wealthDebtPrincipal','최초 대출 원금',{nonnegative:true}),monthly_payment_krw:parseMoney('wealthDebtPayment','월 약정 상환액',{nonnegative:true}),already_in_assets:included.value==='true'};
      state.debtBusy=true;$('wealthDebtSave').disabled=true;$('wealthDebtCancel').disabled=true;text('wealthDebtFormMessage','저장 중…');
      const method=state.debtId===null?'POST':'PUT',url='/api/liabilities'+(state.debtId===null?'':'/'+encodeURIComponent(String(state.debtId)));
      await api(url,jsonOptions(method,payload,state.debtKey));
      state.debtBusy=false;closeDebt();$('wealthLiabilitiesDetail').open=true;
      await loadWealth();await loadMonth(false);
    }catch(err){
      text('wealthDebtFormMessage',fetchError(err)+' 입력값을 유지했습니다.');
    }finally{state.debtBusy=false;$('wealthDebtSave').disabled=false;$('wealthDebtCancel').disabled=false;}
  }
  function init(context={}){
    const id=Number(context.ownerId);
    if(!Number.isSafeInteger(id)||id<=0||typeof portfolioFetch!=='function'||Number(activePortfolioOwnerId)!==id)return;
    if(state.ready&&state.ownerId===id){state.canEdit=context.canEdit===true;$('wealthReadOnly').hidden=state.canEdit;$('wealthDebtAdd').disabled=!state.canEdit;setMonthControls();refresh();return;}
    ++state.wealthGeneration;++state.monthGeneration;
    $('wealthAdvanced').open=false;state.ownerId=id;state.canEdit=context.canEdit===true;state.ready=true;state.monthDirty=false;state.monthBusy=false;state.debtBusy=false;
    if($('wealthDebtDialog').open)closeDebt();renderWealth(null,null);notice('wealthError','');notice('wealthMonthError','');
    $('wealthDashboard').hidden=false;$('wealthReadOnly').hidden=state.canEdit;$('wealthDebtAdd').disabled=!state.canEdit;
    state.month=today().slice(0,7);$('wealthMonth').value=state.month;$('wealthMonth').max=state.month;
    renderMonth(null);text('wealthMonthStatus','조회 중…');
    void loadWealth();void loadMonth(true);
  }
  function refresh(){if(!state.ready)return;void loadWealth();if(state.monthDirty&&!state.monthBusy&&validMonth(state.month)){const selected=state.month,gen=++state.monthGeneration;void api('/api/reconciliations/'+encodeURIComponent(selected)).then(d=>{if(gen===state.monthGeneration&&selected===state.month)renderCashMovement(d);}).catch(()=>{});}else void loadMonth(false);}
  $('wealthReloadBtn').addEventListener('click',refresh);
  $('wealthDebtAdd').addEventListener('click',()=>openDebt(null));
  $('wealthDebtCancel').addEventListener('click',closeDebt);
  $('wealthDebtDialog').addEventListener('cancel',e=>{if(state.debtBusy)e.preventDefault();});
  $('wealthDebtForm').addEventListener('submit',saveDebt);
  $('wealthMonth').addEventListener('change',checkMonthChanged);
  $('wealthReconciliationForm').addEventListener('submit',saveMonth);
  ['wealthContribution','wealthInvestment','wealthFx','wealthAdjustment','wealthManualOpen','wealthManualClose'].forEach(id=>$(id).addEventListener('input',markDirty));
  $('wealthUnknownConfirm').addEventListener('change',setMonthControls);
  $('wealthMonthClose').addEventListener('click',closeMonth);
  window.PortfolioWealth={init,refresh};
}());
