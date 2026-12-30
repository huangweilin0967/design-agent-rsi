# W3 登录模块规范（服务开发要求，出包前必须落实）

登录属于**应用代码**，本规范约束的是服务源码里的实现方式。登录页（`assets/signIn/`）是 **skill 资产，严禁拷进服务源码、交付包源码或镜像**：外网由 skill 启动时部署的常驻静态服务提供（见下文「内置静态登录页」），服务侧只加 `/signIn` 代理；**内网登录页唯一来源是 W3 门户提供的同域名 `/signIn/index.html`，登录页不进交付包**，无门户视为环境缺失、上报用户确认，不自行兜底。

## 第一步：向用户确认（必问，不许自行假设）

1. 是否需要接入 **W3 登录**，还是**自行开发登录模块**？
2. 当前服务是**独立前端服务**，还是**嵌入 iframe**？
3. 是否需要**人员搜索/添加**功能（走 W3 人员搜索接口）？

## 需要 W3 登录时

- 登录跳转：直接跳同域名的 `/signIn/index.html`。
- 外网联调无需自行 mock：skill 启动时已把内置登录页部署为常驻静态服务，服务把 `/signIn` 代理过去即可，见下文「内置静态登录页」。
- 登录成功后，用户信息都写入 `localStorage.userInfo`——只要登录成功，都可以拿到用户信息。
- **一切用户信息一律从 `localStorage.userInfo` 获取**（唯一来源，不另造登录态）。
- userInfo 格式：`{ account, nickName, dept[], deptCode[], roleID, roles[], uid, userID, loginTime, expireTime }`。
- 时间格式为毫秒时间戳（如 `1798082135786`）。

## 嵌入 iframe 时（第 1 步确认的结果）

- 可能获取不到 localStorage 的数据。
- 需要通过 **postMessage** 与父页面进行通信获取用户信息。

## 人员搜索（登录完成后，如需要人员添加功能；第 1 步确认了才做）

- 接口：`GET {同域名}/main/rest.root/workspace/user/getW3UserByAccounts?keyword=<用户输入>`
- `keyword` 是固定参数名；参数值为用户输入的**名字或 account**，模糊搜索，返回所有相关用户。
- 同域名调用，无需跨域/额外配置。
- 返回结构（示例）：

  ```json
  {
    "content": { "<搜索词>": [ { "id": 1111, "account": "", "nickName": "", "dept": [], "userID": "uuid~ssss" } ] },
    "success": true,
    "errorCode": 200,
    "errorMessage": null
  }
  ```

- 读取要点：用户数组在 `content["<搜索词>"]` 下（key 为搜索词回显，取值用请求时的输入）；以 `success` / `errorCode` 判断成功。
- 搜索结果展示格式：`nickName \t account \t dept[3][dept[1]]` —— 三列以制表符（\t）分隔：nickName、account，最后一列是部门，取 `dept[3]` 的值，方括号内为 `dept[1]` 的值。

## 内置静态登录页（`assets/signIn/`，skill 资产，严禁拷进服务）

零依赖纯静态页，模拟同域名 `/signIn/index.html` 的 W3 登录门户：登录成功后把 **W3 格式**的用户信息写入 `localStorage.userInfo`，mock 与真 W3 门户之间切换业务代码零改动。

- **文件**：`index.html`（表单页：工号 + 名称）、`login.js`（宿主页脚本，注册 `window.LOGIN`）、`form.js`、`login.css`。**严禁拷贝进服务源码、交付包源码或镜像**——它是 skill 的资产，只存在 skill 目录里，全项目共用一份。纯静态、零联网、零依赖，不改变交付模式（单段/两段）判定。
- **部署（skill 启动即做，无条件，常驻）**：以 `assets/` 为静态根起服务，`/signIn/index.html` 路径天然成立；已在跑则复用，不重复起：
  ```sh
  python3 -m http.server 8930 --directory <skill目录>/assets   # 后台常驻；端口被占则顺延空闲端口
  ```
- **服务侧接线（只加路由，不加文件）**：dev server 把 `/signIn` 代理到该静态服务（vite `server.proxy`、express 路由等）；内网由 W3 门户/网关提供同域名 `/signIn`。同源成立后 `localStorage.userInfo` 服务可读。
- **跳转形态**（W3 规范形态）：未登录时跳 `/signIn/index.html?redirect=<encodeURIComponent(当前相对路径)>`；提交成功页面自行写 `localStorage.userInfo` 并跳回 `redirect`（仅允许同源相对路径，防 open redirect，缺省回 `/`）。
- **iframe 形态**：宿主页 `<script src="/signIn/login.js"></script>`，`window.LOGIN.login()` 弹 iframe 表单（postMessage 通信），`check()` 读 `localStorage.userInfo`（过期清除并返回 `null`），`logout()` 清除。
- **mock 写入的 userInfo**：`{ account: 工号, nickName: 名称, dept: [], deptCode: [], roleID: '', roles: [], uid: 工号, userID: 工号, loginTime: 毫秒时间戳, expireTime: loginTime + 8h }`；dept / roles 等为占位值，业务代码不做特判。
- 完整说明与格式事实源：`assets/signIn/README.md`。
