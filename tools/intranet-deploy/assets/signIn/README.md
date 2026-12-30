# 内置静态登录页（W3 门户 mock）

零依赖纯静态登录页，模拟同域名 `/signIn/index.html` 的 W3 登录门户：登录成功后把 **W3 格式**的用户信息写入宿主页所属源的 `localStorage.userInfo`。业务代码按 `references/w3-login.md` 只读 `localStorage.userInfo`，mock 与真 W3 门户之间切换零改码。

文件：`index.html`（表单页，工号 + 名称）、`login.js`（宿主页脚本，注册 `window.LOGIN`）、`form.js`（表单页逻辑）、`login.css`。无后端、无账号库、无构建步骤。

## 接入（不拷贝！）

**严禁把本目录文件拷进任何服务源码、交付包源码或镜像**——本目录是 skill 资产，只存在 skill 目录里，全项目共用一份。接入 = skill 启动时部署 + 服务侧加路由：

1. skill 启动即部署（常驻静态服务；静态根 = `assets/`，`/signIn/index.html` 路径天然成立；已在跑则复用）：
   ```sh
   python3 -m http.server 8930 --directory <skill目录>/assets   # 后台常驻；端口被占则顺延空闲端口
   ```
2. 服务侧只加代理路由：dev server 把 `/signIn` 代理到 `http://127.0.0.1:<端口>`（vite `server.proxy`、express 路由等，几行 URL 接线）。同源成立后，浏览器访问服务域名即可打开同域名 `/signIn/index.html`。

纯静态、零联网、零依赖，不影响交付模式（单段/两段）判定。

## 形态一：跳转（W3 规范形态）

未登录时宿主页跳转（跳转前可自行校验 `localStorage.userInfo`）：

```js
window.location.href = '/signIn/index.html?redirect=' +
  encodeURIComponent(location.pathname + location.search);
```

- 登录页独立打开时表单直接可用；提交成功后写入 `localStorage.userInfo`，并跳回 `redirect` 指定的同源相对路径，缺省回 `/`。
- `redirect` 仅允许同源相对路径，其余一律回 `/`（防 open redirect）。
- 取消 / 按 Esc：以未登录状态跳回同目标。

## 形态二：iframe

```html
<script src="/signIn/login.js"></script>
<script>
  async function getProfile() {
    return window.LOGIN.check() ?? await window.LOGIN.login();
  }
</script>
```

宿主页与表单页通过 postMessage（`static-login:*` 协议）通信。

| 方法 | 行为 |
| --- | --- |
| `window.LOGIN.login()` | 在当前页面最上层弹 iframe 加载表单。成功后把 userInfo 写入宿主页所属源的 `localStorage.userInfo`，移除 iframe，Promise 返回资料；取消时移除 iframe，Promise 以 `AbortError` 拒绝。再次调用可重新填写。 |
| `window.LOGIN.check()` | 读 `localStorage.userInfo`；`expireTime` 已过期时清除并返回 `null`；无资料返回 `null`。 |
| `window.LOGIN.logout()` | 清除 `localStorage.userInfo`，之后 `check()` 返回 `null`。 |

## userInfo 格式（事实源）

```json
{
  "account": "00123456",
  "nickName": "张三",
  "dept": [],
  "deptCode": [],
  "roleID": "",
  "roles": [],
  "uid": "00123456",
  "userID": "00123456",
  "loginTime": 1798082135786,
  "expireTime": 1798110935786
}
```

- `account`：工号，字符串（保留前导零），≤80 字符；`nickName`：名称，≤120 字符；均不允许控制字符。
- `dept` / `deptCode` / `roleID` / `roles` / `uid` / `userID` 为 mock 占位值；真 W3 门户写入实际值，业务代码不应对 mock 值做特判。
- `loginTime` / `expireTime` 为毫秒时间戳，会话时长 8 小时。
- 浏览器禁止存储时：iframe 形态下资料在当次页面内仍可用（刷新即失效）；跳转形态下无法完成登录（页面会提示存储不可用）。

## 与真 W3 门户的关系

- **外网开发联调**：由 skill 启动时部署的常驻静态服务提供本目录内容，服务把 `/signIn` 代理过去。
- **内网**：登录页**唯一来源是 W3 门户**提供的同域名 `/signIn/index.html`，本目录不进交付包；内网确认没有 W3 门户时视为环境缺失，上报用户确认方案（如内网网关挂载），**严禁把登录页拷进服务自行兜底**。
- 两种环境写入的 `localStorage.userInfo` 字段同构，业务代码只依赖 `localStorage.userInfo`，环境切换零改动。
- 若登录页与宿主页部署在同源路径下，无需额外 CSP；跨源部署时宿主页需在 `script-src`（脚本来源）和 `frame-src`（表单来源）放行。
