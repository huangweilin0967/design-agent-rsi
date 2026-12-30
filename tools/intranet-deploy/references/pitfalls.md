# 失败案例（增量沉淀）

真实踩过的坑按「现象 → 根因 → 解法 → 防线」记录；新坑解决后追加一条，能写进 `check_dockerfile.py` 的写进检查器。**防线位置规则**：防线只落外网侧（检查器 / 模板 / 出包脚本 / 本文档），**绝不把防线写进 deploy 标准件**（`deploy/intranet-load-build.sh` / `deploy/intranet-start.sh` / `deploy/run.js`，整目录冻结，见 SKILL.md 硬约束 13）。

## 1. 内网 build 报 node_modules 原生模块载入失败

- 现象：内网构建/运行时报 `Error: was compiled against a different Node.js version` 或 `.node` 文件加载失败。
- 根因：在外网 Mac 宿主机 `npm install` 后把 `node_modules` COPY 进镜像——原生模块是 darwin/arm64 的。
- 解法：删掉宿主 `node_modules`，依赖安装全部放进 Dockerfile 构建过程（容器内、amd64）。
- 防线：模板已约定「node_modules 必须容器内装」；审查 Dockerfile 有无 `COPY node_modules`。

## 2. 内网构建卡在拉 frontend 镜像

- 现象：`docker build` 报无法拉取 `docker/dockerfile:1`。
- 根因：Dockerfile 第一行 `# syntax=docker/dockerfile:1`，BuildKit 会从 Docker Hub 拉 frontend。
- 解法：删掉该行用默认语法；heredoc 也因此禁用。
- 防线：检查器对 `# syntax=` 和 `<<` 直接报错。

## 3. 内网跑不起来，镜像架构是 arm64

- 现象：内网 `docker run` 报 `exec format error`。
- 根因：Apple Silicon 上没加 `--platform linux/amd64` 构建，导出了 arm64 镜像。
- 解法：出包机固定加 `--platform linux/amd64` 重建。
- 防线：导出脚本硬校验 `Architecture=amd64`，不是就失败。

## 4. node:22 的镜像内网起不来 / 拉不到

- 现象：高于 node:20 / python:3.13 的基础镜像在内网不可用。
- 根因：内网仓库只到 nodejs20、python3.13。
- 解法：基础镜像降到上限及以下（node:20-alpine / python:3.13-slim）。
- 防线：检查器解析 FROM tag 做版本上限校验。

## 5. pip download 下来的 wheel 内网装不上

- 现象：内网 `pip install --no-index` 报平台不匹配。
- 根因：Mac 上裸跑 `pip download`，下到的是 macOS 的 wheel。
- 解法：进 `--platform linux/amd64` 的容器里下载，或 `--platform manylinux2014_x86_64 --only-binary=:all:`。
- 防线：python 模板已写明；审查 wheels/ 来源。

## 6. sh 脚本 set -e 下 `[ 条件 ] && 命令` 静默退出

- 现象：bundle 脚本跑到一半无声退出，产物残缺（deploy.env 只写了一半、README 没生成），退出码还被管道吞了。
- 根因：`set -e` 下 `[ -n "$X" ] && echo ...` 在条件为假时整句返回非零，脚本直接退出。
- 解法：这类写法一律 `if [ ... ]; then ...; fi` + `return 0`，或 `[ ... ] && ... || true`。
- 防线：本 skill 的脚本已全部改写；写新脚本时照这个规矩来。

## 7. 渲染出来的配置文件被 source 时把值当命令执行

- 现象：`deploy.env` 里 `HEALTHCHECK_CMD=node -e "..."` 一行，内网 `source deploy.env` 报 `node: command not found`（或真的执行了）。
- 根因：值里有空格/引号，渲染时裸写，source 按命令解析。
- 解法：渲染函数对值做单引号包裹 + 内部单引号转义（`sq()`）。
- 防线：bundle-build-external.sh 已内置；生成任何要被 source 的文件都走这个套路。

## 8. 双引号字符串里 `$变量` 后紧跟全角标点（（、，、。、）），值被吞

