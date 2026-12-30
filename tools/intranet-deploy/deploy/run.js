#!/usr/bin/env node
'use strict';

/**
 * intranet-deploy 统一部署入口（deploy 标准件：由 skill/deploy/ 原样拷贝进交付包，agent 严禁修改）。
 *
 * 用法（在交付包的 deploy/ 目录里执行）：
 *   node run.js            自动判断系统：Windows → 远程部署；Mac/Linux → 本地部署
 *   node run.js --remote   强制远程（读 deploy.env 的 REMOTE_*，ssh 到远端 Linux 执行）
 *   node run.js --local    强制本地（本机直接 docker build + run）
 *
 * 远程模式（内网 Windows 无 docker 的场景）：
 *   1. 读同目录 deploy.env：REMOTE_HOST / REMOTE_USER / REMOTE_PASSWORD / REMOTE_PORT / REMOTE_DIR
 *   2. ssh2 密码认证连远端 Linux，SFTP 递归上传包根（排除 node_modules/，服务器只跑 sh 脚本）
 *   3. 远端执行 sh ./intranet-load-build.sh && sh ./intranet-start.sh，日志实时回显
 *   远端服务器只需有 docker + sshd（允许密码认证）；本机需装有 Node.js >= 14，
 *   ssh2 依赖已预置在 deploy/node_modules（内网零安装、零联网）。
 * 本地模式（Mac/Linux，本机需有 docker）：依次执行同目录两个内网脚本。
 */

var fs = require('fs');
var path = require('path');
var spawnSync = require('child_process').spawnSync;

var HERE = __dirname;
var ENV_FILE = path.join(HERE, 'deploy.env');

var NODE_MAJOR = parseInt(process.versions.node.split('.')[0], 10) || 0;
if (NODE_MAJOR < 14) {
  console.error('✗ 需要 Node.js >= 14（当前 ' + process.versions.node + '）');
  process.exit(1);
}
if (process.platform === 'win32') {
  // Windows 控制台默认 GBK，切到 UTF-8 避免中文乱码（失败不影响功能）
  try { spawnSync('cmd.exe', ['/c', 'chcp', '65001'], { stdio: 'ignore' }); } catch (e) {}
}

function readEnv(file) {
  if (!fs.existsSync(file)) {
    console.error('✗ 缺少 deploy.env（应与 run.js 同目录，交付包自带）');
    process.exit(1);
  }
  var env = {};
  var lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line.charAt(0) === '#') continue;
    var eq = line.indexOf('=');
    if (eq <= 0) continue;
    var key = line.slice(0, eq).trim();
    var value = line.slice(eq + 1).trim();
    if (value.length >= 2 &&
        ((value.charAt(0) === '"' && value.charAt(value.length - 1) === '"') ||
         (value.charAt(0) === "'" && value.charAt(value.length - 1) === "'"))) {
      value = value.slice(1, -1); // 去掉成对引号（deploy.env 由出包脚本渲染时包裹）
    }
    env[key] = value;
  }
  return env;
}

var ENV = readEnv(ENV_FILE);

function wantFlag(name) { return process.argv.indexOf('--' + name) !== -1; }
var remote = wantFlag('remote') || (!wantFlag('local') && process.platform === 'win32');

