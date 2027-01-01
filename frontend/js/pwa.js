(() => {
  // Installation is a browser capability, not a native store download.
  const button = document.getElementById('pwaInstallBtn');
  const help = document.getElementById('pwaInstallHelp');
  const message = document.getElementById('pwaInstallMessage');
  const close = document.getElementById('pwaInstallCloseBtn');
  const displayMode = window.matchMedia('(display-mode: standalone)');
  let deferredPrompt = null;
  let installedThisSession = false;
  let pending = false;

  const isInstalled = () => installedThisSession || displayMode.matches || navigator.standalone === true;
  function closeHelp(restoreFocus = false) {
    if (help) help.hidden = true;
    if (button) {
      button.setAttribute('aria-expanded', 'false');
      if (restoreFocus && !button.hidden) button.focus();
    }
  }
  function render() {
    if (!button) return;
    button.hidden = isInstalled();
    button.disabled = pending;
    if (button.hidden) closeHelp();
  }

  function instruction() {
    if (!window.isSecureContext) return '앱 설치는 HTTPS로 접속할 때 사용할 수 있어요. 공식 사이트에서 다시 열어 주세요.';
    const ua = navigator.userAgent || '';
    const ios = /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const android = /Android/i.test(ua);
    const inApp = /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\//i.test(ua);
    if (inApp) return ios
      ? '앱 내 브라우저에서는 설치가 제한될 수 있어요. 메뉴에서 Safari로 열기 또는 URL을 복사해 Safari에서 접속한 뒤, 공유 버튼 → 홈 화면에 추가를 선택하세요.'
      : '앱 내 브라우저에서는 설치가 제한될 수 있어요. 메뉴에서 다른 브라우저로 열기 또는 링크 복사를 선택한 뒤 Chrome에서 접속해 메뉴(⋮) → 앱 설치 또는 홈 화면에 추가를 선택하세요.';
    if (ios) return 'Safari에서 사이트를 열고 공유 버튼 → 홈 화면에 추가를 선택하세요. 이미 추가했다면 홈 화면의 포트폴리오노트를 실행하세요.';
    if (android) return 'Chrome 또는 지원 브라우저의 메뉴(⋮)에서 앱 설치 또는 홈 화면에 추가를 선택하세요. 메뉴가 없다면 Chrome에서 다시 열어 보세요.';
    if (/Chrome|Chromium|Edg\//i.test(ua)) return '주소창 오른쪽의 설치 아이콘 또는 브라우저 메뉴에서 앱 설치를 선택하세요. 이미 설치했다면 앱 목록에서 포트폴리오노트를 실행하세요.';
    return '이 브라우저에서는 설치 메뉴가 없을 수 있어요. Chrome 또는 Edge로 다시 열고 주소창의 설치 아이콘이나 브라우저 메뉴의 앱 설치를 확인하세요.';
  }
  function showHelp(text) {
    if (!help || !message || !button || isInstalled()) return;
    message.textContent = text;
    help.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  }
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    render();
  });
  window.addEventListener('appinstalled', () => {
    installedThisSession = true;
    deferredPrompt = null;
    render();
  });
  if (displayMode.addEventListener) displayMode.addEventListener('change', render);
  else if (displayMode.addListener) displayMode.addListener(render);

  if (button) button.addEventListener('click', async () => {
    if (pending || isInstalled()) return;
    if (!deferredPrompt) {
      if (help && !help.hidden) closeHelp();
      else showHelp(instruction());
      return;
    }
    closeHelp();
    const prompt = deferredPrompt;
    deferredPrompt = null;
    pending = true;
    render();
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (!isInstalled() && choice.outcome === 'dismissed') {
        showHelp('설치를 취소했어요. 다시 설치하려면 브라우저의 설치 메뉴를 이용하세요. ' + instruction());
      }
    } catch {
      showHelp('설치 창을 열지 못했어요. ' + instruction());
    } finally {
      pending = false;
      render();
    }
  });
  if (close) close.addEventListener('click', () => closeHelp(true));
  render();

  if ('serviceWorker' in navigator) {
    const register = () => navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.error('서비스워커 등록 실패:', err);
    });
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }
})();
