(() => {
  'use strict';
  const api = '/api/auth/oauth',
    names = { google: 'Google', kakao: '카카오' },
    trusted = { google: 'https://accounts.google.com', kakao: 'https://kauth.kakao.com' };
  const msgs = {
    unlinked:
      '아직 연결되지 않은 계정입니다. 기존 이메일로 로그인한 뒤 로그인 연결 메뉴에서 연결해주세요.',
    failed: '소셜 로그인 또는 연결에 실패했어요. 다시 시도해주세요.',
    disabled: '아직 설정되지 않은 로그인 방식입니다.',
    linked: '연결되었어요. 다음 로그인부터 사용할 수 있습니다.',
    conflict: '이미 다른 계정에 연결되었거나 다른 소셜 계정이 연결되어 있습니다.',
  };
  const msg = new URLSearchParams(location.search).get('oauth');
  if (msg && Object.hasOwn(msgs, msg)) {
    history.replaceState(null, '', location.pathname);
  }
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
  async function setup() {
    const login = document.getElementById('oauthLogin');
    const settingsLink = document.getElementById('oauthSettingsLink');
    const form = document.getElementById('oauthLinkForm');
    if (!login && !settingsLink && !form) return;
    let s;
    try {
      s = await status();
    } catch {
      if (form)
        setMessage(
          document.getElementById('oauthSettingsMessage'),
          '설정을 불러오지 못했습니다. 다시 시도해주세요.'
        );
      return;
    }
    const enabled = filtered(s.providers),
      linked = filtered(s.linked);
    if (login && enabled.length) {
      login.classList.remove('hidden');
      const slot = document.getElementById('oauthLoginButtons');
      if (msg && msgs[msg]) setMessage(document.getElementById('oauthLoginMessage'), msgs[msg]);
      for (const p of enabled)
        slot.append(
          makeButton(
            names[p] + '로 로그인',
            () => {
              location.assign(api + '/' + p + '/start');
            },
            p
          )
        );
    }
    if (settingsLink && s.signedIn && (enabled.length || linked.length))
      settingsLink.classList.remove('hidden');
    if (!form) return;
    if (!s.signedIn) {
      location.replace('login.html');
      return;
    }
    form.addEventListener('submit', (e) => e.preventDefault());
    const box = document.getElementById('oauthSettingsButtons'),
      message = document.getElementById('oauthSettingsMessage'),
      pw = document.getElementById('oauthPassword'),
      agree = document.getElementById('oauthAgree');
    if (msg && msgs[msg]) setMessage(message, msgs[msg]);
    if (!enabled.length && !linked.length) {
      setMessage(message, '아직 소셜 로그인 설정이 완료되지 않았어요.');
      return;
    }
    for (const p of Array.from(new Set([...enabled, ...linked]))) {
      const connected = linked.includes(p);
      box.append(
        makeButton(
          names[p] + (connected ? ' 연결 해제(이 앱)' : ' 연결하기'),
          async () => {
            if (!pw.value) {
              setMessage(message, '현재 비밀번호를 입력해주세요.');
              pw.focus();
              return;
            }
            if (!connected && !agree.checked) {
              setMessage(message, '소셜 로그인 개인정보 안내에 동의해주세요.');
              return;
            }
            if (
              connected &&
              !confirm(
                '이 앱의 ' +
                  names[p] +
                  ' 로그인 연결을 해제할까요? 이메일/비밀번호로는 계속 로그인할 수 있어요.'
              )
            )
              return;
            const buttons = Array.from(box.querySelectorAll('button'));
            buttons.forEach((b) => (b.disabled = true));
            try {
              const res = await fetch(api + '/' + p + (connected ? '/unlink' : '/link'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: pw.value, agree: agree.checked }),
              });
              pw.value = '';
              const data = await res.json().catch(() => ({}));
              if (!res.ok) {
                setMessage(message, data.error || '비밀번호와 연결 상태를 확인해주세요.');
                return;
              }
              if (connected) {
                location.replace('oauth-settings.html');
                return;
              }
              const u = new URL(data.url);
              if (u.origin !== trusted[p]) throw Error('url');
              location.assign(u.toString());
            } catch {
              setMessage(message, '연결 처리에 실패했습니다. 다시 시도해주세요.');
            } finally {
              buttons.forEach((b) => (b.disabled = false));
            }
          },
          p
        )
      );
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup);
  else setup();
})();
