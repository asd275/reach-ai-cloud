import { CDP } from './cdp.mjs';
import { newPage, closePage, findPage, listTargets, sleep } from './browser.mjs';
import { readIdentity, matchIdentity } from './whoami.mjs';

const isTeacherUrl = (u) => /^https:\/\/teacher\.reachacademy\.cn\//.test(u || '');
const isSignInUrl = (u) => /auth\/sign-in/.test(u || '');

/** 新开一个标签页并挂上 CDP */
export async function attachPage(port, url) {
  const t = await newPage(port, url);
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.call('Page.enable');
  await cdp.call('Runtime.enable');
  return { cdp, targetId: t.id, url: t.url };
}

/** 把已有页面导航到某地址并等它稳定 */
export async function navigate(page, url, { waitMs = 6000 } = {}) {
  await page.cdp.call('Page.navigate', { url });
  await sleep(waitMs);
  return page.cdp.evaluate('location.href');
}

/**
 * 探测会话是否有效：在 teacher 域页面里打一次轻量只读接口。
 * 判定：200 = 有效；401 = 过期；其它 = 待定（可能路径错/网络问题，要区分开）
 */
export async function probeSession(page, cfg) {
  const raw = await page.cdp.evaluate(`(async () => {
    try {
      const r = await fetch(${JSON.stringify(cfg.sessionProbePath)}, { credentials: 'include' });
      const txt = await r.text();
      let parsed = null;
      try { parsed = JSON.parse(txt); } catch { /* 非 JSON 说明被重定向到页面了 */ }
      return JSON.stringify({ status: r.status, isJson: !!parsed, head: txt.slice(0, 200) });
    } catch (e) { return JSON.stringify({ throw: String(e && e.message) }); }
  })()`);
  let out;
  try { out = JSON.parse(raw); } catch { return { ok: false, reason: 'probe 返回不可解析', raw }; }

  if (out.status === 200 && out.isJson) return { ok: true, status: 200 };
  if (out.status === 401) return { ok: false, reason: 'session_expired', status: 401, head: out.head };
  if (out.status === 404) return { ok: false, reason: 'path_not_found（路径写错了，不是会话问题）', status: 404 };
  return { ok: false, reason: 'unexpected', status: out.status, head: out.head, raw: out.throw };
}

/** 关闭所有登录页残留，避免互相干扰 */
async function closeAllSignInPages(port) {
  const targets = await listTargets(port);
  for (const t of targets) {
    if (t.type === 'page' && isSignInUrl(t.url)) await closePage(port, t.id);
  }
}

/**
 * 强制登出：清 cookie + 清本站本地存储，再落回登录页。
 * 用 CDP 清，不杀进程、不删 profile —— 比重启 Chromium 快一个量级，也不会丢别的东西。
 */
async function forceSignOut(page, cfg) {
  await page.cdp.call('Network.enable').catch(() => {});
  await page.cdp.call('Network.clearBrowserCookies').catch(() => {});
  await page.cdp.call('Storage.clearDataForOrigin', {
    origin: cfg.baseUrl.replace(/\/$/, ''),
    storageTypes: 'local_storage,session_storage'
  }).catch(() => {});
  await navigate(page, cfg.signInUrl, { waitMs: 5000 });
  await sleep(1500);
}

/**
 * 显式换账号（relogin）。
 *
 * 为什么必须有这个入口：原先「换账号」只能改 config.json 再重启进程 —— 而 doLogin 判断
 * 「已登录且身份与期望一致」就直接复用，期望还是旧人，于是重启后照样是上一个老师。
 * 用户以为换了，实际没换，这就是「假成功」。
 *
 * 所以这里把动作做明确：先无条件强制登出（清 cookie + 清存储），再走一次真登录，
 * 用传入的凭证（没传就用配置里的），返回登录前后两份身份供调用方核对。
 */
