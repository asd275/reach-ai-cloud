#!/usr/bin/env node
/**
 * 一键部署：node deploy/setup.mjs
 *
 * 目标形态 —— 另一个豆包拿到本仓库链接，clone 后跑这一条命令就能用。
 *
 * 本项目是**自包含**的：业务层（202 个业务函数）与技能说明都在本仓库里，
 * 不需要再 clone 任何其他仓库，不依赖任何人的电脑，不依赖 Chrome 扩展。
 *
 * 五步：查环境 → 确认自带业务层 → 配账号 → 启动 → 自检
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIZ = path.join(ROOT, 'src', 'biz', 'platform-client.cjs');
const CFG = path.join(ROOT, 'config', 'config.json');

const step = (n, t) => console.log(`\n[${n}/5] ${t}`);
const ok = (m) => console.log('   ✓ ' + m);
const warn = (m) => console.log('   ! ' + m);
const run = (cmd, args, opt = {}) => spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opt });

// ---------- 1. 环境 ----------
step(1, '检查运行环境');
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 20) {
  console.error(`   ✗ Node ${process.versions.node} 太旧，需要 >= 20`);
  process.exit(1);
}
ok(`Node ${process.versions.node}`);

const has = (bin) => spawnSync('which', [bin]).status === 0;
const browsers = ['chromium', 'chromium-browser', 'google-chrome'];
const found = browsers.filter(has);
if (found.length) ok(`浏览器 ${found[0]}`);
else warn('没找到 Chromium —— 需安装（apt install chromium-browser）');

if (!has('Xvfb')) warn('没找到 Xvfb —— 无头机器上需要它撑住浏览器（apt install xvfb）');
else ok('Xvfb');

// ---------- 2. 自带业务层 ----------
step(2, '确认自带业务层');
if (!fs.existsSync(BIZ)) {
  console.error('   ✗ 缺少 ' + path.relative(ROOT, BIZ) + '，仓库不完整，请重新 clone');
  process.exit(1);
}
const bizSize = Math.round(fs.statSync(BIZ).size / 1024);
ok(`业务层就位（${bizSize} KB，202 个业务函数）`);
console.log('   · 它用 .cjs 扩展名：本仓库 package.json 是 type=module，');
console.log('     业务层是 CommonJS，不强制 .cjs 会导出成空对象（踩过这个坑）。');
console.log('   · 默认连 http://127.0.0.1:8787，与本服务一致，无需配置。');

const skillFile = path.join(ROOT, 'skills', 'reach-academy', 'SKILL.md');
if (fs.existsSync(skillFile)) ok('技能说明就位（skills/reach-academy，9 份参考文档）');
else warn('技能说明缺失，不影响服务，但豆包会缺少用法指引');

// ---------- 3. 账号 ----------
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
  ok('已写入（权限 600）。该文件在 .gitignore 内，不会入库。');
}

// ---------- 4. 启动 ----------
step(4, '启动服务（浏览器常驻 + 自动登录）');
const up = run('bash', [path.join(ROOT, 'deploy', 'start.sh')]);
if (up.status !== 0) warn('启动脚本返回非 0，看日志 runtime/logs/server.log');
await new Promise((r) => setTimeout(r, 30000));

// ---------- 5. 自检 ----------
step(5, '自检');
const smoke = run('node', [path.join(ROOT, 'test', 'smoke.mjs')]);
if (smoke.status === 0) ok('契约自检通过');
else warn('自检未全绿，运行 node bin/reach-cloud.mjs health 看详情');

console.log(`
────────────────────────────────────────
部署完成。给豆包接上：

业务层（推荐，202 个函数全在这里）
  node -e "require('./src/biz/platform-client.cjs').projects().then(console.log)"

薄 CLI（排错）
  node bin/reach-cloud.mjs health
  node bin/reach-cloud.mjs api /api/portal/teacher/me/projects

技能说明
  skills/reach-cloud/SKILL.md     本服务的入口与硬规矩
  skills/reach-academy/SKILL.md   业务层怎么用来干活（9 份参考文档）

装到豆包技能目录（可选）
  cp -r skills/reach-cloud ~/.doubao/agent_mode/workspace/.user_skills/
────────────────────────────────────────`);
