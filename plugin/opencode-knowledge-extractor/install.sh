#!/bin/sh
# 安装「设计知识提取器」OpenCode v2 插件：
#   把插件目录（index.js + defs.mjs + package.json + plugin/）装到 OpenCode 会自动发现的位置，
#   OpenCode 启动时从 index.js 加载，注册子代理 knowledge_extractor 与技能 knowledge-extraction。
#
# 用法：
#   ./install.sh                         # 全局安装（复制）：~/.config/opencode/plugins/opencode-knowledge-extractor/
#   ./install.sh --link                  # 全局安装（符号链接）：改文件后 touch index.js 即可热重载
#   ./install.sh --project <项目目录>     # 项目安装：<项目>/.opencode/plugins/opencode-knowledge-extractor/（只对该项目生效）
#   ./install.sh --config-dir <目录>     # 指定 OpenCode 配置目录（默认 $XDG_CONFIG_HOME/opencode 或 ~/.config/opencode）
#   ./install.sh --uninstall [--project <目录>]
#   ./install.sh --dry-run
#
# 不复制 test/ 与 testcases/：插件运行只需要 index.js、defs.mjs、package.json 与 plugin/ 下的 agents/、skills/。
# 子代理与技能在 OpenCode 启动（或配置热重载）时注册；装好后新开一个会话即可使用。
#
# 写法约束：macOS 的 /bin/sh 是 bash 3.2，UTF-8 locale 下会把紧跟在 $变量名 后面的多字节字符
#（如全角括号）吞进变量名，在 set -u 下直接报 unbound variable。本脚本里凡是非 ASCII 字符
# 紧跟在变量后面的地方一律写成 ${变量}，不要改回裸 $变量。
set -eu

ROOT=$(cd "$(dirname "$0")" && pwd)
PLUGIN_NAME="opencode-knowledge-extractor"
XDG="${XDG_CONFIG_HOME:-$HOME/.config}"
CONFIG_DIR="$XDG/opencode"
PROJECT=""
MODE="copy"
DRY=0
UNINSTALL=0

while [ $# -gt 0 ]; do
  case "$1" in
    --project|--config-dir) [ $# -ge 2 ] || { echo "选项 $1 后面要跟一个值" >&2; exit 2; } ;;
  esac
  case "$1" in
    --project) PROJECT="$2"; shift 2 ;;
    --config-dir) CONFIG_DIR="$2"; shift 2 ;;
    --link) MODE=link; shift ;;
    --dry-run) DRY=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) awk 'NR>1 && /^#/ {print; next} NR>1 {exit}' "$0"; exit 0 ;;
    *) echo "未知参数: ${1}" >&2; exit 2 ;;
  esac
done

if [ -n "$PROJECT" ]; then
  PLUGINS_DIR="$PROJECT/.opencode/plugins"
else
  PLUGINS_DIR="$CONFIG_DIR/plugins"
fi
DST="$PLUGINS_DIR/$PLUGIN_NAME"

run() { if [ "$DRY" = 1 ]; then echo "  (dry-run) $*"; else "$@"; fi; }

if [ "$UNINSTALL" = 1 ]; then ACTION="卸载"; else ACTION="$MODE"; fi
echo "插件: $ROOT → ${DST}（${ACTION}）"

if [ "$UNINSTALL" = 1 ]; then
  if [ -L "$DST" ] || [ -d "$DST" ]; then run rm -rf "$DST"; else echo "未安装：${DST} 不存在"; fi
  echo "已移除。OpenCode 会在下次启动（或 opencode reload）时不再加载该子代理与技能。"
  exit 0
fi

[ -f "$ROOT/index.js" ] || { echo "缺少 ${ROOT}/index.js" >&2; exit 1; }
[ -f "$ROOT/defs.mjs" ] || { echo "缺少 ${ROOT}/defs.mjs" >&2; exit 1; }
[ -f "$ROOT/plugin/agents/knowledge-extractor.md" ] || { echo "缺少子代理文件 plugin/agents/knowledge-extractor.md" >&2; exit 1; }
[ -f "$ROOT/plugin/skills/knowledge-extraction/SKILL.md" ] || { echo "缺少技能文件 plugin/skills/knowledge-extraction/SKILL.md" >&2; exit 1; }

if [ "$DRY" = 0 ]; then
  mkdir -p "$PLUGINS_DIR"
  # 目标位置若已被占用（旧复制或旧链接），先移除再安装，避免残留旧文件。
  if [ "$DST" != "$ROOT" ]; then rm -rf "$DST"; fi
  if [ "$MODE" = link ]; then
    ln -sfn "$ROOT" "$DST"
  else
    mkdir -p "$DST/plugin"
    cp "$ROOT/index.js" "$ROOT/defs.mjs" "$ROOT/package.json" "$DST/"
    cp -R "$ROOT/plugin/agents" "$DST/plugin/agents"
    cp -R "$ROOT/plugin/skills" "$DST/plugin/skills"
    find "$DST" -name .DS_Store -delete 2>/dev/null || true
  fi
fi

cat <<EOF

安装完成。接下来：
  1. 新开一个 OpenCode 会话（子代理与技能在启动时注册；若服务已在运行，可执行 opencode reload）。
  2. 验证：opencode debug agents | grep knowledge_extractor
  3. 使用：对 OpenCode 说
       "用 knowledge_extractor 子代理从最近的 OpenCode 对话里提取设计知识，存到 ./knowledge"
     或输入 /knowledge-extractor。子代理在后台子会话里运行，完成后只返回摘要。
  4. 也可以不安装，直接在 opencode.json(c) 里引用本目录：
       "plugins": [{ "package": "$ROOT", "options": { "model": "provider/model#variant" } }]
EOF
