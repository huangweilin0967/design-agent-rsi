#!/bin/sh
# 外网出包：静态检查 → 构建依赖镜像(linux/amd64) → 架构硬校验 → 可选冒烟 → docker save + sha256
#          → 组装 dist/docker 交付目录 → 打 zip。
# 用法：sh bundle-build-external.sh -c bundle.env   （配置见 references/*-template.md）
# 产物 dist/：
#   docker/deploy/    = 包根（zip 解压后 cd 进去即可一键 build+run）：skill/deploy/ 标准件整目录原样拷贝
#                      （intranet-load-build.sh / intranet-start.sh / run.js / node_modules，逐文件 cmp 冻结校验）
#                      + 服务文件同目录（Dockerfile、src/、deploy.env、images/、manifest.json、README.txt）
#   docker-<服务名>.zip = 整包交付件（内网解压出 docker/deploy/）
set -e
SKILL_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONF=
while [ $# -gt 0 ]; do
  case "$1" in
    -c) CONF="$2"; shift 2;;
    *) echo "未知参数 $1（只用 -c <bundle.env>）" >&2; exit 1;;
  esac
done
[ -n "$CONF" ] && [ -f "$CONF" ] || { echo "用法：sh $0 -c bundle.env（先用 references 里的模板建配置）" >&2; exit 1; }
. "$CONF"
: "${SERVICE_NAME:?bundle.env 缺 SERVICE_NAME}"
: "${SRC_DIR:?bundle.env 缺 SRC_DIR（服务源码目录）}"
: "${FINAL_IMAGE:?bundle.env 缺 FINAL_IMAGE（如 my-server:1.0）}"
DEPS_DOCKERFILE="${DEPS_DOCKERFILE:-Dockerfile.deps}"
FINAL_DOCKERFILE="${FINAL_DOCKERFILE:-Dockerfile}"
PLATFORM="${PLATFORM:-linux/amd64}"
OUT_DIR="${OUT_DIR:-dist}"
PKG_DIR="$OUT_DIR/docker"        # 交付目录（zip 打包这层）
DEPLOY_DIR="$PKG_DIR/deploy"     # 包根 = deploy/：冻结标准件 + 服务文件同目录（脚本永远在「自己所在目录」找 deploy.env/Dockerfile/src）
[ -f "$SRC_DIR/$FINAL_DOCKERFILE" ] || { echo "找不到 $SRC_DIR/$FINAL_DOCKERFILE" >&2; exit 1; }
# 交付模式：DEPS_IMAGE 留空 = 单段（零 tar，内网直接 docker build，首选）；配了 = 两段（系统包兜底，必须说明原因）
MODE=single
if [ -n "${DEPS_IMAGE:-}" ]; then
  MODE=two-stage
  [ -f "$SRC_DIR/$DEPS_DOCKERFILE" ] || { echo "两段模式：找不到 $SRC_DIR/$DEPS_DOCKERFILE" >&2; exit 1; }
  [ -n "${DEPS_REASON:-}" ] || { echo "两段模式必须配 DEPS_REASON：说明为什么需要 tar（如：需要 chromium 系统包），写进 manifest 供内网知悉。能单段就单段（依赖只有 npm/pip + 内网基础镜像时 DEPS_IMAGE 留空）" >&2; exit 1; }
fi
if [ -n "${DB_PASSWORD:-}" ]; then
  echo "⚠ bundle.env 配了 DB_PASSWORD —— 密码不进交付包（硬约束 7），deploy.env 里只留空键，内网侧填写" >&2
fi
if [ -n "${REMOTE_PASSWORD:-}" ]; then
  echo "⚠ bundle.env 配了 REMOTE_PASSWORD —— SSH 密码不进交付包（硬约束 7），deploy.env 里只留空键，内网侧填写" >&2
fi

# deploy 标准件完整性（skill/deploy/ 是冻结的唯一来源，缺件说明 skill 被破坏，直接终止）
[ -f "$SKILL_DIR/deploy/intranet-load-build.sh" ] || { echo "✗ skill/deploy/ 缺 intranet-load-build.sh（标准件不完整）" >&2; exit 1; }
[ -f "$SKILL_DIR/deploy/intranet-start.sh" ] || { echo "✗ skill/deploy/ 缺 intranet-start.sh（标准件不完整）" >&2; exit 1; }
[ -f "$SKILL_DIR/deploy/run.js" ] || { echo "✗ skill/deploy/ 缺 run.js（标准件不完整）" >&2; exit 1; }
[ -d "$SKILL_DIR/deploy/node_modules/ssh2" ] || { echo "✗ skill/deploy/node_modules 缺 ssh2（Windows 远程部署依赖，需在外网预置）" >&2; exit 1; }

