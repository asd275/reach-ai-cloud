import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/** 端口是否已被监听 */
export function portOpen(port, host = '127.0.0.1', timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch { /* ignore */ }
      resolve(v);
    };
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    setTimeout(() => done(false), timeoutMs);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Xvfb 是否真的活着：不能只看 socket 文件，进程死掉后 socket 会残留 */
function xvfbAlive(display) {
  try {
    execSync(`pgrep -f "Xvfb ${display}"`, { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

/**
 * 确保 Xvfb 在跑。
 * 注意：必须 detached + unref，否则父 shell 结束会被一起清理（实测踩过）。
 */
export async function ensureXvfb({ display, screen }) {
  const num = String(display).replace(':', '');
  const sockPath = `/tmp/.X11-unix/X${num}`;

  if (xvfbAlive(display)) return { started: false, display };

  // 进程没了但 socket 还在，属于残留，必须先清掉，否则新 Xvfb 会认为显示已被占用
  try { fs.unlinkSync(sockPath); } catch { /* 不存在就算了 */ }

  const child = spawn('Xvfb', [display, '-screen', '0', screen, '-nolisten', 'tcp'], {
    detached: true,
    stdio: 'ignore'
  });
  child.unref();

  for (let i = 0; i < 40; i++) {
    await sleep(150);
    if (xvfbAlive(display)) return { started: true, display, pid: child.pid };
  }
  throw new Error(`Xvfb 启动失败（${display}，等了 6 秒进程仍不在）`);
}

/** 确保 Chromium 在跑并开放 CDP 端口 */
/**
 * 清理 Chrome 的陈旧单实例锁。
 * 为什么必须有：Chromium 用 profile 目录下的 SingletonLock / SingletonCookie /
 * SingletonSocket 三个符号链接做单实例互斥。进程被 SIGTERM 杀掉时它们不会被清理；
 * 容器或主机重建后 SingletonLock 还会指向上一个容器的主机名。新 Chromium 一见到锁就
 * 认为已有实例在跑，静默退出且不开 CDP —— 外面只会看到「CDP 端口等了 18 秒仍不可用」
 * 然后整条服务起不来。这个坑已经踩过两次，必须在启动前自动判定并清掉。
 *
 * 判定：SingletonLock 是符号链接，target 形如 "<hostname>-<pid>"。
 *   hostname 不是当前主机 → 必然过期；
 *   hostname 相同但 pid 已不存在 → 也是过期。
 * 只在 CDP 端口未监听时才调用（端口开着说明有活着的实例，不能动它的锁）。
 */
export function clearStaleSingletonLocks(profileDir) {
  const lockPath = path.join(profileDir, 'SingletonLock');
  let stale = false;
  let why = '';
  try {
    const target = fs.readlinkSync(lockPath);
    const m = String(target).match(/^(.*)-(\d+)$/);
    const host = m ? m[1] : String(target);
    const pid = m ? Number(m[2]) : NaN;
    if (host !== os.hostname()) {
      stale = true;
      why = `锁指向别的主机 ${host}（当前 ${os.hostname()}）`;
    } else if (Number.isFinite(pid)) {
      try {
        process.kill(pid, 0);
      } catch {
        stale = true;
        why = `锁指向已结束的进程 pid=${pid}`;
      }
    }
  } catch {
    // 没有锁文件，或不是可读的符号链接：都当作无需处理
    return [];
  }
  if (!stale) return [];
  const removed = [];
  for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    const p = path.join(profileDir, name);
    try {
      fs.unlinkSync(p);
      removed.push(name);
    } catch { /* 不存在就跳过 */ }
  }
  return [{ why, removed }];
}

export async function ensureChrome(cfg) {
  if (await portOpen(cfg.chromePort)) {
    return { started: false, port: cfg.chromePort };
  }

  if (!fs.existsSync(cfg.chromeBin)) {
    throw new Error('找不到 chromium: ' + cfg.chromeBin);
  }
  fs.mkdirSync(cfg.profileDir, { recursive: true });

  const cleared = clearStaleSingletonLocks(cfg.profileDir);
  if (cleared.length) {
    console.error(`[chrome] 清理陈旧单实例锁: ${cleared[0].why} → 删除 ${cleared[0].removed.join(', ')}`);
  }

  // 常驻要点：禁用后台节流，否则页面在无人交互时会被降频/挂起，导致请求变慢或超时
  const args = [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--user-data-dir=' + cfg.profileDir,
    '--remote-debugging-port=' + cfg.chromePort,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion'
  ];
  if (cfg.headless) args.push('--headless=new');
  args.push('about:blank');

  const child = spawn(cfg.chromeBin, args, {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, DISPLAY: cfg.display }
  });
  child.unref();

  for (let i = 0; i < 60; i++) {
    await sleep(300);
    if (await portOpen(cfg.chromePort)) {
      await sleep(600);
      return { started: true, port: cfg.chromePort, pid: child.pid };
    }
  }
  throw new Error(`Chromium 启动后 CDP 端口 ${cfg.chromePort} 仍不可用（等了 18 秒）`);
}

/** 取浏览器级 WebSocket 地址 */
export async function browserWs(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json/version`);
  if (!r.ok) throw new Error('取 /json/version 失败: HTTP ' + r.status);
  const v = await r.json();
  return v.webSocketDebuggerUrl;
}

/** 列出所有 target */
export async function listTargets(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!r.ok) throw new Error('取 /json/list 失败: HTTP ' + r.status);
  return r.json();
}

/** 新建标签页，返回该页的 target 信息（含 webSocketDebuggerUrl） */
export async function newPage(port, url) {
  const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!r.ok) throw new Error('新建标签页失败: HTTP ' + r.status);
  return r.json();
}

/** 关闭标签页 */
export async function closePage(port, id) {
  try { await fetch(`http://127.0.0.1:${port}/json/close/${id}`); } catch { /* 关不掉就算了 */ }
}

/** 找一个匹配域的页面；没有返回 null */
export async function findPage(port, predicate) {
  const targets = await listTargets(port);
  return targets.find((t) => t.type === 'page' && predicate(t.url || '', t)) || null;
}

export async function ensureBrowser(cfg) {
  const x = await ensureXvfb(cfg);
  const c = await ensureChrome(cfg);
  return { xvfb: x, chrome: c };
}

export { sleep };
