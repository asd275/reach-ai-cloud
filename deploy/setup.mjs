#!/usr/bin/env node
/**
 * 一键部署脚本：node deploy/setup.mjs
 *
 * 目标形态 —— 另一个豆包拿到本仓库链接，clone 后跑这一条命令就能用。
 *
 * 设计原则（用户硬命令）：
 *   本仓库与 AI 桥仓库是两个独立项目，代码绝不合并。
 *   这里只做「并置」：把 AI 桥 clone 到 client/reach-ai-bridge/，
 *   当作外部依赖放旁边，本仓库不复制它任何一行源码。
 *
 * 做完这几件事：
 *   1. 检查 node / chromium / xvfb
 *   2. 拉取业务层到 client/reach-ai-bridge（不存在才拉，不覆盖已有改动）
 *   3. 生成 config/config.json（账号密码可从环境变量或交互输入）
 *   4. 启动服务并自检
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT_DIR = path.join(ROOT, 'client');
const BRIDGE_DIR = path.join(CLIENT_DIR, 'reach-ai-bridge');
const BRIDGE_REPO = process.env.BRIDGE_REPO || 'https://github.com/asd275/reach-ai-bridge.git';
const CFG = path.join(ROOT, 'config', 'config.json');

const step = (n, t) => console.log(`\n[${n}/5] ${t}`);
const ok = (m) => console.log('   ✓ ' + m);
const warn = (m) => console.log('   ! ' + m);
const run = (cmd, args, opt = {}) => spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opt });

// ---------- 1. 环境依赖 ----------
step(1, '检查运行环境');
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 20) {
  console.error(`   ✗ Node ${process.versions.node} 太旧，需要 >= 20`);
  process.exit(1);
}
ok(`Node ${process.versions.node}`);

const has = (bin) => spawnSync('which', [bin]).status === 0;
for (const bin of ['chromium', 'chromium-browser', 'google-chrome']) {
  if (has(bin)) { ok(`浏览器 ${bin}`); break; }
}
if (!has('Xvfb')) warn('没找到 Xvfb —— 无头机器上需要它撑住浏览器窗口（apt install xvfb）');
else ok('Xvfb');

// ---------- 2. 拉业务层（并置，不合并） ----------
step(2, '准备业务层（AI 桥，独立仓库，放在 client/ 旁边）');
fs.mkdirSync(CLIENT_DIR, { recursive: true });
if (fs.existsSync(path.join(BRIDGE_DIR, 'pipeline', 'platform-client.js'))) {
  ok('已存在，跳过拉取（不覆盖你本地的改动）');
} else {
  const r = run('git', ['clone', '--depth', '1', BRIDGE_REPO, BRIDGE_DIR]);
  if (r.status !== 0) {
    console.error('   ✗ 拉取失败。可手动执行：');
    console.error(`     git clone ${BRIDGE_REPO} client/reach-ai-bridge`);
    process.exit(1);
  }
  ok('业务层就位：client/reach-ai-bridge/pipeline/platform-client.js');
}
console.log('   · 边界说明：业务层是本仓库的外部依赖，两边代码互不合并。');
console.log('   · 业务层通过 REACH_BRIDGE 环境变量指向本服务，无需改它一行代码。');

// ---------- 3. 账号配置 ----------
step(3, '写入教师端账号配置');
fs.mkdirSync(path.dirname(CFG), { recursive: true });
let user = process.env.REACH_USER;
let pass = process.env.REACH_PASS;
if (fs.existsSync(CFG)) {
  ok('config/config.json 已存在，保留不动');
} else {
  if (!user || !pass) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    user = user || (await rl.question('   教师账号：')).trim();
    pass = pass || (await rl.question('   密码：')).trim();
    await rl.close();
  }
  fs.writeFileSync(CFG, JSON.stringify({ username: user, password: pass }, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(CFG, 0o600);
  ok('已写入（权限 600）。该文件已在 .gitignore 内，不会入库。');
}

// ---------- 4. 启动 ----------
step(4, '启动服务（浏览器常驻 + 自动登录）');
const up = run('bash', [path.join(ROOT, 'deploy', 'start.sh')]);
if (up.status !== 0) warn('启动脚本返回非 0，稍后看日志：runtime/server.log');
await new Promise((r) => setTimeout(r, 30000));

// ---------- 5. 自检 ----------
step(5, '自检');
const smoke = run('node', [path.join(ROOT, 'test', 'smoke.mjs')]);
if (smoke.status === 0) ok('契约自检通过');
else warn('自检未全绿，运行 node bin/reach-cloud.mjs health 看详情');

console.log(`
────────────────────────────────────────
部署完成。接下来给豆包接上：

1) 业务层调用（推荐，能力全）
   export REACH_BRIDGE=http://127.0.0.1:8787
   export REACH_CACHE=/tmp/reach-cache
   node -e "require('./client/reach-ai-bridge/pipeline/platform-client.js').projects().then(console.log)"

2) 薄 CLI（排错用）
   node bin/reach-cloud.mjs health
   node bin/reach-cloud.mjs api /api/portal/teacher/me/projects

3) 技能说明见 skills/reach-cloud/SKILL.md
────────────────────────────────────────`);
