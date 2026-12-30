#!/bin/sh
# 安装「设计知识提取器」到 Codex：
#   - 子代理 TOML → $CODEX_HOME/agents/（默认 ~/.codex/agents/）
#   - 技能目录 knowledge-extraction → ~/.agents/skills/（Codex 从这里发现技能；子代理继承父级技能）
#
# 用法：
#   ./install.sh                        # 个人安装（复制）
#   ./install.sh --link                 # 个人安装（符号链接，便于边改边试）
#   ./install.sh --project <项目目录>    # 安装到项目：.codex/agents/ 与 .agents/skills/
#   ./install.sh --codex-home ~/.codex --skills-dir ~/.codex/skills
#   ./install.sh --uninstall [--project <目录>]
#   ./install.sh --dry-run
set -eu

ROOT=$(cd "$(dirname "$0")" && pwd)
PLUGIN="$ROOT/plugin"
AGENT_SRC="$PLUGIN/agents/knowledge-extractor.toml"
SKILL_SRC="$PLUGIN/skills/knowledge-extraction"

CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"
SKILLS_DIR="$HOME/.agents/skills"
PROJECT=""
MODE="copy"
DRY=0
UNINSTALL=0

while [ $# -gt 0 ]; do
  # 带值的选项缺值时给明确提示，而不是 set -u 的 "2: unbound variable"
  case "$1" in
    --project|--codex-home|--skills-dir) [ $# -ge 2 ] || { echo "选项 $1 后面要跟一个值" >&2; exit 2; } ;;
  esac
  case "$1" in
    --project) PROJECT="$2"; shift 2 ;;
    --codex-home) CODEX_HOME="$2"; shift 2 ;;
    --skills-dir) SKILLS_DIR="$2"; shift 2 ;;
    --link) MODE=link; shift ;;
    --dry-run) DRY=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

if [ -n "$PROJECT" ]; then
  AGENTS_DIR="$PROJECT/.codex/agents"
  SKILLS_DIR="$PROJECT/.agents/skills"
else
  AGENTS_DIR="$CODEX_HOME/agents"
fi
AGENT_DST="$AGENTS_DIR/knowledge-extractor.toml"
SKILL_DST="$SKILLS_DIR/knowledge-extraction"

run() { if [ "$DRY" = 1 ]; then echo "  (dry-run) $*"; else "$@"; fi; }

echo "子代理: $AGENT_SRC → $AGENT_DST"
echo "技能:   $SKILL_SRC → $SKILL_DST"

if [ "$UNINSTALL" = 1 ]; then
  run rm -f "$AGENT_DST"
  run rm -rf "$SKILL_DST"
  echo "已移除。Codex 会在下次启动时不再加载该子代理与技能。"
  exit 0
fi

[ -f "$AGENT_SRC" ] || { echo "缺少 $AGENT_SRC" >&2; exit 1; }
[ -f "$SKILL_SRC/SKILL.md" ] || { echo "缺少 $SKILL_SRC/SKILL.md" >&2; exit 1; }

if [ "$DRY" = 0 ]; then
  mkdir -p "$AGENTS_DIR" "$SKILLS_DIR"
  if [ "$MODE" = link ]; then
    ln -sfn "$AGENT_SRC" "$AGENT_DST"
    rm -rf "$SKILL_DST"
    ln -sfn "$SKILL_SRC" "$SKILL_DST"
  else
    cp "$AGENT_SRC" "$AGENT_DST"
    rm -rf "$SKILL_DST"
    cp -R "$SKILL_SRC" "$SKILL_DST"
  fi
fi

cat <<EOF

安装完成。接下来：
  1. 新开一个 Codex 会话（子代理与技能在会话启动时加载）。
  2. 验证：问 Codex "有哪些自定义 agent？"，应能看到 knowledge_extractor。
  3. 使用：对 Codex 说
       "用 knowledge_extractor 子代理从最近的 Codex 对话里提取设计知识，存到 ./knowledge"
     主线程会把它作为后台子线程启动（/subagents 可查看），完成后收到摘要。
  4. 也可以在 marketplace 里安装本包的技能部分：
       codex plugin marketplace add "$ROOT"
     然后在 /plugins 里启用 codex-knowledge-extractor（子代理 TOML 仍需经本脚本安装）。
EOF