export async function relogin(port, cfg, opts = {}) {
  const c = { ...cfg };
  if (opts.username) c.username = opts.username;
  if (opts.password) c.password = opts.password;
  if (!c.username || !c.password) throw new Error('换账号需要账号和密码');

  const before = await readIdentitySafe(port, cfg);
  const page = await attachPage(port, c.signInUrl);
  await sleep(1200);
  await forceSignOut(page, c);
  const r = await doLogin(port, c);
  if (!r || !r.ok) return { ok: false, reason: (r && r.reason) || 'login_failed', before, page: r && r.page };
  const after = r.identity || await readIdentitySafe(port, c);
  return { ok: true, before, after, username: c.username, page: r.page };
}

async function readIdentitySafe(port, cfg) {
  try {
    const page = await attachPage(port, cfg.teacherHome);
    await sleep(600);
    return await readIdentity(page);
  } catch (e) {
    return { ok: false, reason: String(e && e.message || e) };
  }
}

/** 执行登录：填表 → 勾协议 → 提交 → 等跳转。
 * 表单是 React 受控组件，必须用原生 setter + 派发 input/change 事件。
 */
export async function doLogin(port, cfg) {
  if (!cfg.username || !cfg.password) {
    throw new Error('缺少账号或密码：请设置 REACH_USER / REACH_PWD，或写 config/config.json');
  }
  await closeAllSignInPages(port);

  const page = await attachPage(port, cfg.signInUrl);
  await sleep(6500);

  let startUrl = await page.cdp.evaluate('location.href');
  if (!isSignInUrl(startUrl)) {
    // 已经有人登录着，但他是不是「我们期望的人」必须先问清楚，不能默认是
    const id = await readIdentity(page);
    const m = matchIdentity(id, cfg.expected || {});
    if (m.ok) {
      await navigate(page, cfg.teacherHome, { waitMs: 6000 });
      return { ok: true, alreadyLoggedIn: true, identity: id, url: await page.cdp.evaluate('location.href'), page };
    }
    // 身份不符 → 强制登出后重新登录（原先只判断「不是登录页就算完成」，会把上一个老师当成自己）
    console.warn('[session] 当前登录身份与期望不符，强制登出重登：' + m.diffs.join('；'));
    await forceSignOut(page, cfg);
    startUrl = await page.cdp.evaluate('location.href');
    if (!isSignInUrl(startUrl)) {
      return { ok: false, reason: 'sign_out_failed', url: startUrl, identity: id, page };
    }
  }

  // 切教师端
  await page.cdp.evaluate(`(() => {
    const els = [...document.querySelectorAll('button,[role=tab],[role=button],a')];
    const hit = els.find(e => (e.innerText || '').trim() === '教师端');
    if (hit) { hit.click(); return 'clicked'; }
    return 'no-tab';
  })()`);
  await sleep(1500);

  // 填表
  const filled = await page.cdp.evaluate(`(() => {
    const set = (el, v) => {
      const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      s.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const u = document.querySelector('input[name=username]');
    const p = document.querySelector('input[name=password]');
    const a = document.querySelector('input[name=agreement]');
    if (!u || !p) return 'missing-input';
    set(u, ${JSON.stringify(cfg.username)});
    set(p, ${JSON.stringify(cfg.password)});
    if (a && !a.checked) a.click();
    return 'ok';
  })()`);
  if (filled !== 'ok') throw new Error('登录表单填写失败: ' + filled);
  await sleep(600);

  const submitted = await page.cdp.evaluate(`(() => {
    const btns = [...document.querySelectorAll('button')];
    const b = btns.find(e => (e.innerText || '').trim() === '登录') || btns.find(e => e.type === 'submit');
    if (!b) return 'no-submit';
    b.click();
    return 'clicked';
  })()`);
  if (submitted !== 'clicked') throw new Error('找不到登录按钮');

  // 等跳转
  let landed = '';
  for (let i = 0; i < 30; i++) {
    await sleep(1200);
    landed = await page.cdp.evaluate('location.href');
    if (!isSignInUrl(landed)) break;
  }

  // 页面可能还没渲染出 body，读取要空值保护，否则会让整个登录流程误判为失败
  const bodyHint = await page.cdp.evaluate('(document.body ? document.body.innerText : "").replace(/\\s+/g, " ").slice(0, 200)').catch(() => '');

  if (isSignInUrl(landed)) {
    // 登录页会明确说原因，别笼统报「卡住」——否则老师改了密码，AI 只会说不清所以然地失败。
    // 实测文案：The username or password was not accepted. Attempts remaining: 4.
    const low = (bodyHint || '').toLowerCase();
    const badCred = /not accepted|incorrect|invalid credentials|attempts remaining/.test(low);
    if (badCred) {
      const m = (bodyHint || '').match(/Attempts remaining:\s*(\d+)/i);
      return {
        ok: false,
        reason: 'bad_credentials',
        attemptsRemaining: m ? Number(m[1]) : null,
        url: landed,
        hint: bodyHint,
        page
      };
    }
    return { ok: false, reason: 'login_stuck', url: landed, hint: bodyHint, page };
  }

  // 落在 portal 首页不算完，必须进 teacher 域
  if (!isTeacherUrl(landed)) {
    await navigate(page, cfg.teacherHome, { waitMs: 6000 });
    landed = await page.cdp.evaluate('location.href');
  }

  // 登录完立刻回读身份：登成功不等于登对了人，这个值要跟着结果一起返回
  const identity = isTeacherUrl(landed) ? await readIdentity(page) : null;
  return { ok: isTeacherUrl(landed), url: landed, hint: bodyHint, identity, page };
}

