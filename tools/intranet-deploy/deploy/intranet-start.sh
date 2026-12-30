#!/bin/sh
# 内网第二步：建网络/目录 → docker run 起容器 → 探活（容器内 + 宿主机外部）→ 打印访问地址。
# 在交付包根目录运行。挂载目录、端口、外部服务配置全部读 deploy.env（内网想改只改它）。
# 本文件是 deploy 标准件（由 skill/deploy/ 原样拷贝进交付包，agent 严禁修改）；服务差异全走 deploy.env：
#   端口：PORT / CONTAINER_PORT + EXTRA_PORTS（"宿主端口:容器端口"，空格分隔多项）
#   挂载：BASE_DIR 及其下 DATA_DIR / CONF_DIR + EXTRA_VOLUMES（"宿主路径:容器路径[:ro]"，空格分隔多项）
#   配置透传：ENV_PASS_PREFIXES（默认 "DB_ REDIS_ ES_"）前缀的键自动注入容器
#   其余 docker run 选项：EXTRA_RUN_OPTS 兜底
# 约定：宿主机挂载根统一 /data/<服务名>/{data,conf}；BIND_ADDR 默认 0.0.0.0（部署即可通过 IP 访问）；
#       基础服务（数据库/nginx……）不进镜像，配置键自动透传进容器；域名访问靠内网 DNS 指到本机 IP。
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
[ -f deploy.env ] || { echo "缺少 deploy.env" >&2; exit 1; }
. ./deploy.env
: "${SERVICE_NAME:?deploy.env 缺 SERVICE_NAME}"
: "${IMAGE:?deploy.env 缺 IMAGE}"
: "${CONTAINER_NAME:?deploy.env 缺 CONTAINER_NAME}"
NET="${NET:-$SERVICE_NAME-net}"
BIND_ADDR="${BIND_ADDR:-0.0.0.0}"              # 0.0.0.0 = 全网卡（默认）；仅本机访问改 127.0.0.1
BASE_DIR="${BASE_DIR:-/data/$SERVICE_NAME}"    # 宿主机挂载根统一 /data/<服务名>，勿散落 /opt、$PWD
DATA_DIR="${DATA_DIR:-$BASE_DIR/data}"
CONF_DIR="${CONF_DIR:-$BASE_DIR/conf}"
CONTAINER_DATA_DIR="${CONTAINER_DATA_DIR:-/data}"
CONTAINER_CONF_DIR="${CONTAINER_CONF_DIR:-/etc/service}"
PORT="${PORT:-8080}"
CONTAINER_PORT="${CONTAINER_PORT:-$PORT}"

# 结构化差异键（deploy.env，空格分隔；值里不要带空格/引号）
EXTRA_PORT_OPTS=""
for p in ${EXTRA_PORTS:-}; do EXTRA_PORT_OPTS="$EXTRA_PORT_OPTS -p $p"; done
EXTRA_VOLUME_OPTS=""
for v in ${EXTRA_VOLUMES:-}; do EXTRA_VOLUME_OPTS="$EXTRA_VOLUME_OPTS -v $v"; done

echo "== 准备目录与网络（挂载：$DATA_DIR → ${CONTAINER_DATA_DIR}，$CONF_DIR → ${CONTAINER_CONF_DIR}）"
mkdir -p "$DATA_DIR" "$CONF_DIR" || { echo "✗ 建挂载目录失败：/data 需提前建好且当前用户可写（一般 root 执行）" >&2; exit 1; }
docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET" >/dev/null

# 外部服务配置透传：deploy.env 里 ENV_PASS_PREFIXES 前缀列表（默认 DB_ REDIS_ ES_）的键自动注入容器
# （基础服务不进镜像，只走配置。REMOTE_* 等不在前缀列表里的键不会被透传——远程部署密码不进容器）
ENV_PASS_PREFIXES="${ENV_PASS_PREFIXES:-DB_ REDIS_ ES_}"
GREP_PATTERN=""
for p in $ENV_PASS_PREFIXES; do
  GREP_PATTERN="${GREP_PATTERN}|^${p}[A-Za-z0-9_]*="
done
ENV_FILE=""
ENV_KEYS=$(grep -E "${GREP_PATTERN#|}" deploy.env 2>/dev/null | sed -E 's/=.*//' || true)
if [ -n "$ENV_KEYS" ]; then
  ENV_FILE=$(mktemp) || { echo "✗ 建临时 env 文件失败（外部服务配置透传不了）" >&2; exit 1; }
  for k in $ENV_KEYS; do
    eval "v=\${$k:-}"
    if [ -n "$v" ]; then printf '%s=%s\n' "$k" "$v" >> "$ENV_FILE"; fi
  done
