import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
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
export async function ensureChrome(cfg) {
  if (await portOpen(cfg.chromePort)) {
    return { started: false, port: cfg.chromePort };
  }

  if (!fs.existsSync(cfg.chromeBin)) {
    throw new Error('找不到 chromium: ' + cfg.chromeBin);
  }
  fs.mkdirSync(cfg.profileDir, { recursive: true });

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
