# node 服务模板（出内网交付包用）

照抄改名字即可。**单段优先**：依赖只有 npm/pip（内网源能拉）+ 内网基础镜像时，**一份 Dockerfile 就够**（`DEPS_IMAGE` 留空，交付包零 tar，内网直接 docker build）；确实需要系统包才用两段（`Dockerfile.deps` 外网构建 + `DEPS_REASON` 必填）。所有联网操作只允许出现在 `Dockerfile.deps`。

## bundle.env（外网出包配置 + 内网参数，一个文件搞定）

```sh
# ---- 服务 ----
SERVICE_NAME=my-server                    # 服务名（目录/网络命名）
SRC_DIR=./my-server                       # 服务源码目录（含 Dockerfile、package.json、src）
OUT_DIR=dist

# ---- 镜像（版本纪律：依赖镜像内容变了 tag +1） ----
DEPS_IMAGE=                               # 单段模式（首选）：留空！零 tar，内网直接 docker build
# DEPS_IMAGE=my-server-deps:1.0            # 两段模式（要系统包才用）：外网构建、拷进内网 load 的镜像
# DEPS_REASON='需要 chromium 系统包（无头浏览器渲染）'   # 两段模式必填：为什么需要 tar，进 manifest
FINAL_IMAGE=my-server:1.0                  # 内网构建的最终镜像
NODE_IMAGE=node:20-alpine                  # 基础镜像（≤ node:20！单段=最终 Dockerfile 的 FROM，两段=deps 的 FROM）
# SMOKE_CMD='node --version'               # 可选：两段模式出包前在依赖镜像里跑的冒烟命令

# ---- 外网构建加速（可空，仅两段模式用到） ----
APK_MIRROR=
EXTRA_DEPS_BUILD_ARGS=

# ---- 内网参数（渲染进 dist/docker/deploy/deploy.env，内网可再改） ----
NPM_REGISTRY=http://nexus.intra/repository/npm/     # 内网 npm 源（只能一个，禁多源白名单；留空=最终 Dockerfile 禁 npm 联网，须烤依赖）
PIP_INDEX_URL=                                      # node 服务一般用不到
BASE_DIR=/data/my-server                   # 宿主机挂载根统一 /data/<服务名>（勿用 /opt、$PWD 散落）
DATA_DIR=$BASE_DIR/data                    # 数据挂载（宿主机侧）
CONF_DIR=$BASE_DIR/conf                    # 配置挂载（宿主机侧）
CONTAINER_DATA_DIR=/data                   # 容器内挂载点
CONTAINER_CONF_DIR=/etc/my-server          # 容器内挂载点（只读）
NET=my-server-net
CONTAINER_NAME=my-server
BIND_ADDR=0.0.0.0                          # 全网卡（默认，部署即可通过 IP 访问）；仅本机访问改 127.0.0.1
PORT=8080
CONTAINER_PORT=8080                        # 容器内监听端口
# EXTRA_RUN_OPTS='--shm-size=512m'          # 无头浏览器等场景按需加
# HEALTHCHECK_CMD='node -e "fetch(\"http://127.0.0.1:8080/healthz\").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"'
# HEALTHCHECK_URL=http://127.0.0.1:8080/healthz   # 宿主机侧外部探活（任意 HTTP 响应即视为可达；直连容器，无前缀）

# ---- 前端→后端 API 路径前缀（硬约束 15；声明键：进 manifest/README，不渲染 deploy.env） ----
# API_PREFIX=                          # 留空（默认）= 服务名作前缀（my-server → /my-server/xxx），一般不写。
#                                      # 域名/网关访问后端必须带前缀：http://域名/<前缀>/xxx；内网 nginx 只配
#                                      # 一条剥前缀路由：location /<前缀>/ { proxy_pass http://<后端IP:PORT>/; }
#                                      # 直连 http://IP:PORT/xxx 不带前缀；前缀烤在前端构建产物里，改前缀=重出包

# ---- 结构化差异键（可选；值 = 空格分隔的项，单项不带空格/引号，出包时校验格式） ----
# BUILD_ARGS_EXTRA='--build-arg=VERSION=1.0 --build-arg=NPM_CONFIG_LEGACY_PEER_DEPS=true'   # 额外 build-arg（Dockerfile 里要声明对应 ARG）
# EXTRA_PORTS='9090:9090 8081:8081'           # 额外端口映射（宿主:容器，多项空格分隔）
# EXTRA_VOLUMES='/data/my-server/logs:/app/logs:ro'   # 额外挂载（宿主:容器[:ro]，多项空格分隔）
# ENV_PASS_PREFIXES='DB_ REDIS_ ES_ MINIO_'  # 自动透传进容器的配置前缀（默认 DB_ REDIS_ ES_）

# ---- Windows 远程部署（内网 Windows 无 docker 时 node run.js 用；密码只在渲染后的 deploy.env 里填） ----
# REMOTE_HOST=                               # Linux 服务器 IP（如 192.168.1.100）
# REMOTE_USER=root
# REMOTE_PASSWORD=                           # 只在 deploy.env 里填（chmod 600），不进镜像/容器
# REMOTE_DIR=                                # 上传目录，默认 /data/my-server/docker-src

# ---- 外部服务（基础服务不进镜像，配置连接；DB_* 自动透传进容器） ----
DB_HOST=                                   # 内网 MySQL 5.7 实例地址
DB_PORT=3306
DB_NAME=
DB_USER=
DB_PASSWORD=                               # 只在渲染后的 deploy.env 里填（权限 600），不进镜像/交付包
```

