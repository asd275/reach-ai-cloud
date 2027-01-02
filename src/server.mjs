import http from 'node:http';
import { config, ensureDirs, persistAccount } from './config.mjs';
import { ensureBrowser, portOpen, listTargets } from './browser.mjs';
import { ensureWorkingPage, probeSession, relogin } from './session.mjs';
import { readIdentity, matchIdentity } from './whoami.mjs';
import { callApi } from './tools/api.mjs';
import { domOp } from './tools/dom.mjs';
import { orgOp } from './tools/org.mjs';
import { uploadFile, downloadFile, uploadCompat, downloadCompat } from './tools/file.mjs';

const state = { page: null, lastLoginAt: 0, startedAt: Date.now(), lastError: null };

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req, limit = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(null);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

/** 鉴权：配了 token 就校验；没配 token 时只允许本机回环访问 */
function authorized(req) {
  const fromLocal = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '');
  if (!config.token) return fromLocal;
  const given = req.headers['x-cloud-token']
    || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '')
    || new URL(req.url, 'http://x').searchParams.get('token');
  return given === config.token;
}

/** /health 要能分清是哪一环坏了，不能只说失败 */
async function buildHealth() {
  const out = {
    ok: false,
    service: 'reach-ai-cloud',
    uptimeSec: Math.round((Date.now() - state.startedAt) / 1000),
    browser: 'down',
    session: 'unknown',
    channel: 'unknown',
    auth: config.token ? 'token' : 'local-only',
    detail: {}
  };

  const chromeUp = await portOpen(config.chromePort);
  out.browser = chromeUp ? 'up' : 'down';
  if (!chromeUp) { out.detail.browser = 'CDP 端口 ' + config.chromePort + ' 无人监听，Chromium 没起来'; return out; }

  if (!state.page || !state.page.cdp || state.page.cdp.closed) {
    out.channel = 'no-page';
    out.detail.channel = '没有可用的工作页，尚未建立会话';
    return out;
  }

  try {
    const url = await state.page.cdp.evaluate('location.href');
    out.channel = 'up';
    out.detail.currentUrl = url;
    const probe = await probeSession(state.page, config);
    out.session = probe.ok ? 'valid' : 'invalid';
    out.detail.session = probe;
    // 会话有效 ≠ 登录的是对的人。这个数分开报，避免「session: valid 但实际是上一个老师」
    try {
      const id = await readIdentity(state.page);
      const m = matchIdentity(id, config.expected);
      const pinned = !!(config.expected.teacherId || config.expected.organizationId);
      out.identity = {
        teacherId: id.teacherId, teacherName: id.teacherName,
        organizationId: id.organizationId, orgName: id.orgName,
        source: id.source, confidence: id.confidence,
        scope: (id.scopeHash || '').slice(0, 8)
      };
      out.identityMatch = !pinned ? 'unpinned' : (m.ok ? 'match' : 'mismatch');
      if (!m.ok) out.detail.identity = m.diffs;
      if (m.warns && m.warns.length) out.detail.identityWarns = m.warns;
      if (!pinned) out.detail.identityHint = '未钉住期望身份，跑 bin/reach-cloud.mjs pin 可固定当前账号';
      state.identity = id;
    } catch (e) {
      out.identityMatch = 'unknown';
      out.detail.identity = String(e && e.message);
    }
    // ok 只回答「服务本身能不能用」。身份不符是另一件事，单独用 identityMatch 表达，
    // 否则调用方（CLI ensureUp、监控）会把「人不对」误判成「服务挂了」而反复拉起。
    out.ok = probe.ok && out.browser === 'up' && out.channel === 'up';
    if (out.identityMatch === 'mismatch') out.attention = 'identity_mismatch';
  } catch (e) {
    out.channel = 'down';
    out.session = 'invalid';
    out.detail.channel = String(e && e.message);
  }
  return out;
}

