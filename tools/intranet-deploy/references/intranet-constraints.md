# 内网环境约束（skill 的规则依据）

出包前对照一遍；`check_dockerfile.py` 能自动查的标了【查】。

## 环境

| 项 | 约束 |
|---|---|
| 架构 | Linux x86_64；镜像必须 `--platform linux/amd64`【查+导出时硬校验，仅两段模式】 |
| Docker | ≥ 20.10（BuildKit 可用；seccomp/clone3 老坑已随升级消除，`--security-opt seccomp=unconfined` 不再默认需要，个别老机器可经 `EXTRA_RUN_OPTS` 加回） |
| 基础镜像 | 内网仓库有 nodejs20、python3.13；**版本上限 node ≤ 20、python ≤ 3.13**【查】 |
| 语言源 | 内网有 npm/pypi 私有源；源地址只走单变量（ARG `NPM_REGISTRY` / `PIP_INDEX_URL`，默认值留空、值由 deploy.env 传入；禁字面量、禁多源白名单、禁 ENV 烤值）【查】 |
| 挂载根 | 宿主机统一 `/data/<服务名>/{data,conf}`，一服务一子目录，不散落 /opt、$PWD；`/data` 需提前建好且运行用户可写 |
| 数据库 | **MySQL 5.7**，由内网独立部署的实例提供，连接走 `DB_*` 配置 |
| 登录 | W3 统一登录门户：登录页同域名固定 `/signIn/index.html`，登录后用户信息在 `localStorage.userInfo`，人员搜索走同域接口；登录页唯一来源是内网 W3 门户（不进交付包，无门户视为环境缺失、上报确认），外网联调由 skill 部署的静态服务提供、严禁拷进服务源码；登录模块属应用代码。规范见 `references/w3-login.md` |
| Windows 运维机 | 无 docker；自带 ssh/scp 不支持命令行传密码。部署走包内 `node run.js`（前提：本机 Node.js ≥ 14；ssh2 依赖已随 deploy/ 标准件预置，零安装零联网）远程到 Linux 服务器执行 |
| 没有的 | 无公网、无 apk/apt 源、不假设有 docker compose、不假设能解析公网域名 |

## Dockerfile 规则

1. 交付模式**单段优先**：依赖只有 npm/pip + 内网基础镜像时必须单段（一份 Dockerfile，零 tar）；两段（`Dockerfile.deps` 外网构建 + tar + 内网 load）只是系统包需求的兜底，且必须配 `DEPS_REASON`【bundle 脚本强制】
2. 联网操作（apk/apt/yum、curl/wget、git clone、ADD url、pip download……）只许出现在 `Dockerfile.deps`（外网构建）【查】
3. `npm ci/install` 的源必须用 `$NPM_REGISTRY` 变量（ARG 声明、默认值留空），或 `--offline`；禁写字面量源【查】
4. `pip install` 必须 `--index-url "${PIP_INDEX_URL}"` 变量（ARG 声明、默认值留空），或 `--no-index`（wheel 烤进镜像）；禁写字面量源【查】
5. FROM 只能引用：内网仓库前缀（`FROM_PREFIX_ALLOW`）/ 白名单（`ALLOW_FROM`，含两段的 DEPS_IMAGE）/ 版本上限内的 node、python【查】
6. **FROM 黑名单**：外部基础服务镜像（mysql、mariadb、nginx、redis、postgres、mongodb、kafka、rabbitmq、elasticsearch 等）一律禁止——基础服务不进镜像、不进交付包，通过 `deploy.env` 配置连接【查，`DENY_FROM` 可追加】
7. 禁 `latest`、禁 digest、禁无 tag【查】
8. 禁 `# syntax=` 指令（构建时会从 Docker Hub 拉 frontend，内网拉不到）；heredoc 同理禁【查】
9. `ADD` 只许加本地文件，远程地址改 `COPY`【查】
10. 禁 `USER` 指令——内网运维规范要求容器以 root 运行（`Dockerfile.deps` 同禁：USER 会随镜像 config 继承进最终镜像）【查 + 出包脚本 grep deps】

## 配置与交付

- 唯一配置入口：`bundle.env`（外网）→ 渲染 `dist/docker/deploy/deploy.env`（内网）。源、挂载目录、端口、容器名、外部服务连接全在配置里，内网可改，脚本零硬编码。
- 交付产物：`dist/docker/deploy/`（= `skill/deploy/` 标准件**整目录原样拷贝** + 服务文件同目录）打成 `dist/docker-<服务名>.zip`；解压即得 `docker/deploy/`，在 deploy/ 里一键 build+run。
- 外部服务连接：`DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD`（数据库是 MySQL 5.7）及 `REDIS_*`、`ES_*` 前缀键，`intranet-start.sh` 启动时自动透传进容器（透传前缀可配 `ENV_PASS_PREFIXES`，默认 `DB_ REDIS_ ES_`；`REMOTE_*` 不透传，远程部署密码不进容器）。
- 访问性：`BIND_ADDR` 默认 `0.0.0.0`（全网卡，部署即可通过 IP 访问）；启动脚本做**容器内 + 宿主机外部双重探活**（`HEALTHCHECK_CMD` + `HEALTHCHECK_URL`）并打印本机 IP 访问地址；域名靠内网 DNS/hosts 指向本机。
- API 路径前缀（硬约束 15）：前端调用后端统一走 `API_PREFIX`（bundle.env 声明，**默认=服务名**，值不带斜杠）。**域名/网关访问必须带前缀**（`http://域名/<前缀>/xxx`），**直连 `IP:PORT` 不带前缀**（`http://IP:PORT/xxx`），两种形态都正确——后端路由按无前缀挂载、重定向一律相对路径；内网 nginx 只需一条剥前缀路由：`location /<前缀>/ { proxy_pass http://<后端IP:PORT>/; }`（尾部斜杠勿省）。前缀进 manifest（apiPrefix）+ README + 出包汇报；`/signIn` 等 W3 门户路由不属此约束。
- 独立部署：一服务一包一容器，不混合；多服务互访走各自的 IP:端口（或配同一 `NET` 用容器名）。
- 敏感信息（密码）：只在 `deploy.env` / 挂载的配置文件里，权限 600，不进镜像、不进交付包。
- 版本纪律：`Dockerfile.deps` 内容变、基础镜像变 → `DEPS_IMAGE` tag +1 重出包；只改业务代码不升 tag（内网重跑 build 即可；单段模式无此约束）。
- 完整性：两段交付包带 `checksums.sha256` + `manifest.json`（模式 mode、tar 原因 depsReason、镜像清单、架构、基础镜像、源码版本、构建时间、标准件版本 deployVersion）；单段交付包无 tar 无 checksums。deploy 标准件整目录冻结：出包逐文件 cmp 校验，包内 `deploy-checksums.sha256` 供内网复核。

## 如实的局限（汇报时要说明）

- 内网源在外网够不着：npm/pip 安装这步无法在外网 100% 预演，外网用公网源跑同一 lockfile 只是近似验证；兜底是 `intranet-load-build.sh` 的失败排查指引。
- 内网 MySQL 实例的真实版本探不到：MySQL 5.7 是约定 + 出包汇报声明（依赖的外部服务要明确报给内网），脚本无法强制。
- 域名解析属内网设施（DNS/hosts）：交付包只保证 IP:端口 可达，域名 → IP 的映射由内网自己配。
- 内网首次部署 checklist：源可达（脚本里有验证命令）→（两段）load 全部 tar /（单段）直接 build → start → 容器内 + 外部探活通过。