## Dockerfile（单段模式，首选：内网直接 build，零 tar）

```dockerfile
# 最终镜像：FROM 内网仓库已有的基础镜像（版本上限 node ≤ 20），内网可独立构建。
# 不执行 apk/apt-get，不 curl/wget；npm 只认内网源（bundle.env 配，脚本传进来）；禁 USER 指令（运维规范：容器以 root 运行）。
ARG NODE_IMAGE=node:20-alpine
ARG NPM_REGISTRY=
FROM ${NODE_IMAGE} AS build
ARG NPM_REGISTRY
WORKDIR /src
COPY package.json package-lock.json ./
RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
 && npm ci --no-audit --no-fund           # 检查器放行条件：registry 用 $NPM_REGISTRY 变量（禁写字面量源）
COPY src ./src
RUN npm run build                          # 本地构建脚本（不打网络包）

FROM ${NODE_IMAGE}
WORKDIR /app
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
COPY package.json ./
CMD ["node", "dist/index.mjs"]
```

## Dockerfile.deps（仅两段模式：要系统包时才用，外网构建）

```dockerfile
# 依赖镜像：node 基础镜像 + 运行需要的系统包，不含 npm 依赖。
# 外网构建：docker build --platform linux/amd64 -f Dockerfile.deps -t my-server-deps:1.0 .
ARG NODE_IMAGE=node:20-alpine
FROM ${NODE_IMAGE}
ARG NODE_IMAGE
ARG APK_MIRROR=
LABEL intranet.base-image="${NODE_IMAGE}"
# 需要什么系统包在这里加（chromium/字体/unzip/tini……按服务实际需要）
RUN set -eux; \
    [ -z "$APK_MIRROR" ] || sed -i "s#https\?://dl-cdn.alpinelinux.org/alpine#${APK_MIRROR}#g" /etc/apk/repositories; \
    apk add --no-cache tini ca-certificates tzdata
```

两段模式的最终 Dockerfile：把上面单段的 `FROM ${NODE_IMAGE}` 换成 `ARG DEPS_IMAGE=my-server-deps:1.0` + `FROM ${DEPS_IMAGE}`（build 段和运行段两处同镜像，node 版本一致），其余不变。

## 操作序列（外网）

```sh
# 单段（首选）：bundle.env 里 DEPS_IMAGE 留空
python3 $SKILL/scripts/check_dockerfile.py -f my-server/Dockerfile -c bundle.env --allow-from "my-server:1.0"
sh $SKILL/scripts/bundle-build-external.sh -c bundle.env
# 两段（要系统包才用）：DEPS_IMAGE=my-server-deps:1.0 + DEPS_REASON='……'
python3 $SKILL/scripts/check_dockerfile.py -f my-server/Dockerfile -c bundle.env \
  --allow-from "my-server-deps:1.0,my-server:1.0"     # 先单独跑，红了先修
# → 产物 dist/docker-<服务名>.zip。内网：解压后 cd docker/deploy && sh ./intranet-load-build.sh && sh ./intranet-start.sh
#    （内网 Windows 无 docker 的机器：node deploy\run.js 远程部署，见 SKILL.md 内网阶段）
```

要点：
- **node_modules 必须在容器里装**（构建过程中 `npm ci`），绝不能在 Mac 宿主机装好再 COPY 进去——原生模块是 darwin/arm64 的，进内网就是废的。
- 单段/两段的取舍：需要 apk/apt 装的东西（chromium、ffmpeg、字体）才两段；只差 npm 包就单段。能单段不两段。
- 登录模块：见 `references/w3-login.md`——先向用户确认（W3/自研、独立前端/iframe、人员搜索）；W3 时一切用户信息从 `localStorage.userInfo` 读，iframe 用 postMessage；服务侧只加 `/signIn` 代理路由指向 skill 部署的登录页静态服务（外网）或 W3 门户（内网），**严禁把登录页文件拷进服务源码/镜像**。
- **前端访问后端统一走路径前缀**（`API_PREFIX`，默认=服务名，硬约束 15）：前端所有后端调用用**同源相对路径** `/<前缀>/xxx`（按服务名写死或构建期注入，与 bundle.env 声明一致），**禁写死 `http://ip:port` 绝对地址、禁跨域、禁前缀外散路径**；后端路由按**无前缀**挂载（`/health`、`/api/xxx`），直连 `IP:PORT/xxx` 与域名 `/<前缀>/xxx` 两种形态都正确；**重定向一律相对路径**（302 写根绝对路径 `/xxx` 会被 nginx 剥前缀后跳丢）。外网联调 dev server 把 `/<前缀>` 代理到本地后端并剥前缀（同 `/signIn` 代理模式）：
  ```js
  // vite.config.js（服务名 my-server 为例）
  server: { proxy: {
    '/my-server': { target: 'http://127.0.0.1:8080', rewrite: p => p.replace(/^\/my-server/, '') },
    '/signIn': 'http://127.0.0.1:8930',   // skill 部署的登录页静态服务
  } }
  ```
- 两段版本纪律：`package-lock.json` 的变更**不需要**重出依赖镜像（内网源能拉到新包）；只有 `Dockerfile.deps` 变了、或换了 `NODE_IMAGE`，才升 `DEPS_IMAGE` 的 tag 重新出包。
- 外部服务（MySQL 5.7、redis……）一律 `DB_*` 等配置连接（渲染进 deploy.env，启动时自动透传进容器），不在 Dockerfile 里装、不 COPY 进镜像。