# 结构化差异键格式校验（外网侧防线：格式错了出包就失败，不留给内网）
# 约定：这些键的值都是「空格分隔的项」，单项内不含空格/引号
check_list() {  # check_list <值> <键名> <单项必须匹配的正则>
  [ -n "${1:-}" ] || return 0
  for t in $1; do
    if ! echo "$t" | grep -Eq "$3"; then
      echo "✗ $2 格式不对（每一项都要匹配 $3；当前项：$t）" >&2
      exit 1
    fi
  done
  return 0
}
check_list "${BUILD_ARGS_EXTRA:-}"   BUILD_ARGS_EXTRA   '^--build-arg=[A-Za-z_][A-Za-z0-9_]*=.+$'
check_list "${EXTRA_PORTS:-}"        EXTRA_PORTS        '^[0-9]+:[0-9]+$'
check_list "${EXTRA_VOLUMES:-}"      EXTRA_VOLUMES      '^[^ :]+:[^ :]+(:ro)?$'
check_list "${ENV_PASS_PREFIXES:-}"  ENV_PASS_PREFIXES  '^[A-Z][A-Z0-9_]*_$'

# npm/pip 源只走一个变量（不做多源白名单）：配置值出现逗号/空白 = 想配多个源，出包即失败
check_single() {  # check_single <值> <键名>
  [ -n "${1:-}" ] || return 0
  if echo "$1" | grep -Eq '[,[:space:]]'; then
    echo "✗ $2 只允许配一个源（当前：$1）——多源=白名单，已废除；源只走 $2 变量，内网由 deploy.env 传入" >&2
    exit 1
  fi
  return 0
}
check_single "${NPM_REGISTRY:-}" NPM_REGISTRY
check_single "${PIP_INDEX_URL:-}" PIP_INDEX_URL

# 前端→后端统一路径前缀（硬约束 15）：值必须是合法 URL 路径段（不带斜杠/空格，保证 nginx location 与前端路径拼法一致）；
# 留空 = 默认服务名。声明键：进 manifest/README，不渲染 deploy.env（前缀烤在前端构建产物里，内网改前缀 = 改源码重建）
if [ -n "${API_PREFIX:-}" ]; then
  if ! echo "$API_PREFIX" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9_-]*$'; then
    echo "✗ API_PREFIX 格式不对：应为不带斜杠/空格的路径段（默认=服务名 ${SERVICE_NAME}，一般留空；当前：${API_PREFIX}）" >&2
    exit 1
  fi
else
  API_PREFIX="$SERVICE_NAME"
fi

# ---- 1. 静态检查（全绿才继续） ----
echo "== 1/5 检查最终 Dockerfile（内网零联网 + FROM 黑名单）"
command -v python3 >/dev/null 2>&1 || { echo "本机没有 python3（检查器跑不了）" >&2; exit 1; }
ALLOW_FROM_EXTRA="$FINAL_IMAGE"
if [ "$MODE" = two-stage ]; then ALLOW_FROM_EXTRA="$DEPS_IMAGE,$FINAL_IMAGE"; fi
python3 "$SKILL_DIR/scripts/check_dockerfile.py" -f "$SRC_DIR/$FINAL_DOCKERFILE" -c "$CONF" \
  --allow-from "$ALLOW_FROM_EXTRA"
# 依赖镜像的基础镜像版本上限（内网只支持 node ≤ 20 / python ≤ 3.13）：用同一个检查器查 NODE_IMAGE/PYTHON_IMAGE
check_base() {
  if [ -n "${1:-}" ]; then
    tmpf=$(mktemp); echo "FROM $1" > "$tmpf"
    python3 "$SKILL_DIR/scripts/check_dockerfile.py" -f "$tmpf" -c "$CONF"; rc=$?
    rm -f "$tmpf"; [ "$rc" = 0 ] || exit 1
  fi
  return 0
}
check_base "${NODE_IMAGE:-}"
check_base "${PYTHON_IMAGE:-}"

