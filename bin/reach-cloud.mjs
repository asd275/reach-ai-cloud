#!/opt/nodejs/22/bin/node
/**
 * reach-ai-cloud 薄 CLI。零依赖。
 *
 * 设计要点：容器里没有 systemd、没有 cron，开机自启给不出来。
 * 所以这里承担「用时自动拉活」——每次调用先探 /health，不通就跑 deploy/start.sh，
 * 轮询到就绪再发真正的请求。容器重启后第一次调用即可恢复，不需要任何启动钩子。
 *
 * 用法：
 *   node bin/reach-cloud.mjs health
 *   node bin/reach-cloud.mjs api GET /api/portal/teacher/me/projects
 *   node bin/reach-cloud.mjs api POST /api/path '{"a":1}'
 *   node bin/reach-cloud.mjs dom text h1
 *   node bin/reach-cloud.mjs dom count button
 *   node bin/reach-cloud.mjs up /abs/file.png /api/teacher/quiz/formulas/recognize image/png
 *   node bin/reach-cloud.mjs down '/api/teacher/media/presign-download?objectKey=x' /abs/out.pdf
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BASE = process.env.CLOUD_BASE || 'http://127.0.0.1:8787';
const TOKEN = process.env.CLOUD_TOKEN || '';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function headers(extra = {}) {
  const h = { 'Content-Type': 'application/json', ...extra };
  if (TOKEN) h['x-cloud-token'] = TOKEN;
  return h;
}

async function probe(timeoutMs = 4000) {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    const r = await fetch(`${BASE}/health`, { headers: headers(), signal: ac.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

async function ensureUp() {
  const now = await probe();
  if (now && now.ok) return now;

  const startSh = path.join(ROOT, 'deploy', 'start.sh');
  if (!fs.existsSync(startSh)) throw new Error('服务未启动，且找不到 deploy/start.sh');
  process.stderr.write('服务未响应，正在拉起…\n');
  try { execFileSync('/bin/bash', [startSh], { stdio: 'inherit' }); } catch (e) { /* 可能已有实例，继续探测 */ }

  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    await sleep(3000);
    const h = await probe();
    if (h && h.ok) return h;
    process.stderr.write('.');
  }
  throw new Error('拉起超时（120s），请查 runtime/logs/server.log');
}

async function call(toolName, payload) {
  await ensureUp();
  const r = await fetch(`${BASE}/tool/${toolName}`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(payload)
  });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { httpStatus: r.status, data };
}

function out(obj) { process.stdout.write(JSON.stringify(obj, null, 2) + '\n'); }
function die(msg) { process.stderr.write('错误: ' + msg + '\n'); process.exit(1); }

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '-h' || cmd === '--help') {
    process.stdout.write(`reach-ai-cloud CLI

  health                                   服务与三环状态
  whoami                                   现在是哪个老师、哪个机构（判定靠 ID）
  pin                                      把当前身份钉住，防止重启后登成别人
  api <GET|POST> <path> [jsonBody]         页面内同源请求
  dom <op> <selector> [value] [index]      DOM 操作（text/texts/html/attr/click/clickText/fill/count）
  up <localPath> <endpoint> [contentType]  上传本地文件到平台
  down <presignPath|url> <sink>            下载平台文件落盘

环境变量：CLOUD_BASE（默认 ${BASE}）、CLOUD_TOKEN
`);
    return;
  }

  if (cmd === 'health') {
    const h = await ensureUp();
    return out(h);
  }

  if (cmd === 'whoami') {
    await ensureUp();
    const r = await fetch(`${BASE}/tool/whoami`, { headers: headers() });
    return out(await r.json());
  }

  // 把当前登录身份钉进 config/config.json，之后重启若登录的不是这个人就会强制重登
  if (cmd === 'pin') {
    await ensureUp();
    const r = await fetch(`${BASE}/tool/whoami`, { headers: headers() });
    const j = await r.json();
    if (!j.ok || !j.identity) die('读不到当前身份，先看 whoami');
    const p = path.join(ROOT, 'config', 'config.json');
    const cfg = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
    cfg.expect = {
      teacherId: j.identity.teacherId || '',
      organizationId: j.identity.organizationId || '',
      // 名字是 teacherId 之外唯一的旁证：平台若改了 ID 字段口径，靠名字能立刻看出错位
      teacherName: j.identity.teacherName || ''
    };
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    return out({
      ok: true, pinned: cfg.expect, orgName: j.identity.orgName,
      source: j.source, confidence: j.confidence,
      hint: j.confidence === 'low'
        ? '注意：当前身份来自低置信度兜底（无自建课程），建议先在该账号下建一门课再 pin'
        : '重启服务后生效'
    });
  }

  // 机构：org list / org switch <机构名或workspaceId>
  if (cmd === 'org') {
    await ensureUp();
    const sub = rest[0] || 'list';
    const body = sub === 'switch' ? { op: 'switch', target: rest.slice(1).join(' ') } : { op: 'list' };
    const r = await fetch(`${BASE}/tool/org`, {
      method: 'POST',
      headers: { ...headers(), 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    return out(await r.json());
  }

  // 显式换账号：不传参数=用配置里的账号重登一遍（刷新会话）；传了就换人并默认钉住
  if (cmd === 'relogin') {
    await ensureUp();
    const body = {};
    if (rest[0]) body.user = rest[0];
    if (rest[1]) body.pass = rest[1];
    const r = await fetch(`${BASE}/tool/relogin`, {
      method: 'POST',
      headers: { ...headers(), 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    return out(await r.json());
  }

  if (cmd === 'api') {
    const [method = 'GET', p, bodyStr] = rest;
    if (!p) die('缺少 path');
    const payload = { path: p, method: method.toUpperCase() };
    if (bodyStr) {
      try { payload.body = JSON.parse(bodyStr); } catch { payload.body = bodyStr; }
    }
    const r = await call('api', payload);
    return out({ httpStatus: r.httpStatus, ...r.data });
  }

  if (cmd === 'dom') {
    const [op, selector, value, index] = rest;
    if (!op || !selector) die('需要 op 和 selector');
    const r = await call('dom', { op, selector, value, index: index !== undefined ? Number(index) : 0 });
    return out({ httpStatus: r.httpStatus, ...r.data });
  }

  if (cmd === 'up') {
    const [localPath, endpoint, contentType] = rest;
    if (!localPath || !endpoint) die('需要 localPath 和 endpoint');
    const r = await call('upload', { localPath, endpoint, contentType });
    return out({ httpStatus: r.httpStatus, ...r.data });
  }

  if (cmd === 'down') {
    const [src, sink] = rest;
    if (!src || !sink) die('需要 远端路径/URL 和 落盘路径');
    const payload = src.startsWith('http') ? { url: src, sink } : { presignPath: src, sink };
    const r = await call('download', payload);
    return out({ httpStatus: r.httpStatus, ...r.data });
  }

  die('未知命令: ' + cmd + '（用 help 看用法）');
}

main().catch(e => die(e.message));