/** 复用页面之前先确认「还是不是那个人」；未配置期望身份或刚查过（TTL 内）就跳过 */
async function verifyIdentity(page, cfg, state, ttlMs = 30000) {
  // 只有「人」的判据才值得为它强制登出。仅钉了机构时不该据此把人踢下线（切机构是合法操作）
  const hasExpect = cfg.expected && (cfg.expected.teacherId || cfg.expected.teacherName);
  if (!hasExpect) return true;
  if (state.identityCheckedAt && Date.now() - state.identityCheckedAt < ttlMs) return true;
  const id = await readIdentity(page);
  const m = matchIdentity(id, cfg.expected);
  state.identityCheckedAt = Date.now();
  state.identity = id;
  if (m.ok) return true;
  console.warn('[session] 复用页面时发现身份不符，强制登出：' + m.diffs.join('；'));
  await forceSignOut(page, cfg);
  return false;
}

/**
 * 保证有一个可用的教师端工作页。
 * 返回 { page, session }；页面复用，避免每次请求都新开标签页。
 */
export async function ensureWorkingPage(state, cfg) {
  // 已有工作页且 CDP 还在，先探活
  if (state.page && state.page.cdp && !state.page.cdp.closed) {
    try {
      const url = await state.page.cdp.evaluate('location.href');
      if (isTeacherUrl(url)) {
        const probe = await probeSession(state.page, cfg);
        if (probe.ok) {
          if (await verifyIdentity(state.page, cfg, state)) {
            return { page: state.page, session: probe, reused: true };
          }
        }
        if (probe.reason === 'path_not_found（路径写错了，不是会话问题）') {
          return { page: state.page, session: probe, reused: true, warn: probe.reason };
        }
        // 会话死了，走重登
      }
    } catch { /* 页面已失效，往下走重建 */ }
  }

  // 找现成的 teacher 页
  const existing = await findPage(cfg.chromePort, isTeacherUrl);
  if (existing) {
    const cdp = new CDP(existing.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');
    const page = { cdp, targetId: existing.id };
    const probe = await probeSession(page, cfg);
    if (probe.ok && await verifyIdentity(page, cfg, state)) {
      state.page = page; return { page, session: probe, reused: true, adopted: true };
    }
    // 不行就重登
  }

  // 重登冷却，避免把账号撞锁
  const now = Date.now();
  if (state.lastLoginAt && now - state.lastLoginAt < cfg.reloginCooldownMs) {
    throw new Error(`会话不可用，但距上次登录不足 ${Math.round(cfg.reloginCooldownMs / 1000)} 秒，冷却中`);
  }

  const login = await doLogin(cfg.chromePort, cfg);
  state.lastLoginAt = Date.now();
  if (!login.ok) {
    throw new Error('自动登录失败: ' + (login.reason || 'unknown') + ' | ' + (login.hint || ''));
  }
  state.page = login.page;
  state.identity = login.identity || null;
  const probe = await probeSession(login.page, cfg);
  return { page: login.page, session: probe, relogged: true, url: login.url, identity: state.identity };
}
