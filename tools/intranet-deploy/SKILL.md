---
name: intranet-deploy
description: 外网服务出「内网离线交付包」：单段优先（零 tar，内网直接 docker build）/ 两段兜底（外网依赖镜像 + docker load）、静态合规检查、产物 `dist/docker/deploy/` 打成 `docker-<服务名>.zip`（deploy/ 标准件从 skill/deploy/ 原样拷贝 + cmp 冻结校验），内网一键 build + start + 双重探活（IP 可访问）；内网 Windows 无 docker 机器可 `node run.js` 走 ssh2 远程构建启动（依赖预置、零联网）；含 W3 登录模块开发规范与内置静态登录页 `assets/signIn/`（skill 启动即部署、严禁拷进服务源码；localStorage.userInfo / 跳转或 iframe postMessage / 人员搜索）；前端访问后端统一走路径前缀 API_PREFIX（默认服务名，域名访问须带前缀，内网 nginx 单 location 即可）。当用户说「出内网部署包、离线交付、内网一键构建启动、airgap 部署、要把服务部署到内网、Windows 远程部署、W3 登录、登录模块、API 路径前缀」时使用。
---

# 内网离线交付（intranet-deploy）

把一个在**外网**开发的服务交付到**内网**（无公网）环境，内网要能**一键构建 + 启动**，并且**部署成功即可通过 IP/域名访问**。交付模式**单段优先、tar 兜底**：

- **单段模式（首选）**：依赖只有 npm/pip 包（走内网源）+ 内网仓库已有的基础镜像（node ≤ 20 / python ≤ 3.13）。一份 `Dockerfile`，交付包**零 tar**，内网 `docker build` 直接出镜像——没有 docker load 这一步。
- **两段模式（兜底）**：确实需要外网装系统包（chromium/ffmpeg……）时，才出依赖镜像 tar：`Dockerfile.deps` 外网构建、`docker save` 导出、内网 `docker load`。**必须配 `DEPS_REASON` 说明为什么需要 tar**，写进 manifest。
- 外部基础服务（数据库、nginx、redis……）**一律不进交付包、不做 FROM**：由内网独立部署，服务通过 `deploy.env` 配置项连接（`DB_*` 等前缀键自动透传进容器）。**数据库是 MySQL 5.7**。

## 硬约束（违反任何一条，交付包作废）

