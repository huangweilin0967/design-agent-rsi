const form = document.querySelector('form');
const status = form.querySelector('[role=status]');
const standalone = window.parent === window;
let request;

// 构造 W3 格式 userInfo（与 login.js 保持一致；格式事实源见同目录 README.md）
function buildUserInfo(account, nickName) {
  const loginTime = Date.now();
  return {
    account, nickName,
    dept: [], deptCode: [],
    roleID: '', roles: [],
    uid: account, userID: account,
    loginTime,
    expireTime: loginTime + 8 * 60 * 60 * 1000,
  };
}

// 登录后跳回目标：仅允许 redirect 参数里的同源相对路径，缺省回根路径（防 open redirect）
function redirectTarget() {
  try {
    const url = new URL(new URLSearchParams(window.location.search).get('redirect') ?? '/',
      window.location.origin);
    if (url.origin !== window.location.origin) return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}

function reply(type, fields = {}) {
  if (!request) return;
  const { origin, requestId } = request;
  request = undefined;
  form.inert = true;
  window.parent.postMessage({ type, requestId, ...fields }, origin);
}

function cancel() {
  if (standalone) {
    window.location.replace(redirectTarget());
    return;
  }
  reply('static-login:cancel');
}

window.addEventListener('message', event => {
  if (event.source !== window.parent || standalone || !/^https?:\/\//.test(event.origin) ||
      event.data?.type !== 'static-login:request' || typeof event.data.requestId !== 'string') return;
  request = { origin: event.origin, requestId: event.data.requestId };
  form.inert = false;
});

form.addEventListener('submit', event => {
  event.preventDefault();
  const fields = new FormData(form);
  const employeeId = fields.get('employeeId').trim();
  const name = fields.get('name').trim();
  if (!employeeId || !name || /[\u0000-\u001f\u007f]/.test(employeeId + name)) {
    status.textContent = '请输入有效的工号和名称。';
    status.hidden = false;
    return;
  }
  if (standalone) {
    // 独立访问（跳转形态）：直接写本源 localStorage.userInfo 并跳回来源页
    try {
      localStorage.setItem('userInfo', JSON.stringify(buildUserInfo(employeeId, name)));
    } catch {
      status.textContent = '浏览器存储不可用，无法保存登录信息。';
      status.hidden = false;
      return;
    }
    window.location.replace(redirectTarget());
    return;
  }
  reply('static-login:success', { profile: { employeeId, name } });
});

if (standalone) form.inert = false;
document.querySelector('#cancel').addEventListener('click', cancel);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') cancel();
});