# USER 指令禁止（内网运维规范要求容器以 root 运行）。Dockerfile.deps 不走检查器，单独 grep——
# deps 镜像的 USER 会随镜像 config 继承进最终镜像，两段模式必须连它一起查（最终 Dockerfile 由检查器负责）。
if [ "$MODE" = two-stage ]; then
  if grep -Eq '^[[:space:]]*USER[[:space:]]' "$SRC_DIR/$DEPS_DOCKERFILE"; then
    echo "✗ ${DEPS_DOCKERFILE} 里有 USER 指令——内网运维规范要求容器以 root 运行，删除该行（deps 的 USER 会继承进最终镜像）" >&2
    exit 1
  fi
fi

# ---- 2~4. 依赖镜像构建/架构校验/冒烟（仅两段模式；单段模式零联网需求，内网直接 build） ----
if [ "$MODE" = two-stage ]; then
  echo "== 2/5 构建依赖镜像 ${DEPS_IMAGE}（${PLATFORM}，要联网装系统包。原因：${DEPS_REASON}）"
  DEPS_ARGS=""
  add_arg() { if [ -n "${2:-}" ]; then DEPS_ARGS="$DEPS_ARGS --build-arg $1=$2"; fi; return 0; }
  add_arg NODE_IMAGE "${NODE_IMAGE:-}"
  add_arg PYTHON_IMAGE "${PYTHON_IMAGE:-}"
  add_arg APK_MIRROR "${APK_MIRROR:-}"
  add_arg APT_MIRROR "${APT_MIRROR:-}"
  DEPS_ARGS="$DEPS_ARGS ${EXTRA_DEPS_BUILD_ARGS:-}"
  # shellcheck disable=SC2086
  docker build --platform "$PLATFORM" -f "$SRC_DIR/$DEPS_DOCKERFILE" -t "$DEPS_IMAGE" $DEPS_ARGS "$SRC_DIR"

  # ---- 3. 架构硬校验（内网是 x86，不是 amd64 直接失败） ----
  echo "== 3/5 校验架构"
  arch=$(docker image inspect -f '{{.Architecture}}' "$DEPS_IMAGE")
  [ "$arch" = amd64 ] || { echo "✗ ${DEPS_IMAGE} 架构是 ${arch}，不是 amd64。本机不是 x86 时必须加 --platform linux/amd64 重新构建（Apple Silicon 上是 QEMU 模拟，慢；有条件在 x86 机器上构建）" >&2; exit 1; }
  echo "✓ $DEPS_IMAGE Architecture=amd64"

  # ---- 4. 可选冒烟（SMOKE_CMD 在依赖镜像里执行，如 'node --version && python3 --version'） ----
  echo "== 4/5 冒烟测试"
  if [ -n "${SMOKE_CMD:-}" ]; then
    docker run --rm --platform "$PLATFORM" --entrypoint sh "$DEPS_IMAGE" -c "$SMOKE_CMD" && echo "✓ 冒烟通过" || { echo "✗ 冒烟失败，先修依赖镜像再出包" >&2; exit 1; }
  else
    echo "（SMOKE_CMD 未配置，跳过。建议配置一个验证关键工具可用的命令）"
  fi
else
  echo "== 2/5 单段模式：不出依赖镜像，跳过（内网 docker build 直接出最终镜像）"
  echo "== 3/5 单段模式：无 tar，架构由内网 build 环境决定（x86），跳过"
  echo "== 4/5 单段模式：冒烟随内网 build/启动验证，跳过"
fi

# ---- 5. 导出镜像 + 组装 dist/docker/deploy + 冻结校验 + 打 zip ----
echo "== 5/5 导出镜像、组装 ${PKG_DIR}（交付模式：${MODE}）"
rm -rf "$OUT_DIR"; mkdir -p "$DEPLOY_DIR"
tarname() { echo "$DEPLOY_DIR/images/$(echo "$1" | tr '/:' '__').tar"; }
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi; }
if [ "$MODE" = two-stage ]; then
  mkdir -p "$DEPLOY_DIR/images"
  : > "$DEPLOY_DIR/checksums.sha256"
  docker save -o "$(tarname "$DEPS_IMAGE")" "$DEPS_IMAGE"
  # checksums 只记文件名（内网脚本在 images/ 目录里校验）
  ( cd "$DEPLOY_DIR/images" && sha256 "$(tarname "$DEPS_IMAGE" | sed 's#.*/##')" ) >> "$DEPLOY_DIR/checksums.sha256"
else
  echo "单段模式：零 tar，内网 docker build 全搞定（首选交付方式）"
