# python 服务模板（出内网交付包用）

和 node 模板同构，差别只在语言与源：`NPM_REGISTRY` 换成 `PIP_INDEX_URL` 必填，`NODE_IMAGE` 换 `PYTHON_IMAGE=python:3.13-slim`，`SMOKE_CMD='python3 --version'`。**单段优先**（`DEPS_IMAGE` 留空零 tar）；其余约定同 node 模板：挂载根 `/data/<服务名>`、`BIND_ADDR=0.0.0.0`、外部服务走 `DB_*` 配置（数据库是 MySQL 5.7）。

## Dockerfile（单段模式，首选：内网直接 build，零 tar）

```dockerfile
# 最终镜像：FROM 内网仓库已有的基础镜像（版本上限 python ≤ 3.13），内网可独立构建；禁 USER 指令（运维规范：容器以 root 运行）。
ARG PYTHON_IMAGE=python:3.13-slim
ARG PIP_INDEX_URL=
FROM ${PYTHON_IMAGE}
ARG PIP_INDEX_URL
WORKDIR /app
COPY requirements.txt ./
# 检查器放行条件：--index-url 用 $PIP_INDEX_URL 变量（禁写字面量源）；或把 wheel 随源码带上后 --no-index --find-links=wheels
RUN pip install --no-cache-dir --index-url "${PIP_INDEX_URL}" -r requirements.txt
COPY src ./src
CMD ["python3", "-m", "src.main"]
```

## Dockerfile.deps（仅两段模式：要系统包（gcc/字体……）或预装大依赖时才用，外网构建）

```dockerfile
ARG PYTHON_IMAGE=python:3.13-slim
FROM ${PYTHON_IMAGE}
ARG PYTHON_IMAGE
ARG APT_MIRROR=
LABEL intranet.base-image="${PYTHON_IMAGE}"
# 系统包按需加（gcc/g++ 只有跑 pip 编译 C 扩展时才需要；能全用 wheel 就别装编译链）
RUN set -eux; \
    [ -z "$APT_MIRROR" ] || sed -i "s#https\?://\(deb\|security\)\.debian\.org#${APT_MIRROR}#g" \
      /etc/apt/sources.list /etc/apt/sources.list.d/*.list 2>/dev/null || true; \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      tini ca-certificates tzdata && rm -rf /var/lib/apt/lists/*
```

两段模式的最终 Dockerfile：把单段的 `FROM ${PYTHON_IMAGE}` 换成 `ARG DEPS_IMAGE=my-server-deps:1.0` + `FROM ${DEPS_IMAGE}`，其余不变；`bundle.env` 里 `DEPS_IMAGE=my-server-deps:1.0` + `DEPS_REASON='……'` 必填。

## 备选：wheel 全烤进镜像（内网没有 pypi 源时）

外网在 **amd64 容器里**下载 wheel（注意 `--platform` 要和内网运行环境一致）：

```sh
docker run --rm --platform linux/amd64 --entrypoint sh python:3.13-slim -c '
  pip download -d wheels --platform manylinux2014_x86_64 --only-binary=:all: -r requirements.txt'
```

最终 Dockerfile 里 COPY wheels 后装（`--no-index` 零联网，检查器直接放行）：

```dockerfile
COPY wheels/ /tmp/wheels/
RUN pip install --no-cache-dir --no-index --find-links=/tmp/wheels -r requirements.txt
```

要点：
- **wheel 的 platform 必须是 linux/x86_64**：在 Mac 上裸跑 `pip download` 得到的是 mac 的 wheel，进内网装不上。要么进容器下载，要么加 `--platform manylinux2014_x86_64 --only-binary=:all:`。
- 有源码依赖（装不上纯 wheel）时，把它挪进 `Dockerfile.deps`（外网编译）——这就是典型的两段场景，`DEPS_REASON` 写明。
- requirements 变了不用重出依赖镜像（内网源模式）；wheel 模式下 wheels/ 属于构建上下文，随源码走。
- 外部服务（MySQL 5.7 等）一律 `DB_*` 配置连接（deploy.env 渲染 + 启动自动透传），不进镜像。
- 结构化差异键（`BUILD_ARGS_EXTRA` / `EXTRA_PORTS` / `EXTRA_VOLUMES` / `ENV_PASS_PREFIXES`）与 Windows 远程部署键（`REMOTE_*`）同 node 模板格式，示例见 node 模板的 bundle.env 注释；产物为 `dist/docker-<服务名>.zip`（解压出 `docker/deploy/`，内网在 deploy/ 里一键 build+run）。
- 登录模块：见 `references/w3-login.md`（先向用户确认 W3/自研、独立前端/iframe、人员搜索；W3 时一切用户信息从 `localStorage.userInfo` 读）；服务侧只加 `/signIn` 代理路由指向 skill 部署的登录页静态服务（外网）或 W3 门户（内网），**严禁把登录页文件拷进服务源码/镜像**。
- **前端访问后端统一走路径前缀**（`API_PREFIX`，默认=服务名，硬约束 15）：规则与写法同 node 模板要点——前端同源相对路径 `/<前缀>/xxx`、禁写死绝对地址/跨域、后端路由（FastAPI/Flask）按无前缀挂载、重定向相对路径、dev server 代理剥前缀；直连 `IP:PORT/xxx` 与域名 `/<前缀>/xxx` 都能通。
