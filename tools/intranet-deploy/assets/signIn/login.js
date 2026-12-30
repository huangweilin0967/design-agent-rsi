(() => {
  'use strict';

  const loginPage = new URL('./index.html', document.currentScript.src);
  const storageKey = 'userInfo';
  const sessionMs = 8 * 60 * 60 * 1000;
  let pending;
  let temporaryProfile;

  // 构造 W3 格式 userInfo（格式事实源见同目录 README.md）
  function buildUserInfo(account, nickName) {
    const loginTime = Date.now();
    return {
      account, nickName,
      dept: [], deptCode: [],
      roleID: '', roles: [],
      uid: account, userID: account,
      loginTime,
      expireTime: loginTime + sessionMs,
    };
  }

  function validInput(value) {
    const account = typeof value?.account === 'string' ? value.account.trim() : '';
    const nickName = typeof value?.nickName === 'string' ? value.nickName.trim() : '';
    if (!account || account.length > 80 || !nickName || nickName.length > 120 ||
        /[\u0000-\u001f\u007f]/.test(account + nickName)) return null;
    return { account, nickName };
  }

  function check() {
    if (temporaryProfile) return { ...temporaryProfile };
    let value;
    try { value = JSON.parse(localStorage.getItem(storageKey)); }
    catch { return null; }
    if (!validInput(value)) return null;
    if (typeof value.expireTime !== 'number' || value.expireTime <= Date.now()) {
      try { localStorage.removeItem(storageKey); } catch {}
      return null;
    }
    return { ...value };
  }

  function showLogin() {
    const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', '登录');
    dialog.setAttribute('data-canvas-exempt', '');
    Object.assign(dialog.style, {
      position: 'fixed', inset: '0', width: '100%', height: '100%', maxWidth: 'none',
      maxHeight: 'none', margin: '0', padding: '0', border: '0',
    });

    const frame = document.createElement('iframe');
    frame.title = '登录';
    frame.src = loginPage.href;
    frame.referrerPolicy = 'no-referrer';
    if (loginPage.origin !== window.location.origin) {
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    }
    Object.assign(frame.style, { display: 'block', width: '100%', height: '100%', border: '0' });
    dialog.append(frame);

    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const { signal } = controller;
      const timeout = setTimeout(() => finish(new Error('登录等待超时。')), 300000);
      function finish(error, value) {
        controller.abort();
        clearTimeout(timeout);
        dialog.close();
        dialog.remove();
        if (error) reject(error);
        else resolve(value);
      }
      const cancel = () => finish(new DOMException('登录已取消。', 'AbortError'));
      dialog.addEventListener('cancel', event => {
        event.preventDefault();
        cancel();
      }, { signal });
      frame.addEventListener('load', () => {
        frame.contentWindow.postMessage({ type: 'static-login:request', requestId }, loginPage.origin);
      }, { signal });
      window.addEventListener('message', event => {
        if (event.origin !== loginPage.origin || event.source !== frame.contentWindow ||
            event.data?.requestId !== requestId) return;
        if (event.data.type === 'static-login:cancel') return cancel();
        if (event.data.type !== 'static-login:success') return;
        const input = validInput({
          account: event.data.profile?.employeeId,
          nickName: event.data.profile?.name,
        });
        if (!input) return finish(new Error('登录资料无效。'));
        const info = buildUserInfo(input.account, input.nickName);
        try {
          localStorage.setItem(storageKey, JSON.stringify(info));
          temporaryProfile = undefined;
        } catch {
          temporaryProfile = info;
        }
        finish(null, { ...info });
      }, { signal });
      try {
        document.body.append(dialog);
        dialog.showModal();
      } catch (error) {
        finish(error);
      }
    });
  }

  function login() {
    pending ??= showLogin().finally(() => { pending = undefined; });
    return pending;
  }

  function logout() {
    temporaryProfile = undefined;
    try { localStorage.removeItem(storageKey); } catch {}
  }

  window.LOGIN = Object.freeze({ login, check, logout });
})();