fi

# deploy 标准件版本（写进 manifest，便于追溯用的是哪一版标准件）
deploy_version=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$SKILL_DIR/deploy/package.json" 2>/dev/null)
[ -n "$deploy_version" ] || deploy_version="-"

# manifest：模式、tar 原因、镜像清单、架构、基础镜像来源（优先读镜像 LABEL，空则用配置兜底）、构建时间、源码版本、标准件版本、API 路径前缀
base_label=""
if [ "$MODE" = two-stage ]; then
  base_label=$(docker image inspect -f '{{ index .Config.Labels "intranet.base-image" }}' "$DEPS_IMAGE" 2>/dev/null || true)
fi
[ -n "$base_label" ] || base_label="${NODE_IMAGE:-} ${PYTHON_IMAGE:-}"
gitrev=$(cd "$SRC_DIR" 2>/dev/null && git rev-parse --short HEAD 2>/dev/null || echo "-")
built_at=$(date '+%Y-%m-%d %H:%M:%S')
cat > "$DEPLOY_DIR/manifest.json" <<E
{
  "service": "$SERVICE_NAME",
  "mode": "$MODE",
  "layout": "docker/deploy",
  "deployVersion": "$deploy_version",
  "apiPrefix": "$API_PREFIX",
  "depsReason": "${DEPS_REASON:-}",
  "builtAt": "$built_at",
  "platform": "$PLATFORM",
  "gitRev": "$gitrev",
  "depsImage": "${DEPS_IMAGE:-}",
  "depsBaseImage": "$(echo $base_label | xargs)",
  "finalImage": "$FINAL_IMAGE",
  "npmRegistry": "${NPM_REGISTRY:-}",
  "pipIndexUrl": "${PIP_INDEX_URL:-}"
}
E

# 服务文件进包根（与标准件同目录：两个内网脚本永远在自己所在目录找 deploy.env/Dockerfile/src）
cp "$SRC_DIR/$FINAL_DOCKERFILE" "$DEPLOY_DIR/Dockerfile"
mkdir -p "$DEPLOY_DIR/src"
( cd "$SRC_DIR" && COPYFILE_DISABLE=1 tar --exclude node_modules --exclude .git --exclude dist -cf - . ) | ( cd "$DEPLOY_DIR/src" && tar -xf - )

# deploy 标准件整目录原样拷贝（硬约束 13：dist 里的 deploy 文件唯一来源是 skill/deploy/，agent 严禁手写/手改）
( cd "$SKILL_DIR/deploy" && COPYFILE_DISABLE=1 tar -cf - . ) | ( cd "$DEPLOY_DIR" && tar -xf - )

# 冻结硬校验：逐文件 cmp skill/deploy/ vs dist 里的 deploy/，字节不一致 = 出包失败
listf=$(mktemp) || exit 1
( cd "$SKILL_DIR/deploy" && find . -type f ! -name '.DS_Store' ! -name '._*' | sed 's#^\./##' | sort ) > "$listf"
fail=0
while IFS= read -r f; do
  if ! cmp -s "$SKILL_DIR/deploy/$f" "$DEPLOY_DIR/$f"; then
    echo "✗ 冻结校验失败：deploy/$f 与 skill/deploy/ 原版不一致（dist 里的 deploy 只能由本脚本拷贝，严禁手改，硬约束 13）" >&2
    fail=1
  fi
done < "$listf"
[ "$fail" = 0 ] || { rm -f "$listf"; exit 1; }
# 复核清单：deploy 标准件逐文件 sha256（内网一行命令即可复核是否原版）
: > "$DEPLOY_DIR/deploy-checksums.sha256"
while IFS= read -r f; do
  ( cd "$SKILL_DIR/deploy" && sha256 "$f" ) >> "$DEPLOY_DIR/deploy-checksums.sha256"
done < "$listf"
rm -f "$listf"
echo "✓ deploy 标准件冻结校验通过：$(grep -c . "$DEPLOY_DIR/deploy-checksums.sha256") 个文件与 skill/deploy/ 字节一致（deployVersion=${deploy_version}）"

