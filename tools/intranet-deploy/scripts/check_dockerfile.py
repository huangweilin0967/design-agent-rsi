#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""检查「内网可离线构建」的 Dockerfile（最终镜像用的那份，不是 Dockerfile.deps）。

用法：
  python3 check_dockerfile.py -f <Dockerfile> -c bundle.env [--allow-from img1,img2]

退出码：0 = 全绿；1 = 有违规。所有违规都带修法建议。
另查：USER 指令禁止（内网运维规范要求容器以 root 运行；Dockerfile.deps 由出包脚本单独 grep）。
配置文件读这些键（KEY=VALUE，# 是注释）：
  NPM_REGISTRY=...        内网 npm 源（单个；随 bundle.env 渲染进 deploy.env，不做字面量放行）
  PIP_INDEX_URL=...       内网 pypi 源（单个；同上）
  ALLOW_FROM=...          额外允许的 FROM 镜像（逗号分隔，精确名）
  FROM_PREFIX_ALLOW=...   内网仓库前缀（如 registry.intra/）
  DENY_FROM=...           追加 FROM 黑名单（默认已内置 mysql/nginx/redis 等基础服务镜像）
  NODE_CAP=20 / PYTHON_CAP=3.13   基础镜像版本上限

源地址的传递方式（唯一方式：单变量——禁字面量、禁多源白名单、禁 ENV 烤值、ARG 默认值必须留空）：
  npm：  ARG NPM_REGISTRY + RUN 里 `npm config set registry "$NPM_REGISTRY"` 或 `--registry="$NPM_REGISTRY"`
  pip：  ARG PIP_INDEX_URL + `pip install --index-url "${PIP_INDEX_URL}"`
  检查器确认 Dockerfile 声明了对应 ARG，值由 intranet-load-build.sh 从 deploy.env 传入（外网阶段用 bundle.env 校验拼写）。
