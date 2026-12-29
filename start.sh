#!/bin/sh
# 一键启动 UX Knowledge V2（lima VM → MySQL 容器 → 服务端 5190 → 前端 5175）
# 全程幂等：已在跑的步骤自动跳过；VM 重启后容器自动拉回。
set -e
cd "$(dirname "$0")"
export PATH="$HOME/bin:$PATH"
# 本地开发配置（不入库）：DB_PASSWORD 等；首次使用请 cp .env.example .env.local 并填写
[ -f .env.local ] && . ./.env.local
: "${DB_PASSWORD:=uxk123}"   # 未配置时回退本地 docker 容器默认密码

# ---------- 1. lima VM（Docker 宿主） ----------
if ! limactl list 2>/dev/null | grep -q 'uxk.*Running'; then
  echo "== 启动 lima VM（uxk）"
  limactl start uxk >/dev/null 2>&1
  sleep 3
fi
docker context use lima-uxk >/dev/null 2>&1 || true

# ---------- 2. MySQL 5.7 容器 ----------
if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^uxk-mysql$'; then
  if docker ps -a --format '{{.Names}}' 2>/dev/null | grep -q '^uxk-mysql$'; then
    echo "== 启动已存在的 MySQL 容器（VM 重启后）"
    docker start uxk-mysql >/dev/null
    docker update --restart unless-stopped uxk-mysql >/dev/null 2>&1 || true
  else
    echo "== 创建并启动 MySQL 5.7 容器"
    docker run -d --name uxk-mysql \
      -e MYSQL_ROOT_PASSWORD="$DB_PASSWORD" -e MYSQL_DATABASE=ux_knowledge \
      -p 127.0.0.1:3306:3306 --restart unless-stopped \
      mysql:5.7 --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci >/dev/null
  fi
  echo "== 等待 MySQL 就绪"
  for i in $(seq 1 45); do
    docker exec uxk-mysql mysqladmin ping -uroot -p"$DB_PASSWORD" --silent 2>/dev/null && break
    sleep 2
  done
  # 首次（全新容器）才建表；重启回来的容器数据还在，跳过
  if ! docker exec uxk-mysql mysql -uroot -p"$DB_PASSWORD" -e 'USE ux_knowledge; SHOW TABLES LIKE "kb_article";' 2>/dev/null | grep -q kb_article; then
    echo "== 应用建表 SQL"
    docker exec -i uxk-mysql mysql -uroot -p"$DB_PASSWORD" --default-character-set=utf8mb4 < server/sql/schema.sql 2>/dev/null
  fi
fi

# ---------- 3. 依赖 ----------
[ -d server/node_modules ] || (cd server && npm install --no-audit --no-fund)
[ -d web/node_modules ] || (cd web && npm install --no-audit --no-fund)

# ---------- 4. 服务端 :5190 ----------
[ -z "$(lsof -ti:5190 2>/dev/null)" ] || { lsof -ti:5190 | xargs kill 2>/dev/null; sleep 1; }
(cd server && DB_HOST=127.0.0.1 DB_PORT=3306 DB_NAME=ux_knowledge DB_USER=root DB_PASSWORD="$DB_PASSWORD" npm start) &
SERVER_PID=$!

# ---------- 5. 前端 :5175 ----------
(cd web && npm run dev) &
WEB_PID=$!

# ---------- 6. 首次运行导入种子 ----------
sleep 2
if ! curl -s --max-time 5 "http://127.0.0.1:5190/api/v1/articles?page_size=1" | grep -q '"total":[1-9]'; then
  echo "== 导入种子数据"
  (cd server && npm run seed) || echo "⚠ 种子导入失败，可稍后手动：cd server && npm run seed"
fi

echo
echo "== 就绪 =="
echo "  前端：  http://127.0.0.1:5175"
echo "  服务端：http://127.0.0.1:5190/api/v1/healthz"
echo
trap 'kill $SERVER_PID $WEB_PID 2>/dev/null' INT TERM
wait