# 渲染内网配置 deploy.env（源、挂载目录、端口全部来自 bundle.env，内网可再改）
# 值统一用单引号包住再转义（值里可能有空格/引号，裸写会被 source 当命令执行）
sq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\"'\"'/g")"; }
render() { if [ -n "${2:-}" ]; then printf '%s=%s\n' "$1" "$(sq "$2")"; fi; return 0; }
{
  echo "# 内网配置：想改源/挂载目录/端口/外部服务连接只改这个文件（生成自 bundle.env，$(date '+%Y-%m-%d'))"
  echo "SERVICE_NAME=$SERVICE_NAME"
  render IMAGE "$FINAL_IMAGE"; render DEPS_IMAGE "$DEPS_IMAGE"
  render NPM_REGISTRY "${NPM_REGISTRY:-}"; render PIP_INDEX_URL "${PIP_INDEX_URL:-}"
  render BASE_DIR "${BASE_DIR:-}"; render NET "${NET:-}"; render CONTAINER_NAME "${CONTAINER_NAME:-}"
  render BIND_ADDR "${BIND_ADDR:-}"; render PORT "${PORT:-}"; render CONTAINER_PORT "${CONTAINER_PORT:-}"
  render DATA_DIR "${DATA_DIR:-}"; render CONTAINER_DATA_DIR "${CONTAINER_DATA_DIR:-}"
  render CONF_DIR "${CONF_DIR:-}"; render CONTAINER_CONF_DIR "${CONTAINER_CONF_DIR:-}"
  render EXTRA_RUN_OPTS "${EXTRA_RUN_OPTS:-}"; render HEALTHCHECK_CMD "${HEALTHCHECK_CMD:-}"
  render HEALTHCHECK_URL "${HEALTHCHECK_URL:-}"
  # 结构化差异键（空格分隔，单项不带空格/引号；内网可改）
  render BUILD_ARGS_EXTRA "${BUILD_ARGS_EXTRA:-}"
  render EXTRA_PORTS "${EXTRA_PORTS:-}"
  render EXTRA_VOLUMES "${EXTRA_VOLUMES:-}"
  render ENV_PASS_PREFIXES "${ENV_PASS_PREFIXES:-}"
  # 外部服务（基础服务不进镜像，配置连接；数据库是 MySQL 5.7）。ENV_PASS_PREFIXES 前缀（默认 DB_ REDIS_ ES_）键由 intranet-start.sh 自动透传进容器
  render DB_HOST "${DB_HOST:-}"; render DB_PORT "${DB_PORT:-}"; render DB_NAME "${DB_NAME:-}"; render DB_USER "${DB_USER:-}"
  echo "DB_PASSWORD=''   # 密码只在内网侧填这里（chmod 600 deploy.env），绝不进镜像/交付包"
  # Windows 远程部署（node run.js 读；REMOTE_* 不在 ENV_PASS_PREFIXES 里，不会透传进容器）
  render REMOTE_HOST "${REMOTE_HOST:-}"; render REMOTE_USER "${REMOTE_USER:-}"
  render REMOTE_DIR "${REMOTE_DIR:-}"; render REMOTE_PORT "${REMOTE_PORT:-}"
  echo "REMOTE_PASSWORD=''   # Windows 远程部署的 SSH 密码：只在内网侧填这里（chmod 600），不进镜像/容器"
} > "$DEPLOY_DIR/deploy.env"

cat > "$DEPLOY_DIR/README.txt" <<E
内网交付包（一个 zip 搞定）。解压出 docker/deploy/，deploy/ 就是包根（标准件脚本与本服务文件同目录）。
一键部署（都在 deploy/ 目录里执行；统一 sh ./ 调用——zip/SFTP 传输会丢执行位）：

  A. Linux 服务器（本机有 docker，标准路径）：
       cd docker/deploy
       sh ./intranet-load-build.sh    # 校验 sha256 → docker load（单段模式无 tar，自动跳过）→ 构建最终镜像 $FINAL_IMAGE
       sh ./intranet-start.sh         # 建目录/网络 → 起容器 → 容器内 + 宿主机外部探活 → 打印访问地址

  B. Windows 机器（无 docker，远程部署到 Linux 服务器；本机需装有 Node.js >= 14）：
       1) 编辑 deploy.env 填远程信息：REMOTE_HOST / REMOTE_USER / REMOTE_PASSWORD
          （REMOTE_DIR 默认 /data/服务名/docker-src；REMOTE_* 不会透传进容器）
       2) node deploy\\run.js        # SFTP 逐文件上传（排除 node_modules）→ 远端执行两个内网脚本，日志实时回显
       （ssh2 依赖已随包预置在 node_modules，零安装零联网；服务器端只需 docker + sshd）

  C. Mac/Linux 本机联调冒烟：同 A，或 node run.js --local