fi
trap 'if [ -n "$ENV_FILE" ]; then rm -f "$ENV_FILE"; fi' EXIT
ENV_OPTS=""
if [ -s "$ENV_FILE" ]; then ENV_OPTS="--env-file $ENV_FILE"; fi

echo "== 起容器 ${CONTAINER_NAME}（镜像 ${IMAGE}，监听 ${BIND_ADDR}:${PORT}）"
docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
# shellcheck disable=SC2086
docker run -d --name "$CONTAINER_NAME" --network "$NET" --restart unless-stopped ${EXTRA_RUN_OPTS:-} \
  $ENV_OPTS \
  -p "$BIND_ADDR:$PORT:$CONTAINER_PORT" \
  $EXTRA_PORT_OPTS \
  -v "$DATA_DIR:$CONTAINER_DATA_DIR" \
  -v "$CONF_DIR:$CONTAINER_CONF_DIR:ro" \
  $EXTRA_VOLUME_OPTS \
  "$IMAGE" >/dev/null

# ---- 1. 容器内探活（进程活着） ----
if [ -n "${HEALTHCHECK_CMD:-}" ]; then
  printf "等待服务就绪（容器内探活）"
  i=0
  while [ $i -lt 60 ]; do
    if docker exec "$CONTAINER_NAME" sh -c "$HEALTHCHECK_CMD" >/dev/null 2>&1; then
      echo; echo "✓ 进程就绪（容器内探活通过）"; break
    fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>/dev/null)" != "true" ]; then
      echo; docker logs --tail 30 "$CONTAINER_NAME"; exit 1
    fi
    printf "."; sleep 2; i=$((i+1))
  done
  if [ $i -ge 60 ]; then
    echo; echo "✗ 2 分钟未就绪，最近日志："; docker logs --tail 30 "$CONTAINER_NAME"; exit 1
  fi
else
  echo "（deploy.env 没配 HEALTHCHECK_CMD，跳过容器内探活）"
fi

# ---- 2. 宿主机外部探活（IP:端口 真的连得上；任意 HTTP 响应即视为可达） ----
PROBE_ADDR="$BIND_ADDR"
if [ "$PROBE_ADDR" = "0.0.0.0" ]; then PROBE_ADDR=127.0.0.1; fi
HEALTHCHECK_URL="${HEALTHCHECK_URL:-http://$PROBE_ADDR:$PORT/}"
PROBE=none
if command -v curl >/dev/null 2>&1; then
  PROBE=curl
elif command -v wget >/dev/null 2>&1; then
  PROBE=wget
fi
if [ "$PROBE" != none ]; then
  printf "外部探活（${HEALTHCHECK_URL}）"
  ok=0; i=0
  while [ $i -lt 15 ]; do
    if [ "$PROBE" = curl ]; then
      if curl -s -o /dev/null --max-time 3 "$HEALTHCHECK_URL"; then ok=1; fi
    else
      if wget -q -O /dev/null -T 3 "$HEALTHCHECK_URL"; then ok=1; fi
    fi
    if [ "$ok" = 1 ]; then break; fi
    printf "."; sleep 2; i=$((i+1))
  done
  echo
  if [ "$ok" != 1 ]; then
    echo "✗ 外部探测 30 秒未通过：容器活着但 $HEALTHCHECK_URL 连不上。查 BIND_ADDR/PORT/CONTAINER_PORT/防火墙"
    docker logs --tail 30 "$CONTAINER_NAME"
    exit 1
  fi
  echo "✓ 外部可达：${HEALTHCHECK_URL}（任意 HTTP 响应即算可达；要校验业务健康请把 HEALTHCHECK_URL 配成 /healthz）"
else
  echo "（宿主机没有 curl/wget，跳过外部探活；请手动验证 ${HEALTHCHECK_URL}）"
fi

# ---- 3. 打印访问信息（IP 清单 + 域名指引） ----
echo "== 访问信息（容器：${CONTAINER_NAME}，端口：${PORT}）"
if [ "$BIND_ADDR" = "127.0.0.1" ]; then
  echo "⚠ BIND_ADDR=127.0.0.1：仅宿主机本机可访问，跨机器请改 0.0.0.0 或内网网卡 IP"
fi
IPS=$(hostname -I 2>/dev/null || true)
if [ -z "$IPS" ]; then
  IPS=$(ip -4 -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | grep -v '^127\.' || true)
fi
if [ -n "$IPS" ]; then
  for ip in $IPS; do
    echo "  http://$ip:$PORT"
  done
else
  echo "  （未能自动获取本机 IP，请用 ip addr 查看；访问地址：http://<宿主机IP>:${PORT}）"
fi
echo "域名访问：把域名在内网 DNS 或 /etc/hosts 指到上面任一 IP 即可（DNS 属内网设施）"
