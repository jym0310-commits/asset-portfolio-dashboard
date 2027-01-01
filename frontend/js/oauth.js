(() => {
  'use strict';
  const api = '/api/auth/oauth',
    names = { google: 'Google', kakao: '카카오' },
    trusted = { google: 'https://accounts.google.com', kakao: 'https://kauth.kakao.com' };
  const msgs = {
    unlinked: '연결되지 않은 계정이에요. 기존 회원은 이메일 로그인 후 연결하고, 처음이라면 회원가입 탭에서 소셜로 가입하세요.',
    failed: '소셜 인증 또는 연결에 실패했어요. 다시 시도해주세요.',
    disabled: '아직 설정되지 않은 로그인 방식입니다.',
    linked: '연결되었어요. 다음 로그인부터 사용할 수 있습니다.',
    conflict: '이미 다른 계정에 연결되었거나 다른 소셜 계정이 연결되어 있습니다.',
  };
  const msg = new URLSearchParams(location.search).get('oauth');
  if (msg && Object.hasOwn(msgs, msg)) history.replaceState(null, '', location.pathname);
  function setMessage(el, text) {
    if (!el) return;
    el.textContent = text;
    el.classList.remove('hidden');
  }
  function makeButton(text, fn, p) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn auth-submit oauth-button oauth-' + p;
    b.textContent = text;
    b.addEventListener('click', fn);
    return b;
  }
  async function status() {
    const res = await fetch(api + '/status', { cache: 'no-store' });
    if (!res.ok) throw Error('status');
    return res.json();
  }
  function filtered(list) {
    return Array.isArray(list) ? list.filter((p) => Object.hasOwn(names, p)) : [];
  }
  function redirectProvider(data, p) {
    const u = new URL(data.url);
    if (u.origin !== trusted[p]) throw Error('url');
    location.assign(u.toString());
  }
  async function setup() {
    const login = document.getElementById('oauthLogin');
    const settingsLink = document.getElementById('oauthSettingsLink');
    const form = document.getElementById('oauthLinkForm');
    if (!login && !settingsLink && !form) return;
    let s;
    try { s = await status(); } catch {
      if (form) setMessage(document.getElementById('oauthSettingsMessage'), '설정을 불러오지 못했습니다. 다시 시도해주세요.');
      return;
    }
    const enabled = filtered(s.providers), linked = filtered(s.linked);
    const canonical = s.canonicalOrigin && /^https:\/\//.test(s.canonicalOrigin) ? s.canonicalOrigin : null;
    if (login && enabled.length) {
      login.classList.remove('hidden');
      const slot = document.getElementById('oauthLoginButtons'),
        message = document.getElementById('oauthLoginMessage'),
        heading = document.getElementById('oauthHeading'),
        consent = document.getElementById('oauthSignupConsent'),
        terms = document.getElementById('oauthSignupTerms'),
        privacy = document.getElementById('oauthSignupPrivacy'),
        hint = document.getElementById('oauthLoginHint'),
        signupBtn = document.getElementById('signupTabBtn'),
        loginBtn = document.getElementById('loginTabBtn'),
        signupForm = document.getElementById('signupForm');
      if (msg && msgs[msg]) setMessage(message, msgs[msg]);
      if (canonical && location.origin !== canonical) {
        const link = document.createElement('a');
        link.className = 'btn btn-primary auth-submit';
        link.textContent = '새 주소에서 소셜 로그인 또는 가입';
        link.href = canonical + '/login.html';
        slot.append(link);
        hint.textContent = '기존 이메일 로그인은 이 주소에서도 계속 사용할 수 있어요.';
        return;
      }
      function render(signup) {
        login.classList.remove('hidden');
        document.getElementById("forgotPasswordRow").classList.toggle("hidden", signup);
        heading.textContent = signup ? '소셜 계정으로 가입' : '소셜 계정으로 로그인';
        consent.classList.toggle('hidden', !signup);
        hint.textContent = signup ? '또는 아래 이메일 가입 양식을 이용하세요.' : '처음이라면 회원가입 탭에서 Google·카카오로 가입하세요.';
        if (signup) signupForm.before(login); else signupForm.after(login);
        slot.replaceChildren();
        for (const p of enabled) slot.append(makeButton(names[p] + (signup ? '로 가입' : '로 로그인'), async () => {
          if (!signup) { location.assign(api + '/' + p + '/start'); return; }
          if (!terms.checked || !privacy.checked) {
            setMessage(message,'필수 약관과 개인정보 수집·이용에 동의해주세요.');
            return;
          }
          const buttons = Array.from(slot.querySelectorAll('button'));
          buttons.forEach(b => b.disabled = true);
          try {
            const res = await fetch(api + '/' + p + '/signup', {
              method:'POST', headers:{'Content-Type':'application/json'},
              body: JSON.stringify({terms_agreed:terms.checked, privacy_agreed:privacy.checked})
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) { setMessage(message,data.error || '가입을 시작하지 못했습니다.');return; }
            redirectProvider(data,p);
          } catch {setMessage(message,'가입을 시작하지 못했습니다. 다시 시도해주세요.');}
          finally {buttons.forEach(b => b.disabled = false);}
        },p));
      }
      loginBtn.addEventListener('click',() => render(false));
      signupBtn.addEventListener('click',() => render(true));
      document.getElementById('forgotPasswordLink').addEventListener('click',() => login.classList.add('hidden'));
      render(signupBtn.classList.contains('active'));
    }
    if (settingsLink && s.signedIn && (enabled.length || linked.length)) {
      settingsLink.classList.remove('hidden');
      if (canonical && location.origin !== canonical) settingsLink.href = canonical + '/oauth-settings.html';
    }
    if (!form) return;
    if (canonical && location.origin !== canonical) {
      location.replace(canonical + '/oauth-settings.html');
      return;
    }
    if (!s.signedIn) { location.replace('login.html'); return; }
    form.addEventListener('submit',(e)=>e.preventDefault());
    const box=document.getElementById('oauthSettingsButtons'), message=document.getElementById('oauthSettingsMessage'),
      pw=document.getElementById('oauthPassword'), agree=document.getElementById('oauthAgree');
    if (msg && msgs[msg]) setMessage(message,msgs[msg]);
    if (s.socialOnly) {
      pw.required=false; pw.classList.add('hidden');
      document.getElementById('oauthPasswordLabel').classList.add('hidden');
      const proof=document.getElementById('socialProofHint');
      setMessage(proof,s.recentSocialAuth ? '최근 소셜 인증이 확인됐어요. 지금 다른 계정을 연결하거나 해제할 수 있습니다.' : '연결 변경이 필요하면 로그아웃 후 기존 소셜 계정으로 다시 로그인하고 5분 이내 진행해주세요.');
      if (s.shareAddress) {
        document.getElementById('socialShareAddress').classList.remove('hidden');
        const input=document.getElementById('socialShareValue');input.value=s.shareAddress;
        document.getElementById('copySocialShare').addEventListener('click',async()=>{
          try {await navigator.clipboard.writeText(input.value);setMessage(message,'공유용 주소를 복사했어요.');}
          catch {input.focus();input.select();setMessage(message,'주소를 길게 눌러 복사해주세요.');}
        });
      }
    }
    if (!enabled.length && !linked.length) {setMessage(message,'아직 소셜 로그인 설정이 완료되지 않았어요.');return;}
    for (const p of Array.from(new Set([...enabled,...linked]))) {
      const connected=linked.includes(p);
      const last=s.socialOnly&&connected&&linked.length===1;
      const b=makeButton(names[p]+(last?' 연결됨 (마지막 로그인 수단)':connected?' 연결 해제(이 앱)':' 연결하기'),async()=>{
        if (last) return;
        if (s.socialOnly && !s.recentSocialAuth) {setMessage(message,'다시 로그인한 뒤 5분 안에 연결해주세요.');return;}
        if (!s.socialOnly && !pw.value) {setMessage(message,'현재 비밀번호를 입력해주세요.');pw.focus();return;}
        if (!connected && !agree.checked) {setMessage(message,'소셜 로그인 개인정보 안내에 동의해주세요.');return;}
        if (connected && !confirm(names[p]+' 로그인 연결을 해제할까요? 다른 로그인 수단은 유지됩니다.')) return;
        const buttons=Array.from(box.querySelectorAll('button'));buttons.forEach(b=>b.disabled=true);
        try {
          const res=await fetch(api+'/'+p+(connected?'/unlink':'/link'),{
            method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({password:pw.value,agree:agree.checked})
          });
          pw.value='';const data=await res.json().catch(()=>({}));
          if(!res.ok){setMessage(message,data.error||'현재 로그인과 연결 상태를 확인해주세요.');return;}
          if(connected){location.replace('oauth-settings.html');return;}
          redirectProvider(data,p);
        } catch {setMessage(message,'연결 처리에 실패했습니다. 다시 시도해주세요.');}
        finally {buttons.forEach(b=>b.disabled=b.dataset.last==='true');}
      },p);
      if(last){b.disabled=true;b.dataset.last='true';}
      box.append(b);
    }
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setup);else setup();
})();