| # | 约束 | 检查手段 |
|---|---|---|
| 1 | 最终 Dockerfile 无任何联网命令；npm/pip 源**只走单变量**：ARG `NPM_REGISTRY` / `PIP_INDEX_URL` 声明（默认值留空）、RUN 里用 `$NPM_REGISTRY` / `$PIP_INDEX_URL`，值由 deploy.env 传入；**禁写字面量源、禁多源白名单、禁 ENV 烤源地址**，或 `--no-index` / `--offline` | `scripts/check_dockerfile.py` |
| 2 | 基础镜像版本上限：**node ≤ 20、python ≤ 3.13**；禁 `latest`、禁 digest、禁无 tag | 同上（版本可配） |
| 3 | 架构 **linux/amd64**（内网是 x86） | 导出脚本硬校验 `Architecture` |
| 4 | FROM 只能引用：交付包里 load 进去的镜像、内网仓库前缀、内网已有的 node/python 基础镜像 | 同上（白名单可配） |
| 5 | 禁 `# syntax=` 指令、禁 heredoc（`<<EOF`）——构建时会从 Docker Hub 拉 frontend，内网拉不到 | 同上 |
| 6 | 源地址（npm/pypi）、挂载目录、端口、容器名全部走**配置文件**（`bundle.env` → 渲染出内网 `deploy.env`），不写死在脚本里 | 模板 + 人工核对 |
| 7 | 密码等敏感信息不进镜像、不进交付包，内网侧在 `deploy.env` 填 | `deploy.env` 权限 600 |
| 8 | tar 是兜底：依赖只有 npm/pip + 内网基础镜像时**必须单段**（零 tar）；两段必须配 `DEPS_REASON`（如：需要 chromium 系统包），进 manifest | `bundle-build-external.sh` 强制 |
| 9 | 基础服务镜像（mysql/nginx/redis/postgres……）不进交付包、不做 FROM，一律配置连接；**数据库是 MySQL 5.7**（实例版本探不到，靠约束 + 出包汇报声明） | `check_dockerfile.py` FROM 黑名单 |
| 10 | 宿主机挂载根统一 `/data/<服务名>/{data,conf}`；一服务一包一容器，**独立部署不混合** | 脚本默认值 + 人工核对 |
| 11 | 部署成功 = 容器内探活 + **宿主机外部探活**（IP:端口 可达）双通过；域名靠内网 DNS/hosts 指向本机 | `intranet-start.sh` |
| 12 | 登录模块：登录方式（W3 / 自研）、独立前端还是 iframe、要不要人员搜索，**必须先向用户确认，不许自行假设**；W3 时一切用户信息从 `localStorage.userInfo` 获取，iframe 用 postMessage，人员搜索走同域接口；登录页是 **skill 资产**（`assets/signIn/`，skill 启动即部署常驻静态服务）：服务侧只加 `/signIn` 代理接线，**严禁把登录页文件拷进服务源码、交付包源码或镜像**；内网登录页唯一来源是 W3 门户，无门户视为环境缺失、上报确认，不自行兜底 | `references/w3-login.md` + 人工核对（dist/ 源码无 signIn 文件） |
| 13 | **deploy 标准件冻结**：`deploy/` 整目录（`intranet-load-build.sh` / `intranet-start.sh` / `run.js` / `node_modules/`）是标准交付件，agent **一字不改、不增不删**——不加服务特化逻辑、**不新增校验/限制**；服务差异一律走 `deploy.env`（结构化键：`BUILD_ARGS_EXTRA` / `EXTRA_PORTS` / `EXTRA_VOLUMES` / `ENV_PASS_PREFIXES` / `EXTRA_RUN_OPTS`）；新踩的坑防线只落外网侧（检查器 + `references/pitfalls.md`）。出包构建 `dist/docker` 时必须把 `skill/deploy/` **整目录原样拷贝**进 `dist/docker/deploy/`，逐文件 cmp 字节级校验（不一致出包失败），`deployVersion` 进 manifest | 出包 cmp 硬校验 + `deploy-checksums.sha256` 内网复核；人工核对 |
| 14 | Dockerfile 禁 `USER` 指令（**内网运维规范要求容器以 root 运行**）；`Dockerfile.deps` 同禁——USER 会随镜像 config 继承进最终镜像 | `check_dockerfile.py`（最终 Dockerfile）+ 出包脚本 grep（deps） |
| 15 | **前端访问后端统一走路径前缀**：`API_PREFIX`（bundle.env 声明，**默认=服务名**，值不带斜杠，一般留空用默认）；前端所有后端接口调用一律同源相对路径 `/<前缀>/xxx`——**域名/网关访问必须带前缀**（如 `http://域名/<前缀>/health`），**禁写死后端绝对地址**（`http://IP:PORT/xxx`）、禁跨域、禁前缀外散路径；后端路由按**无前缀**挂载（直连 `IP:PORT/xxx` 与经网关 `域名/<前缀>/xxx` 两种形态都正确），**重定向一律相对路径**（防 nginx 剥前缀后跳丢）；内网 nginx 只需一条剥前缀路由：`location /<前缀>/ { proxy_pass http://<后端IP:PORT>/; }`（尾部斜杠勿省）；`/signIn` 等 W3 门户路由不属此约束；前缀进 manifest（apiPrefix）+ 出包汇报 | 出包脚本校验值格式（路径段，无斜杠/空格）+ manifest/README 声明；模板 + 人工核对（前端代码无写死后端地址） |

## 流程

### 登录页部署（skill 启动即做，无条件，常驻）

1. 探活 `http://127.0.0.1:8930/signIn/index.html`；未运行则后台起常驻静态服务（静态根 = skill 的 `assets/`，`/signIn/index.html` 路径天然成立；端口被占则顺延空闲端口，以实际报告为准）：
   ```sh
   python3 -m http.server 8930 --directory <skill目录>/assets
   ```
2. 向用户报告登录页地址。一份登录页全项目共用，永远是 skill 里的最新版；本次任务不需要登录 / 用自研登录时，服务闲置即可，无害。
3. **严禁把 `assets/signIn/` 的文件拷进任何服务目录**——服务侧只加 `/signIn` 代理/路由指向该静态服务（见下「登录模块」第 2 步）。

### 登录模块（开发/出包前确认）

1. **先向用户确认三件事，不许自行假设**：① 是否需要 W3 登录（还是自行开发登录模块）；② 服务是独立前端还是嵌入 iframe；③ 是否需要人员搜索/添加功能。
2. W3 场景按 `references/w3-login.md` 规范实现：跳同域名 `/signIn/index.html`、一切用户信息从 `localStorage.userInfo` 获取、iframe 用 postMessage 通信、人员搜索走同域接口。**服务侧只加接线，不加文件**：外网 dev server 把 `/signIn` 代理到 skill 部署的登录页静态服务（写入的 userInfo 与真 W3 同格式，mock ↔ 真门户切换业务代码零改动）；内网由 W3 门户提供同域名 `/signIn/index.html`（登录页不进交付包），无门户视为环境缺失、上报用户确认。
3. 汇报时声明：登录方式（W3 门户 / 内置登录页 mock / 自研）、是否 iframe、是否含人员搜索、登录页部署地址（外网）。

