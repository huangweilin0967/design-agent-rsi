#!/bin/sh
# ============================================================
# 出内网交付包（引用项目内的 intranet-deploy skill）
#
# 前置：skill 目录需存在于 tools/intranet-deploy/（不入库——其 ssh2 包自带测试假私钥，GitHub push
# protection 会拦；新环境把 skill 整目录放到该位置即可）。
# 可用 SKILL_DIR 环境变量覆盖路径：SKILL_DIR=/path/to/intranet-deploy ./build.sh
#
#   ./deploy/build.sh            出后端 docker 包
#   ./deploy/build.sh --all      后端包 + 前端静态包（推荐，顺序已处理好）
#   ./deploy/build.sh --web      只 build 前端并打 zip
#
# 顺序提醒：skill 出包脚本会清空 dist/，所以 --all 时先出后端包、再打前端 zip。
# ============================================================
set -e
cd "$(dirname "$0")"
SK="${SKILL_DIR:-$(cd ../tools/intranet-deploy 2>/dev/null && pwd)}"
[ -n "$SK" ] && [ -f "$SK/scripts/bundle-build-external.sh" ] || {
  echo "✗ 找不到 intranet-deploy skill：请放到 tools/intranet-deploy/，或用 SKILL_DIR 指定路径"; exit 1; }
MODE="${1:---backend}"
SRC=../server
. ./bundle.env
: "${SERVICE_NAME:?bundle.env 缺 SERVICE_NAME}"
: "${FINAL_IMAGE:?bundle.env 缺 FINAL_IMAGE}"
: "${SRC_DIR:?bundle.env 缺 SRC_DIR}"

# bundle.env 里 SRC_DIR 曾写绝对路径；改为相对 deploy/ 的项目内路径，避免换机器失效
SRC_DIR="$(cd "$SRC" && pwd)"

build_backend() {
  echo "== 1/2 静态检查（全绿才继续）"
  python3 "$SK/scripts/check_dockerfile.py" -f "$SRC_DIR/Dockerfile" -c bundle.env --allow-from "$FINAL_IMAGE"
  echo "== 2/2 出包"
  sh "$SK/scripts/bundle-build-external.sh" -c bundle.env
}

build_web() {
  echo "== 前端 build"
  (cd ../web && npm run build)
  echo "== 打前端静态包 → dist/ux-knowledge-web-dist.zip"
  rm -f "dist/ux-knowledge-web-dist.zip"
  (cd ../web/dist && zip -qr "../../deploy/dist/ux-knowledge-web-dist.zip" .)
}

case "$MODE" in
  --backend)  build_backend ;;
  --web)      build_web ;;
  --all)      build_backend; build_web ;;
  *) echo "用法：$0 [--backend|--web|--all]（默认 --backend）"; exit 1 ;;
esac

echo
echo "== 产物"
ls -la dist/*.zip 2>/dev/null | awk '{print "  " $5 " bytes  " $9}'
