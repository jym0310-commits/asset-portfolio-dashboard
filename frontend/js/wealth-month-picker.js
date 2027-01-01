/* Accessible, app-themed month selector.
   The existing wealthMonth input is retained as a hidden YYYY-MM value.
   Only a user selection of a different valid value dispatches its existing change event.
   wealth-dashboard.js remains the single owner of month loading and unsaved-change protection. */
(function(){
  'use strict';
  const input=document.getElementById('wealthMonth');
  const trigger=document.getElementById('wealthMonthButton');
  const caption=document.getElementById('wealthMonthButtonText');
  const dialog=document.getElementById('wealthMonthPicker');
  const grid=document.getElementById('wealthMonthGrid');
  const yearLabel=document.getElementById('wealthMonthPickerYear');
  const prev=document.getElementById('wealthMonthPrevYear');
  const next=document.getElementById('wealthMonthNextYear');
  const shortcut=document.getElementById('wealthMonthCurrent');
  const closeButton=document.getElementById('wealthMonthPickerClose');
  if(![input,trigger,caption,dialog,grid,yearLabel,prev,next,shortcut,closeButton].every(Boolean))return;
  const minYear=1970;
  let shownYear=0,focusMonth=1,buttons=[];
  const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit'});
  function currentMonth(){
    const parts=formatter.formatToParts(new Date());
    const y=parts.find(p=>p.type==='year').value,m=parts.find(p=>p.type==='month').value;
    return y+'-'+m;
  }
  function valueOf(y,m){return String(y).padStart(4,'0')+'-'+String(m).padStart(2,'0');}
  function valid(value){
    return typeof value==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(value)&&value>='1970-01'&&value<=currentMonth();
  }
  function parts(value){const [y,m]=value.split('-').map(Number);return {y,m};}
  function label(value){const {y,m}=parts(value);return y+'년 '+m+'월';}
  function maxMonth(year){
    const {y,m}=parts(currentMonth());
    return year===y?m:year<y?12:0;
  }
  function syncButton(){
    caption.textContent=valid(input.value)?label(input.value):'월 선택';
    trigger.disabled=input.disabled||!valid(input.value);
    if(trigger.disabled&&dialog.open)closePicker();
  }
  function setFocusIndex(m,moveFocus=false){
    focusMonth=Math.max(1,Math.min(maxMonth(shownYear),m));
    buttons.forEach((b,i)=>b.tabIndex=(i+1===focusMonth&&!b.disabled)?0:-1);
    if(moveFocus&&buttons[focusMonth-1]&&!buttons[focusMonth-1].disabled)buttons[focusMonth-1].focus({preventScroll:true});
  }
  function renderYear(targetMonth=focusMonth,moveFocus=false){
    const now=parts(currentMonth());
    shownYear=Math.max(minYear,Math.min(now.y,shownYear));
    yearLabel.textContent=shownYear+'년';
    grid.setAttribute('aria-label',shownYear+'년 월 선택');
    prev.disabled=shownYear<=minYear;
    next.disabled=shownYear>=now.y;
    buttons=Array.from({length:12},(_,i)=>{
      const month=i+1,value=valueOf(shownYear,month),b=document.createElement('button');
      b.type='button';b.className='wn-month-choice';b.textContent=month+'월';
      b.disabled=!valid(value);b.setAttribute('aria-pressed',String(input.value===value));
      b.setAttribute('aria-label',label(value)+(value===currentMonth()?', 이번 달':'')+(b.disabled?', 선택 불가':''));
      b.classList.toggle('is-current',value===currentMonth());
      b.addEventListener('focus',()=>setFocusIndex(month));
      b.addEventListener('click',()=>choose(value));
      b.addEventListener('keydown',event=>{
        let wanted;
        if(event.key==='ArrowLeft')wanted=month-1;
        else if(event.key==='ArrowRight')wanted=month+1;
        else if(event.key==='ArrowUp')wanted=month-3;
        else if(event.key==='ArrowDown')wanted=month+3;
        else if(event.key==='Home')wanted=1;
        else if(event.key==='End')wanted=maxMonth(shownYear);
        else if(event.key==='PageUp'||event.key==='PageDown'){
          event.preventDefault();changeYear(event.key==='PageUp'?-1:1,month,true);return;
        }else return;
        event.preventDefault();setFocusIndex(wanted,true);
      });
      return b;
    });
    grid.replaceChildren(...buttons);
    setFocusIndex(targetMonth,moveFocus);
  }
  function changeYear(direction,desiredMonth=focusMonth,moveFocus=false){
    const target=shownYear+direction,y=parts(currentMonth()).y;
    if(target<minYear||target>y)return;
    shownYear=target;renderYear(desiredMonth,moveFocus);
    // If navigation reaches an endpoint, keep focus reachable rather than
    // letting the just-disabled year button push it back to the document.
    if(!moveFocus&&document.activeElement?.disabled)setFocusIndex(focusMonth,true);
  }
  function onClosed(){
    trigger.setAttribute('aria-expanded','false');
    syncButton();
    if(!trigger.disabled)trigger.focus({preventScroll:true});
  }
  function closePicker(){
    if(!dialog.open)return;
    if(typeof dialog.close==='function')dialog.close();
    else{dialog.removeAttribute('open');onClosed();}
  }
  function openPicker(){
    if(trigger.disabled||dialog.open)return;
    const chosen=parts(input.value);
    shownYear=chosen.y;renderYear(chosen.m);
    trigger.setAttribute('aria-expanded','true');
    if(typeof dialog.showModal==='function')dialog.showModal();
    else dialog.setAttribute('open','');
    setFocusIndex(chosen.m,true);
  }
  function choose(value){
    if(input.disabled||!valid(value))return;
    if(input.value===value){closePicker();return;}
    // The prior listener is synchronous and can restore the old value when the
    // existing unsaved-edit confirmation is declined. Reflect that result.
    input.value=value;
    input.dispatchEvent(new Event('change',{bubbles:true}));
    syncButton();
    if(input.value===value){closePicker();}
    else if(dialog.open){
      const restored=valid(input.value)?parts(input.value):parts(currentMonth());
      shownYear=restored.y;renderYear(restored.m,true);
    }
  }
  trigger.addEventListener('click',openPicker);
  closeButton.addEventListener('click',closePicker);
  prev.addEventListener('click',()=>changeYear(-1));
  next.addEventListener('click',()=>changeYear(1));
  shortcut.addEventListener('click',()=>choose(currentMonth()));
  dialog.addEventListener('close',onClosed);
  dialog.addEventListener('click',event=>{
    if(event.target!==dialog)return;
    const rect=dialog.getBoundingClientRect();
    if(event.clientX<rect.left||event.clientX>=rect.right||event.clientY<rect.top||event.clientY>=rect.bottom)closePicker();
  });
  // Native dialog provides focus trapping and Escape. Retain usable focus and
  // cancellation on older browsers with no showModal() implementation.
  dialog.addEventListener('keydown',event=>{
    if(typeof dialog.showModal==='function')return;
    if(event.key==='Escape'){event.preventDefault();closePicker();return;}
    if(event.key==='Tab'){
      const options=Array.from(dialog.querySelectorAll('button:not(:disabled)')).filter(b=>b.tabIndex>=0);
      const first=options[0],last=options[options.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
    }
  });
  // Hidden inputs reflect programmatic .value changes to their value attribute;
  // watch initial load, restored selection and busy/disabled state. This is
  // rendering only: never emit a second change or issue an API request.
  const observer=new MutationObserver(syncButton);
  observer.observe(input,{attributes:true,attributeFilter:['value','disabled','max']});
  input.addEventListener('change',syncButton);
  syncButton();
}());