function shq(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

function fmtBytes(n) {
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

function localDeploy() {
  var probe = spawnSync('docker', ['--version'], { stdio: 'ignore' });
  if (probe.error || probe.status !== 0) {
    console.error('✗ 本机没有可用的 docker。Windows 机器请用远程部署：node run.js --remote（deploy.env 填 REMOTE_*）');
    process.exit(1);
  }
  var scripts = ['intranet-load-build.sh', 'intranet-start.sh'];
  for (var i = 0; i < scripts.length; i++) {
    console.log('\n== 执行 ' + scripts[i]);
    var r = spawnSync('sh', [path.join(HERE, scripts[i])], { stdio: 'inherit' });
    if (r.error) { console.error('✗ 无法启动 sh：' + r.error.message); process.exit(1); }
    if (r.status !== 0) { console.error('✗ ' + scripts[i] + ' 失败（退出码 ' + r.status + '）'); process.exit(r.status || 1); }
  }
  console.log('\n✓ 部署完成（访问地址见上方输出）。');
}

function collectFiles(root, rel, out) {
  var abs = rel ? path.join(root, rel) : root;
  var names = fs.readdirSync(abs);
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    if (name === '.DS_Store' || name === 'Thumbs.db') continue;
    if (name === 'node_modules' && !rel) continue; // 排除 ssh2 依赖树：服务器端只跑 sh 脚本
    var r = rel ? rel + path.sep + name : name;
    var st = fs.statSync(path.join(root, r));
    if (st.isDirectory()) collectFiles(root, r, out);
    else out.push({ rel: r, size: st.size });
  }
}

function mkdirp(sftp, dir, cb) {
  var parts = dir.split('/').filter(function (p) { return !!p; });
  (function next(i) {
    if (i >= parts.length) return cb(null);
    var cur = parts.slice(0, i + 1).join('/');
    if (dir.charAt(0) === '/') cur = '/' + cur;
    sftp.mkdir(cur, function () { next(i + 1); }); // 已存在等错误忽略：后续上传会暴露真问题
  })(0);
}

function uploadTree(conn, remoteRoot, done) {
  conn.sftp(function (err, sftp) {
    if (err) return done(err);
    var files = [];
    collectFiles(HERE, '', files);
    files.sort(function (a, b) { return a.rel < b.rel ? -1 : (a.rel > b.rel ? 1 : 0); });
    var count = 0;
    var bytes = 0;
    console.log('== 上传交付包到 ' + remoteRoot + '（排除 node_modules/）…');
    mkdirp(sftp, remoteRoot, function () {
      (function next(i) {
        if (i >= files.length) return done(null, count, bytes);
        var f = files[i];
        var remote = remoteRoot + '/' + f.rel.split(path.sep).join('/');
        var parent = remote.slice(0, remote.lastIndexOf('/'));
        mkdirp(sftp, parent, function () {
          if (f.size > 1048576) console.log('  上传 ' + f.rel + '（' + fmtBytes(f.size) + '）…');
          sftp.fastPut(path.join(HERE, f.rel), remote, function (err) {
            if (err) return done(new Error(f.rel + '：' + err.message));
            count++;
            bytes += f.size;
            next(i + 1);
          });
        });
      })(0);
    });
  });
}

function remoteDeploy() {
  var host = ENV.REMOTE_HOST || '';
  var user = ENV.REMOTE_USER || 'root';
  var password = ENV.REMOTE_PASSWORD || '';
  var port = parseInt(ENV.REMOTE_PORT || '22', 10) || 22;
  var dir = ENV.REMOTE_DIR || ('/data/' + (ENV.SERVICE_NAME || 'service') + '/docker-src');
  if (!host || !password) {
    console.error('✗ deploy.env 缺 REMOTE_HOST / REMOTE_PASSWORD（内网侧填写后再运行远程部署）');
    process.exit(1);
  }
  var Client;
  try { Client = require('ssh2').Client; }
  catch (e) {
    console.error('✗ 加载 ssh2 失败（deploy/node_modules 不完整？）：' + e.message);
    process.exit(1);
  }
  console.log('== 连接 ' + user + '@' + host + ':' + port + ' …');
  var conn = new Client();
  conn.on('error', function (err) { console.error('✗ SSH 连接失败：' + err.message); process.exit(1); });
  conn.on('ready', function () {
    uploadTree(conn, dir, function (err, count, bytes) {
      if (err) { console.error('✗ 上传失败：' + err.message); conn.end(); process.exit(1); }
      console.log('== 上传完成（' + count + ' 个文件，' + fmtBytes(bytes) + '）。远程构建并启动 …');
      var cmd = 'cd ' + shq(dir) + ' && sh ./intranet-load-build.sh && sh ./intranet-start.sh';
      conn.exec(cmd, function (err, stream) {
        if (err) { console.error('✗ 远程执行失败：' + err.message); conn.end(); process.exit(1); }
        stream.on('data', function (d) { process.stdout.write(d); });
        stream.stderr.on('data', function (d) { process.stderr.write(d); });
        stream.on('close', function (code) {
          conn.end();
          if (code !== 0) {
            console.error('\n✗ 远程部署失败（退出码 ' + code + '），排查见上方日志。');
            process.exit(code || 1);
          }
          console.log('\n✓ 远程部署完成。访问地址：http://' + host + ':' + (ENV.PORT || '8080') +
            '（端口见 deploy.env；连不上查 BIND_ADDR / 防火墙）');
        });
      });
    });
  });
  conn.connect({ host: host, port: port, username: user, password: password, readyTimeout: 30000 });
}

if (remote) remoteDeploy();
else localDeploy();
