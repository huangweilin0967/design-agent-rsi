#!/bin/sh
# 内网第一步：校验 sha256 → docker load → 构建最终镜像。
# 在交付包根目录运行（旁边有 deploy.env、images/、src/、Dockerfile）。配置见 deploy.env。
# 本文件是 deploy 标准件（由 skill/deploy/ 原样拷贝进交付包，agent 严禁修改）；服务差异全走 deploy.env：
#   NPM_REGISTRY / PIP_INDEX_URL  → 内网源 build-arg；BUILD_ARGS_EXTRA → 额外 build-arg（--build-arg=KEY=VALUE，空格分隔）
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
[ -f deploy.env ] || { echo "缺少 deploy.env（交付包生成时自带，可改源/挂载/端口）" >&2; exit 1; }
. ./deploy.env
: "${IMAGE:?deploy.env 缺 IMAGE}"
[ -f Dockerfile ] || { echo "缺少 Dockerfile" >&2; exit 1; }
[ -d src ] || { echo "缺少 src/（源码目录）" >&2; exit 1; }

# ---- 1. 校验交付完整性 ----
if [ -f checksums.sha256 ]; then
  echo "== 1/3 校验 sha256"
  if command -v sha256sum >/dev/null 2>&1; then
    ( cd images && sha256sum -c ../checksums.sha256 ) || { echo "✗ 校验失败：文件在拷贝中损坏，重新拷贝交付包" >&2; exit 1; }
  else
    ( cd images && shasum -a 256 -c ../checksums.sha256 ) || { echo "✗ 校验失败：文件在拷贝中损坏，重新拷贝交付包" >&2; exit 1; }
  fi
else
  echo "（没有 checksums.sha256，跳过完整性校验）"
fi

# ---- 2. docker load（单段模式没有 tar，跳过；两段模式必须 load 到依赖镜像） ----
if [ -n "${DEPS_IMAGE:-}" ]; then
  echo "== 2/3 加载镜像"
  loaded=0
  for f in images/*.tar; do
    if [ -f "$f" ]; then
      echo "docker load -i $f"
      docker load -i "$f"
      loaded=$((loaded+1))
    fi
  done
  if [ "$loaded" = 0 ]; then
    echo "✗ deploy.env 配了 DEPS_IMAGE=${DEPS_IMAGE}，但 images/ 里没有 tar —— 交付包不完整" >&2
    exit 1
  fi
  arch=$(docker image inspect -f '{{.Architecture}}' "$DEPS_IMAGE" 2>/dev/null || echo "未加载")
  [ "$arch" = amd64 ] || { echo "✗ ${DEPS_IMAGE} 架构是 ${arch}（应为 amd64），检查交付包是否在本机重新构建过" >&2; exit 1; }
else
  echo "== 2/3 单段模式（交付包不含 tar），跳过镜像加载，直接构建"
fi

# ---- 3. 构建最终镜像（只做 COPY / 本地命令；npm/pip 走 deploy.env 里的内网源） ----
echo "== 3/3 构建最终镜像 $IMAGE"
BUILD_ARGS=""
[ -n "${NPM_REGISTRY:-}" ] && BUILD_ARGS="$BUILD_ARGS --build-arg NPM_REGISTRY=$NPM_REGISTRY"
[ -n "${PIP_INDEX_URL:-}" ] && BUILD_ARGS="$BUILD_ARGS --build-arg PIP_INDEX_URL=$PIP_INDEX_URL"
[ -n "${BUILD_ARGS_EXTRA:-}" ] && BUILD_ARGS="$BUILD_ARGS $BUILD_ARGS_EXTRA"
# shellcheck disable=SC2086
if docker build -f Dockerfile -t "$IMAGE" $BUILD_ARGS src; then
  echo "✓ 构建完成：${IMAGE}。下一步：sh ./intranet-start.sh"
else
  cat >&2 <<'E'
构建失败，按顺序排查（问题几乎都在这三处）：
  1) npm/pip 源：deploy.env 的 NPM_REGISTRY / PIP_INDEX_URL 是否填了内网可达的源。验证：
        docker run --rm --entrypoint sh <DEPS镜像或基础镜像> -c 'node -e "fetch(process.argv[1]).then(r=>{console.log(r.status);process.exit(r.ok?0:1)}).catch(()=>process.exit(1))" <源地址>'
      （python 镜像用 python3 -c "import urllib.request;print(urllib.request.urlopen('<源地址>').status)"）
  2) 基础镜像缺失：报错里出现 pull/manifest 时，说明 Dockerfile FROM 引用了本机没有的镜像。两段模式：images/ 里的 tar 是否全部 load 了；单段模式：确认 FROM 的基础镜像（node ≤ 20 / python ≤ 3.13）在内网仓库存在。
  3) 源码不完整：src/ 目录是否完整（对照交付包 README / manifest.json 的清单）。
E
  exit 1
fi