/** 统一取工作页；失败时把原因讲清楚 */
async function withPage(res) {
  try {
    const r = await ensureWorkingPage(state, config);
    if (!r.session.ok) {
      send(res, 503, {
        ok: false,
        error: '会话不可用',
        session: r.session,
        hint: '若是 404 且返回 HTML，说明探测路径写错，不是登录问题'
      });
      return null;
    }
    return r.page;
  } catch (e) {
    state.lastError = String(e && e.message);
    send(res, 503, { ok: false, error: '拿不到可用页面', detail: state.lastError });
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;

  try {
    if (path === '/health' && req.method === 'GET') {
      return send(res, 200, await buildHealth());
    }

    if (!authorized(req)) {
      return send(res, 401, { ok: false, error: '未授权：需要 token（x-cloud-token 头或 ?token=）' });
    }

    // 我是谁、我在哪个机构：判定靠 ID，不靠页面文字
    if (path === '/tool/whoami' && req.method === 'GET') {
      const page = await withPage(res);
      if (!page) return;
      const identity = await readIdentity(page);
      const m = matchIdentity(identity, config.expected);
      return send(res, 200, {
        ok: identity.ok,
        identity,
        expected: config.expected,
        match: m.ok,
        diffs: m.diffs,
        warns: m.warns,
        source: m.source,
        confidence: m.confidence,
        judgedBy: m.judgedBy,
        softJudgedBy: m.softJudgedBy,
        note: config.expected.teacherId || config.expected.organizationId
          ? '已钉住期望身份，重启时若登录的不是这个人会自动强制登出重登'
          : '未钉住期望身份：跑 bin/reach-cloud.mjs pin 可把当前身份固定下来'
      });
    }

    // 显式换账号：强制登出 + 用给定凭证真登录 + 默认把新身份钉住。
    // 没有这个入口时，「换人」只能改配置文件再重启，而重启时旧的 expected 会让 doLogin 直接复用旧会话。
    if (path === '/tool/relogin') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只接受 POST' });
      let body = null;
      try { body = await readBody(req); } catch (e) { return send(res, 400, { ok: false, error: String(e.message) }); }
      const user = body && body.user ? String(body.user) : '';
      const pass = body && body.pass ? String(body.pass) : '';
      const r = await relogin(config.chromePort, config, { username: user || undefined, password: pass || undefined });
      if (!r.ok) {
        const hintMap = {
          bad_credentials: '账号或密码被平台拒绝。请先确认 config/config.json 里的账号密码是否仍然有效，再重试；反复试错会耗尽平台的尝试次数（用完后要等 5 分钟）。',
          login_stuck: '填表和提交都做了，但页面一直停在登录页。常见原因：平台风控、需要人机验证，或页面改版导致表单选择器失配。',
          sign_out_failed: '清完 cookie 仍没落到登录页，无法开始重新登录。'
        };
        return send(res, 400, {
          ok: false, reason: r.reason, attemptsRemaining: r.attemptsRemaining ?? null,
          hintText: hintMap[r.reason] || null, pageHint: r.hint || null, before: r.before
        });
      }
      const after = r.after || {};
      const m = matchIdentity(after, config.expected);
      const out = {
        ok: true, username: r.username, before: r.before, after,
        previousExpected: { ...config.expected },
        matchBefore: m
      };
      // 默认把新身份钉上：换人的目的就是「以后就是这个人」，不落盘等于下次重启又回到旧人
      if (body && body.pin === false) {
        out.pinned = false;
        out.note = '未自动钉住（pin:false）：config 里的期望身份仍是上一个人，重启会再次强制重登';
      } else {
        const pinnedTo = {
          teacherId: after.teacherId || '',
          organizationId: after.organizationId || '',
          teacherName: after.teacherName || ''
        };
        persistAccount({ username: r.username, password: body && body.pass ? String(body.pass) : undefined, expect: pinnedTo });
        out.pinned = true;
        out.expect = pinnedTo;
        out.note = '已把新身份写回 config/config.json 并同步内存，重启后仍是这个人';
      }
      return send(res, 200, out);
    }

    if (path === '/tool/api') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只接受 POST' });
      const payload = await readBody(req);
      const page = await withPage(res);
      if (!page) return;
      const out = await callApi(page, payload);
      // result 是给上层业务代码用的：business 层按 { ok, result } 取值
      // 保留原有 status/data 字段，便于 CLI 与人工调试直读
      return send(res, out.ok ? 200 : 502, {
        ...out,
        result: { status: out.status, contentType: out.contentType, data: out.data }
      });
    }

    if (path === '/tool/dom') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只接受 POST' });
      const payload = await readBody(req);
      const page = await withPage(res);
      if (!page) return;
      const out = await domOp(page, payload);
      return send(res, out.ok ? 200 : 400, { ...out, result: out });
    }

    // 调试用：看当前浏览器里的标签页
    // 机构（workspace）：平台没有切机构接口，只能做成受控的 DOM 动作，并带唯一性校验与事后回读
    if (path === '/tool/org') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只接受 POST' });
      let body = null;
      try { body = await readBody(req); } catch (e) { return send(res, 400, { ok: false, error: String(e.message) }); }
      const page = await withPage(res);
      if (!page) return;
      const r = await orgOp(page, body || {});
      return send(res, r.ok ? 200 : 400, r);
    }

    if (path === '/tool/pages' && req.method === 'GET') {
      const list = await listTargets(config.chromePort);
      return send(res, 200, {
        ok: true,
        pages: list.filter((t) => t.type === 'page').map((t) => ({ id: t.id, url: t.url, title: t.title }))
      });
    }

    // 上传：两种形状按参数自动分派
    //   A) 业务层形状 { path, method, contentType, headers, bodyBase64 } —— 与 AI 桥一致
    //   B) 本地文件形状 { localPath, endpoint, fileField?, formFields?, contentType?, mode? }
    if (path === '/tool/upload') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只接受 POST' });
      const payload = await readBody(req);
      const page = await withPage(res);
      if (!page) return;
      if (payload && payload.bodyBase64) {
        const out = await uploadCompat(page, payload);
        return send(res, out.ok ? 200 : 502, out);
      }
      const out = await uploadFile(page, payload);
      return send(res, out.ok ? 200 : 502, out);
    }

    // 下载：两种形状按参数自动分派
    //   A) 业务层形状 { path, method, body?, sink } —— 页面内发请求，响应落盘（大响应专用）
    //   B) 直链形状 { presignPath 或 url, sink } —— 预签名在页面取，字节由服务端下载
    if (path === '/tool/download') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: '只接受 POST' });
      const payload = await readBody(req);
      const page = await withPage(res);
      if (!page) return;
      if (payload && payload.path) {
        const out = await downloadCompat(page, payload);
        return send(res, out.ok ? 200 : 502, out);
      }
      const out = await downloadFile(page, payload);
      return send(res, 200, out);
    }

    return send(res, 404, { ok: false, error: '未知入口: ' + path, routes: ['GET /health', 'POST /tool/api', 'POST /tool/dom', 'POST /tool/upload', 'POST /tool/download', 'GET /tool/pages'] });
  } catch (e) {
    return send(res, 500, { ok: false, error: String(e && e.message) });
  }
});

