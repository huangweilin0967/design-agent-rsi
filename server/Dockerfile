# 最终镜像：FROM 内网仓库已有的基础镜像（版本上限 node ≤ 20），内网可独立构建（单段模式，零 tar）。
# 不执行 apk/apt-get，不 curl/wget；npm 源只走单变量 $NPM_REGISTRY（ARG 默认留空，值由 deploy.env 传入）。
# 禁 USER 指令（硬约束 14：内网运维规范要求容器以 root 运行）。
ARG NODE_IMAGE=node:20-alpine
ARG NPM_REGISTRY=
FROM ${NODE_IMAGE}
ARG NPM_REGISTRY
WORKDIR /app
ENV NODE_ENV=production \
    PORT=5190
COPY package.json package-lock.json ./
RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
 && npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY schema ./schema
COPY sql ./sql
COPY scripts ./scripts
COPY seed ./seed
# 源文件可能带 0600 权限（交付 tar 保留原权限），统一放开可读（容器以 root 运行，无需 chown）
RUN chmod -R a+rX /app
EXPOSE 5190
CMD ["node", "src/index.js"]