### 外网阶段（agent 干活）

1. 读 `references/node-service-template.md`（node 服务）或 `references/python-service-template.md`（python 服务），先定交付模式：**依赖只有 npm/pip + 内网基础镜像 → 单段（一份 Dockerfile，首选）**；需要系统包 → 两段（拆 `Dockerfile.deps`）。参考 `references/intranet-constraints.md` 核对约束。
2. 配 `bundle.env`（模板见各服务的 template 文档）：镜像名/tag、基础镜像、**内网源（NPM_REGISTRY / PIP_INDEX_URL）**、**挂载目录（默认 /data/<服务名>）**、端口、**外部服务连接（DB_*，数据库是 MySQL 5.7）**、**前端→后端路径前缀（`API_PREFIX`，默认=服务名，一般不写）**、结构化差异键（`BUILD_ARGS_EXTRA` / `EXTRA_PORTS` / `EXTRA_VOLUMES` / `ENV_PASS_PREFIXES`）、远程部署参数（`REMOTE_*`，可留空内网填）等。改任何一项都只改这个文件。
3. 跑检查，**全绿才继续**（单段 `--allow-from "$FINAL_IMAGE"`，两段再加 `$DEPS_IMAGE`）：
   ```sh
   python3 scripts/check_dockerfile.py -f <服务目录>/Dockerfile -c bundle.env --allow-from "<FINAL_IMAGE>"
   ```
4. 出包：
   ```sh
   sh scripts/bundle-build-external.sh -c bundle.env
   ```
   它会：静态检查（零联网 + FROM 黑名单 + 版本上限 + 结构化差异键格式）→（两段）构建依赖镜像（`--platform linux/amd64`）+ 架构硬校验 + 可选冒烟（`SMOKE_CMD`）→（两段）`docker save` + sha256 → 组装 `dist/docker/deploy/` 交付目录（`skill/deploy/` 标准件**整目录原样拷贝** + 逐文件 cmp 冻结校验；服务文件 Dockerfile、src/、渲染好的 deploy.env、images/、manifest.json、README.txt 与标准件同目录）→ 打 zip `dist/docker-<服务名>.zip`（打印路径/大小/sha256）。
5. 如实汇报：检查结果、构建日志关键行、交付模式（单段/两段及原因）、镜像清单和大小、冒烟结果、**依赖的外部服务（如 MySQL 5.7，需内网提供）**、**API 路径前缀（实际生效值 + 内网 nginx 一条 location 配置样例，硬约束 15）**。**没跑过的验证不要说跑过。**

### 内网阶段（运维一键，交付件 = 一个 zip）

交付包是 `docker-<服务名>.zip`，解压出 `docker/deploy/`（deploy/ = 包根：标准件脚本与本服务文件同目录）。三种入口，按机器选一个：

```sh
# A. Linux 服务器（本机有 docker，标准路径）——统一 sh ./ 调用（zip/SFTP 传输会丢执行位）
cd docker/deploy
sh ./intranet-load-build.sh   # 校验 sha256 → docker load（单段模式自动跳过）→ docker build 最终镜像
sh ./intranet-start.sh        # 建网络/目录（/data/<服务名>）→ docker run（DB_* 透传）→ 容器内 + 外部探活 → 打印 IP 访问地址

# B. 内网 Windows 机器（无 docker，远程部署到 Linux 服务器；前提：本机装 Node.js ≥ 14，其余零依赖）
#    ① 编辑 deploy\deploy.env 填 REMOTE_HOST / REMOTE_USER / REMOTE_PASSWORD（REMOTE_DIR 默认 /data/<服务名>/docker-src）
#    ② 执行：
node deploy\run.js             # 判断系统(win32→远程) → ssh2 密码认证 → SFTP 逐文件上传（排除 node_modules）→ 远端执行两个内网脚本，日志实时回显
#    REMOTE_* 不会被透传进容器；ssh2 已随包预置在 node_modules，内网零安装、零联网；服务器端只需 docker + sshd

# C. Mac/Linux 本机（联调冒烟）：同 A，或 node run.js --local
```