deploy 标准件与 skill 原版一字不差（出包时逐文件 cmp 校验 + deploy-checksums.sha256）。复核命令（在 deploy/ 里）：
  sha256sum -c deploy-checksums.sha256        # 没有 sha256sum 时：shasum -a 256 -c deploy-checksums.sha256

配置唯一入口 deploy.env（内网可改）：
  - 源/端口：NPM_REGISTRY / PIP_INDEX_URL、BIND_ADDR（默认 0.0.0.0 = 全网卡可访问）、PORT
  - 结构化差异键：BUILD_ARGS_EXTRA / EXTRA_PORTS / EXTRA_VOLUMES / ENV_PASS_PREFIXES（格式见 SKILL 文档）
  - 挂载：宿主机目录统一 /data/<服务名>/{data,conf}（BASE_DIR 及其下 DATA_DIR/CONF_DIR）
  - 外部服务：DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD —— 数据库版本是 MySQL 5.7；
    DB_* 自动透传进容器；DB_PASSWORD 只填在这个文件（chmod 600），不进镜像
访问：
  - IP：http://<宿主机IP>:<PORT>（启动成功后脚本会打印本机 IP 清单；远程部署时 = http://<REMOTE_HOST>:<PORT>）
  - 域名：把域名在内网 DNS 或 /etc/hosts 指到宿主机 IP 即可（DNS 属内网设施，交付包不管）
  - 经域名/网关访问后端接口必须带路径前缀 ${API_PREFIX}（本包实际前缀，默认=服务名）：
    http://域名/${API_PREFIX}/xxx —— 内网 nginx 只需一条剥前缀路由（尾部斜杠勿省）：
        location /${API_PREFIX}/ { proxy_pass http://<宿主机IP>:<PORT>/; }
    直连 IP:PORT 访问不带前缀（http://IP:PORT/xxx），两种形态都正确；
    /signIn 等 W3 门户路由由门户侧提供，不在此列
注意：
  - /data 需提前建好且运行用户可写（root 执行脚本即可）
  - 本交付包模式：${MODE}（tar 原因见 manifest.json 的 depsReason）；两段模式 = 含依赖镜像 tar
  - 镜像版本纪律：Dockerfile.deps 内容变了要升 DEPS_IMAGE 的 tag 并重新出包（单段模式无此约束）
E

# ---- 打 zip（整包交付件；解压出 docker/deploy/） ----
ZIP_NAME="docker-${SERVICE_NAME}.zip"
ZIP_PATH="$OUT_DIR/$ZIP_NAME"
echo "== 打包 ${ZIP_PATH}"
if command -v zip >/dev/null 2>&1; then
  ( cd "$OUT_DIR" && zip -r -q "$ZIP_NAME" docker )
else
  # 没装 zip 命令的机器（部分 Linux）用 python3 落一个等价的 zip（DEFLATED 压缩）
  python3 -c 'import shutil,sys; shutil.make_archive(sys.argv[1], "zip", root_dir=sys.argv[2], base_dir=sys.argv[3])' \
    "${OUT_DIR}/docker-${SERVICE_NAME}" "$OUT_DIR" docker
fi
[ -f "$ZIP_PATH" ] || { echo "✗ zip 生成失败" >&2; exit 1; }
ZIP_SHA=$(sha256 "$ZIP_PATH" | sed 's# .*##')

echo "✓ 交付包已生成：${ZIP_PATH}（模式：${MODE}，deployVersion：${deploy_version}）"
ls -lh "$ZIP_PATH"
echo "zip sha256：${ZIP_SHA}"
echo "API 前缀：/${API_PREFIX} —— 域名访问 http://域名/${API_PREFIX}/xxx（nginx 一条 location /${API_PREFIX}/ 剥前缀转发）；直连 IP:PORT 不带前缀；已写进 manifest（apiPrefix）与包内 README"
if [ "$MODE" = two-stage ]; then
  ls -lh "$DEPLOY_DIR/images" | tail -n +1
  echo "拷贝 ${ZIP_PATH} 进内网（scp / U 盘均可）；镜像 tar 的校验文件在包内 checksums.sha256，整包 zip 的 sha256 见上方。"
else
  echo "拷贝 ${ZIP_PATH} 进内网（scp / U 盘均可）。零 tar：内网 docker build 直接出镜像。"
fi