- 现象：`echo "组装 $OUT_DIR（模式：$MODE）"` 输出里 `dist`、`single` 全没了，标点变乱码（`组装 ��交付模式：��`）。
- 根因：全角标点是 >0x7F 的多字节字符，bash/sh 把它当变量名字符的一部分，`$OUT_DIR（` 解析成一个不存在的变量 → 空值 + 脏字节。bash 与 sh 都中招。
- 解法：变量后可能跟全角字符的地方一律 `${VAR}` 写法：`echo "组装 ${OUT_DIR}（模式：${MODE}）"`。
- 防线：本 skill 的脚本已全量改为 `${VAR}`；写新脚本时凡 `$VAR` 后不是 ASCII（空格/标点/引号结尾）都加花括号。自查命令：
  `perl -ne 'print if /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7f]/' 脚本.sh`

## 9. zip / SFTP 传输后脚本执行位丢失

- 现象：内网解压交付包后 `./intranet-start.sh` 报 `Permission denied`。
- 根因：zip 与 SFTP 都不保留 unix 执行位；Windows 中转再传 Linux 后 +x 全丢。
- 解法：所有调用统一 `sh ./xxx.sh` 形式（`sh ./intranet-load-build.sh` / `sh ./intranet-start.sh` / run.js 远程命令同此），不依赖执行位。
- 防线：deploy 标准件回显、包内 README、全部文档只出现 `sh ./` 调用；新写的示例严禁 `./xxx.sh` 直接执行。

## 10. 内网 Windows 机器无法非交互远程部署

- 现象：内网 Windows 无 docker；系统自带 ssh/scp 不支持命令行传密码，scp 一次 + ssh 执行一次 = 交互输两次密码，「一键」不成立。
- 根因：OpenSSH 出于安全故意不提供 -pw 类参数；内网还不一定让装 PuTTY/配密钥。
- 解法：deploy 标准件预置纯 JS 的 ssh2 依赖树（外网 `npm install --omit=dev --omit=optional` 装进 `deploy/node_modules/`，随包原样拷贝），`node run.js` 用密码认证 + SFTP 逐文件上传 + 远程执行，日志实时回显；Windows 唯一前提是 Node.js ≥ 14，零安装零联网。
- 防线：出包脚本硬校验 `deploy/node_modules/ssh2` 缺失即出包失败；约束表有 Windows 运维机前提行。

## 11. Dockerfile 里的 USER 指令让容器不符合内网运维规范

- 现象：内网运维/监控平台按 root 容器纳管，容器以非 root 用户运行不符合规范（采集不到、巡检报异常）。
- 根因：Dockerfile 写了 `USER node` / `USER nobody`，镜像 config 带非 root 用户；两段模式下 `Dockerfile.deps` 里的 USER 也会随镜像 config 继承进最终镜像。
- 解法：删除 USER 指令，容器以默认 root 运行。
- 防线：检查器对 USER 指令直接报错（硬约束 14）；出包脚本对 `Dockerfile.deps` 同样 grep 查 USER（两段模式）。

## 12. 前端直连后端绝对地址 / 接口路径散落，内网 nginx 要配一串路由

- 现象：服务挂到内网域名时，nginx 得为 `/api`、`/health`、`/user`……逐条配 location，或者前端写死 `http://IP:PORT/xxx` 直连、后端端口被迫全部暴露。
- 根因：前端调用没走统一路径前缀，URL 形态与部署拓扑耦合；每加一个接口就要动一次 nginx 配置。
- 解法：前端所有后端调用统一走**同源相对路径** `/<API_PREFIX>/xxx`（默认=服务名）；后端路由无前缀挂载 + 重定向用相对路径；内网 nginx 只需一条剥前缀路由 `location /<前缀>/ { proxy_pass http://<后端IP:PORT>/; }`（尾部斜杠勿省）。
- 防线：硬约束 15 + 模板要点（dev server 代理剥前缀，同 `/signIn` 模式）+ 出包脚本把 `apiPrefix` 写进 manifest/README 并打印 nginx 配置样例；人工核对前端代码无写死后端地址。