`docker/deploy/` 里的标准件与 skill 原版一字不差（硬约束 13，包内 `deploy-checksums.sha256` 可复核）；agent 不做任何修改；内网想改的（源/挂载/端口/探活/结构化键/REMOTE_*）只改 `deploy.env`。

## 配置文件约定（关键设计）

- `bundle.env`：外网出包配置，**同时携带内网侧参数**（源、挂载目录、端口、外部服务连接、结构化差异键、远程部署参数），出包时渲染成 `dist/docker/deploy/deploy.env`。`API_PREFIX`（前端→后端统一路径前缀，**默认=服务名**）是出包声明键：进 manifest（`apiPrefix`）和 README，**不渲染 deploy.env**——前缀烤在前端构建产物里，内网改前缀 = 改源码重新构建，没有运行时改的口子；nginx 按声明的前缀配一条剥前缀路由即可（硬约束 15）。
- `deploy.env`：内网唯一配置入口。内网想改源地址、挂载目录、端口、数据库连接，只改它，不动脚本。`ENV_PASS_PREFIXES`（默认 `DB_ REDIS_ ES_`）前缀的键会被 `intranet-start.sh` 自动透传进容器（基础服务不进镜像，只走配置）；`REMOTE_*` 给 Windows 远程部署用（`node run.js` 读），不透传进容器。
- 结构化差异键（值 = 空格分隔的项，单项不带空格/引号，出包时校验格式）：`BUILD_ARGS_EXTRA`（额外 `--build-arg=KEY=VALUE`）、`EXTRA_PORTS`（`宿主:容器` 额外端口映射）、`EXTRA_VOLUMES`（`宿主:容器[:ro]` 额外挂载）、`ENV_PASS_PREFIXES`（配置透传前缀）。`EXTRA_RUN_OPTS` 兜底其余 docker run 选项。**禁止在配置里放完整命令字符串**（`RUN_CMD=...` 之类）——那等于把部署逻辑搬进配置，无法静态校验。
- 关键默认值：`BIND_ADDR=0.0.0.0`（全网卡，部署即可通过 IP 访问）、`BASE_DIR=/data/<服务名>`、`DB_PORT=3306`、数据库是 MySQL 5.7、`REMOTE_USER=root`、`REMOTE_DIR=/data/<服务名>/docker-src`。
- 两者都是 `KEY=VALUE`（sh source 格式），键名见模板文档；`check_dockerfile.py -c` 读同一格式（取 `NPM_REGISTRY`、`PIP_INDEX_URL`（单值）、FROM 黑/白名单等键）。

## 原则

1. **检查先行**：`check_dockerfile.py` 不全绿不出包；新踩的坑补进检查器和 `references/pitfalls.md`。
2. **零联网是目标，内网源是例外**：能用「烤进依赖镜像」解决的（系统包、二进制工具），不要依赖内网源；npm/pip 走内网源，但源地址只走 `NPM_REGISTRY` / `PIP_INDEX_URL` 单变量（由 deploy.env 传入），**不做多源白名单、不写字面量**。
3. **如实告知局限**：内网源在外网够不着，npm/pip 这步无法在外网 100% 预演，`intranet-load-build.sh` 的失败排查指引是兜底；内网 MySQL 实例的真实版本探不到，MySQL 5.7 靠约束 + 汇报声明；域名解析属内网设施（DNS/hosts），交付包只保证 IP:端口 可达。
4. **版本纪律**：依赖镜像内容变了（系统包、基础镜像版本、lockfile 变更类型）→ tag +1，`bundle.env` 同步改；改业务代码不升 tag。
5. **内网不做的事**：不用 docker compose（不假设内网装了）、不给 `latest`、不假设内网能解析任何公网域名。
6. **独立部署、基础服务外置**：一服务一包一容器，不混合；数据库/nginx/redis 等一律外部连接（数据库是 MySQL 5.7）；宿主机挂载根统一 `/data/<服务名>`，不散落 `/opt`、`$PWD`。
7. **deploy 标准件零改动**：`deploy/` 整目录（两个内网脚本 + `run.js` + node_modules）是标准交付件，一字不改（硬约束 13）；所有服务差异收敛到 `deploy.env`（结构化键优先，`EXTRA_RUN_OPTS` 兜底）。新踩的坑只补外网侧（检查器 + pitfalls 文档 + bundle 脚本的出包校验），绝不往标准件加校验/限制——内网侧只保留「一键」体验。标准件需要演进时由 skill 维护者**集中升级一次**，`package.json` 版本号 +1 重新冻结（`deployVersion` 进 manifest 追溯）。