async function boot() {
  ensureDirs();
  try {
    const r = await ensureBrowser(config);
    console.log('[boot] 浏览器就绪', JSON.stringify({ xvfb: r.xvfb.started, chrome: r.chrome.started }));
  } catch (e) {
    console.error('[boot] 浏览器启动失败:', e.message);
  }

  // 会话失败不阻塞服务启动：服务先起来，/health 会报清楚哪一环坏了
  try {
    const r = await ensureWorkingPage(state, config);
    console.log('[boot] 会话', r.session.ok ? 'valid' : 'invalid', r.relogged ? '(已自动登录)' : '');
  } catch (e) {
    console.error('[boot] 会话建立失败:', e.message);
  }

  server.listen(config.port, config.host, () => {
    console.log(`[boot] reach-ai-cloud 监听 http://${config.host}:${config.port}`);
    console.log(`[boot] 鉴权模式: ${config.token ? 'token' : '仅本机回环'}`);
    if (!config.token && config.host !== '127.0.0.1') {
      console.error('[boot] 严重警告：监听非回环地址却没配 token，等于把教师账号全权限裸奔');
    }
  });
}

process.on('SIGTERM', () => { console.log('[exit] SIGTERM'); process.exit(0); });
process.on('SIGINT', () => { console.log('[exit] SIGINT'); process.exit(0); });

boot();