"""
import argparse
import json
import re
import sys

# ---- RUN 里出现即违规（联网命令） ----
FORBIDDEN = [
    (r'\bapk(?:-tools)?\s+(?:add|update|upgrade)\b', 'apk 安装/更新系统包'),
    (r'\bapt(?:-get)?\s+(?:update|install|upgrade|full-upgrade)\b', 'apt 安装/更新系统包'),
    (r'\byum\s+(?:install|update|upgrade)\b', 'yum 安装系统包'),
    (r'\bdnf\s+(?:install|update|upgrade)\b', 'dnf 安装系统包'),
    (r'\bmicrodnf\s+install\b', 'microdnf 安装系统包'),
    (r'\bcurl\b', 'curl（联网下载）'),
    (r'\bwget\b', 'wget（联网下载）'),
    (r'\bgit\s+(?:clone|fetch|pull|ls-remote)\b', 'git 联网操作'),
    (r'\bscp\b|\bsftp\b|\bssh\b', 'ssh/scp 远程操作'),
    (r'\bgo\s+(?:get|install)\b|\bgo\s+mod\s+(?:download|tidy)\b', 'go 拉取依赖'),
    (r'\bcargo\s+(?:install|fetch)\b', 'cargo 拉取依赖'),
    (r'\b(?:mvn|maven)\b', 'maven 拉取依赖'),
    (r'\bgradle\b', 'gradle 拉取依赖'),
    (r'\bgem\s+install\b', 'gem 安装包'),
    (r'\bpip3?\s+download\b', 'pip download（应在外网做，烤进依赖镜像）'),
    (r'\bnpm\s+(?:cache\s+(?:clean|verify)|\s*pack\b)', 'npm 联网操作'),
    (r'\b(?:yarn|pnpm)\s+(?:cache\s+clean|\s*pack\b)', 'yarn/pnpm 联网操作'),
]
NPM_INSTALL = r'\b(?:npm\s+(?:ci|install|update)|yarn(?:\s+(?:install|add))|pnpm\s+(?:install|add|update))\b'
PIP_INSTALL = r'\bpip3?\s+install\b'

# ---- FROM 黑名单：外部基础服务镜像不允许做服务镜像基础（一律配置连接，数据库是 MySQL 5.7）----
DENY_FROM_DEFAULT = [
    'mysql', 'mariadb', 'percona',
    'postgres', 'postgresql',
    'mongodb', 'mongo', 'cassandra', 'neo4j', 'influxdb', 'clickhouse',
    'redis', 'valkey', 'memcached',
    'nginx', 'httpd', 'apache', 'traefik', 'haproxy',
    'kafka', 'cp-kafka', 'rabbitmq', 'activemq',
    'elasticsearch', 'opensearch',
    'etcd', 'zookeeper', 'consul', 'nacos',
    'minio',
]


def load_config(path):
    cfg = {}
    if not path:
        return cfg
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            k, v = line.split('=', 1)
            cfg[k.strip()] = v.strip().strip('"\'')
    return cfg


def split_list(s):
    return [x.strip() for x in s.split(',') if x.strip()] if s else []


def parse_dockerfile(path):
    """返回 [(instr, args, lineno)]；处理反斜杠续行，跳过注释行。"""
    out, buf, start = [], [], None
    with open(path, encoding='utf-8') as f:
        for i, raw in enumerate(f, 1):
            line = raw.rstrip('\n')
            s = line.lstrip()
            if not s or s.startswith('#'):
                continue
            if start is None:
                start = i
            if line.rstrip().endswith('\\'):
                buf.append(line.rstrip()[:-1])
                continue
            buf.append(line)
            text = ''.join(buf).strip()
            m = re.match(r'(\S+)\s+(.*)', text, re.S)
            if m:
                out.append((m.group(1).upper(), m.group(2).strip(), start))
            buf, start = [], None
    if buf:
        text = ''.join(buf).strip()
        m = re.match(r'(\S+)\s+(.*)', text, re.S)
        if m:
            out.append((m.group(1).upper(), m.group(2).strip(), start))
    return out


def parse_version(tag):
    """'20-alpine'→(20,)；'3.13.1-slim'→(3,13,1)；无数字前缀返回 None。"""
    m = re.match(r'^v?(\d+(?:\.\d+)*)', tag)
    return tuple(int(x) for x in m.group(1).split('.')) if m else None


def ver_ok(tag, cap):
    v, c = parse_version(tag), parse_version(cap)
    return v is not None and c is not None and v <= c


def token_allows(t, vars_ok):
    """源参数放行：必须是指向已声明 ARG 的变量。字面量 URL 一律违规——源只走单变量（NPM_REGISTRY / PIP_INDEX_URL）。"""
    t = t.strip('\'",;')
    return t.startswith('$') and t.lstrip('$').strip('{}') in vars_ok


def check_from(refs, arg_defaults, allow, prefixes, caps, deny, errors):
    for raw, ln in refs:
        ref = raw
        for k, v in arg_defaults.items():
            if v is not None:
                ref = ref.replace('${%s}' % k, v).replace('$%s' % k, v)
        img = ref.split()[0] if ref.split() else ref
        if img.upper() == 'SCRATCH':
            continue
        if '@sha256:' in img:
            errors.append('L%d: FROM %s 用了 digest，请用明确 tag（内网无法按 digest 拉取校验）' % (ln, img))
            continue
        if '${' in img or img.startswith('$'):
            errors.append('L%d: FROM %s 里还有未解析的变量（ARG 没给默认值），检查器无法确认版本' % (ln, img))
            continue
        # 基础服务黑名单：按镜像名的路径段精确匹配（mysql、registry.intra/mysql、bitnami/kafka 都命中）
        parts = [p.split(':')[0].lower() for p in img.split('/') if p]
        if any(p in deny for p in parts):
            errors.append('L%d: FROM %s —— 外部基础服务镜像（数据库/nginx/redis 等）不允许做服务镜像基础、不进交付包。'
                          '基础服务由内网独立部署，通过 deploy.env 配置连接（DB_* 等自动透传进容器）；数据库版本是 MySQL 5.7' % (ln, img))
            continue
        if '/' not in img and ':' in img:
            base, tag = img.rsplit(':', 1)
        elif '/' not in img:
            base, tag = img, None
        else:
            tail = img.rsplit('/', 1)[1]
            base, tag = (tail.rsplit(':', 1) if ':' in tail else (tail, None))
        full = '%s:%s' % (base, tag) if tag else base
        if img in allow or full in allow:
            continue
        if any(img.startswith(p) for p in prefixes):
            continue
        if tag is None:
            errors.append('L%d: FROM %s 没有 tag（= latest，不可控）。加明确 tag，如 %s:1.0' % (ln, img, base))
            continue
        cap = caps.get(base)
        if cap is not None:
            if not ver_ok(tag, cap):
                errors.append('L%d: FROM %s 版本超上限：内网只支持 %s ≤ %s，请降版本（如 node:20-alpine / python:3.13-slim）'
                               % (ln, img, base, cap))
        else:
            errors.append('L%d: FROM %s 不在白名单。放行：bundle.env 的 ALLOW_FROM 加上它（内网仓库前缀加 FROM_PREFIX_ALLOW）；'
                          'node/python 系会自动按版本上限校验' % (ln, img))


def check_run(cmd, errors, ln, npm_vars, pip_vars):
    for pat, why in FORBIDDEN:
        if re.search(pat, cmd):
            errors.append('L%d: RUN 里出现 %s —— 联网操作只能放 Dockerfile.deps（外网构建的依赖镜像），或 COPY 文件进来' % (ln, why))
    if '<<' in cmd:
        errors.append('L%d: RUN 用了 heredoc，依赖 dockerfile frontend 1.4+（内网拉不到），改成普通写法' % ln)
    if re.search(NPM_INSTALL, cmd):
        m = re.search(r'--registry(?:=|\s)(\S+)', cmd) or \
            re.search(r'npm\s+config\s+set\s+registry\s+(\S+)', cmd)
        if not (re.search(r'(?:^|[\s;])--offline\b', cmd) or (m and token_allows(m.group(1), npm_vars))):
            errors.append('L%d: %s 需要联网。修法：Dockerfile 声明 ARG NPM_REGISTRY（默认值留空），RUN 里 '
                          '`npm config set registry "$NPM_REGISTRY"`（或 --registry="$NPM_REGISTRY"，禁写字面量源）；'
                          '值由 deploy.env 传入；或把依赖烤进镜像后用 --offline' % (ln, re.search(NPM_INSTALL, cmd).group(0)))
    if re.search(PIP_INSTALL, cmd):
        m = re.search(r'(?:--index-url|-i)(?:=|\s)(\S+)', cmd)
        if not (re.search(r'(?:^|[\s;])--no-index\b', cmd) or (m and token_allows(m.group(1), pip_vars))):
            errors.append('L%d: pip install 需要联网。修法：Dockerfile 声明 ARG PIP_INDEX_URL（默认值留空），加 '
                          '--index-url "${PIP_INDEX_URL}"（禁写字面量源）；或 wheel 烤进镜像后 --no-index' % ln)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('-f', '--file', required=True, help='待检查的 Dockerfile')
    ap.add_argument('-c', '--config', help='bundle.env / deploy.env（KEY=VALUE）')
    ap.add_argument('--allow-from', default='', help='额外放行的 FROM 镜像，逗号分隔')
    args = ap.parse_args()
    cfg = load_config(args.config)
    allow = set(split_list(cfg.get('ALLOW_FROM', '')) + split_list(args.allow_from))
    prefixes = split_list(cfg.get('FROM_PREFIX_ALLOW', ''))
    caps = {'node': cfg.get('NODE_CAP', '20'), 'python': cfg.get('PYTHON_CAP', '3.13')}
    deny = set(DENY_FROM_DEFAULT) | {x.lower() for x in split_list(cfg.get('DENY_FROM', ''))}

    # 第一遍：收集 ARG（默认值 + 名字）；源只认 ARG 声明的变量（ENV 烤源地址、ARG 带非空默认值都违规）
    instrs = parse_dockerfile(args.file)
    arg_defaults, arg_names = {}, set()
    npm_vars, pip_vars = set(), set()
    warns = []
    errors = []
    for instr, text, ln in instrs:
        if instr == 'ARG':
            for m in re.finditer(r'([A-Za-z_][A-Za-z0-9_]*)(?:=([^\s]+))?', text):
                arg_names.add(m.group(1))
                if m.group(2) is not None:
                    arg_defaults[m.group(1)] = m.group(2).strip('\'"')
                    if m.group(1) == 'NPM_REGISTRY' and arg_defaults[m.group(1)]:
                        errors.append('L%d: ARG NPM_REGISTRY 带非空默认值（%s）——源只走单变量、值由 deploy.env 传入，默认值留空：ARG NPM_REGISTRY='
                                       % (ln, arg_defaults[m.group(1)]))
                    if m.group(1) == 'PIP_INDEX_URL' and arg_defaults[m.group(1)]:
                        errors.append('L%d: ARG PIP_INDEX_URL 带非空默认值（%s）——源只走单变量、值由 deploy.env 传入，默认值留空：ARG PIP_INDEX_URL='
                                       % (ln, arg_defaults[m.group(1)]))
        elif instr == 'ENV':
            m = re.search(r'\bNPM(?:_CONFIG)?_REGISTRY[=\s]+(\S+)', text)
            if m:
                errors.append('L%d: ENV 把 npm 源烤进镜像（%s）——源只走 ARG NPM_REGISTRY 变量（值由 deploy.env 传入），删掉这行' % (ln, m.group(1)))
            m = re.search(r'\bPIP_INDEX_URL[=\s]+(\S+)', text)
            if m:
                errors.append('L%d: ENV 把 pypi 源烤进镜像（%s）——源只走 ARG PIP_INDEX_URL 变量（值由 deploy.env 传入），删掉这行' % (ln, m.group(1)))
            if re.match(r'(?:HTTPS?_PROXY|https_proxy|http_proxy)[=\s]', text):
                warns.append('L%d: ENV 设了代理——内网构建用不到公网代理，确认是内网地址' % ln)
    # ARG 声明的源变量放行（值由 intranet-load-build.sh 从 deploy.env 传入）
    npm_vars |= ({'NPM_REGISTRY'} if 'NPM_REGISTRY' in arg_names else set())
    pip_vars |= ({'PIP_INDEX_URL'} if 'PIP_INDEX_URL' in arg_names else set())

    # 第二遍：RUN / USER / ADD / FROM
    froms = []
    for instr, text, ln in instrs:
        if instr == 'FROM':
            first = re.sub(r'^--platform=\S+\s+', '', text)
            froms.append((first.split()[0] if first.split() else first, ln))
        elif instr == 'USER':
            errors.append('L%d: USER 指令禁止——内网运维规范要求容器以 root 运行，删除该行' % ln)
        elif instr == 'RUN':
            t = text.strip()
            if t.startswith('['):
                try:
                    check_run(' '.join(json.loads(t)), errors, ln, npm_vars, pip_vars)
                except ValueError:
                    errors.append('L%d: RUN 的 JSON 形式解析失败' % ln)
            else:
                check_run(t, errors, ln, npm_vars, pip_vars)
        elif instr == 'ADD':
            first = text.split()[0] if text.split() else ''
            if first.startswith(('http://', 'https://', 'git@', 'ssh://')):
                errors.append('L%d: ADD 了远程地址 %s —— 改成 COPY 本地文件（联网拉取只许在外网依赖镜像里）' % (ln, first))
    # FROM 在 ARG 收集完之后统一查（ARG 默认值可解析）
    check_from(froms, arg_defaults, allow, prefixes, caps, deny, errors)

    # # syntax= 指令会在构建时从 Docker Hub 拉 frontend 镜像（parse_dockerfile 跳过了注释，单独读原文）
    with open(args.file, encoding='utf-8') as f:
        for i, line in enumerate(f, 1):
            if line.startswith('# syntax='):
                errors.append('L%d: # syntax= 指令会在构建时从 Docker Hub 拉 frontend 镜像，内网拉不到。删掉，用默认语法' % i)
            if line.strip() and not line.lstrip().startswith('#'):
                break

    print('检查 %s' % args.file)
    if npm_vars or pip_vars:
        print('  源走单变量（值由 deploy.env 传入）：%s' % ', '.join(sorted(npm_vars | pip_vars)))
    print('  版本上限：node ≤ %s，python ≤ %s' % (caps['node'], caps['python']))
    extra_deny = [x for x in split_list(cfg.get('DENY_FROM', ''))]
    print('  FROM 黑名单（基础服务镜像，须配置连接）：内置 %d 个%s' % (len(deny), '，追加：' + ', '.join(extra_deny) if extra_deny else ''))
    for w in warns:
        print('警告：%s' % w)
    if errors:
        for e in errors:
            print('✗ %s' % e)
        print('共 %d 项违规，修完再出包' % len(errors))
        sys.exit(1)
    print('✓ 全绿：零联网命令，源走单变量，无 USER 指令，FROM 白名单与版本上限通过')


if __name__ == '__main__':
    main()
