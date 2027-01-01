/**
 * 契约自检：按上层（platform-client.js）真实的调用形状去打本项目接口。
 * 上层只认 { path, method, body } 与 HTTP 状态码，这里就用这套形状验证，
 * 不引入任何来自其它项目的代码。
 *
 * 运行：node test/smoke.mjs [baseUrl]
 */
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const TOKEN = process.env.CLOUD_TOKEN || '';

let pass = 0, fail = 0;
const ok = (name, extra = '') => { pass++; console.log(`  ✅ ${name}${extra ? ' — ' + extra : ''}`); };
const no = (name, why) => { fail++; console.log(`  ❌ ${name} — ${why}`); };

function headers() {
  const h = { 'Content-Type': 'application/json' };
  if (TOKEN) h['x-cloud-token'] = TOKEN;
  return h;
}

// 与上层一致的调用形状
async function tool(name, payload) {
  const r = await fetch(`${BASE}/tool/${name}`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(payload)
  });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { httpStatus: r.status, body: data };
}

async function main() {
  console.log('reach-ai-cloud 契约自检 @ ' + BASE);

  // 1. /health 三环
  const h = await fetch(`${BASE}/health`, { headers: headers() }).then(r => r.json());
  if (h.ok && h.browser === 'up' && h.session === 'valid' && h.channel === 'up') {
    ok('/health 三环全通', `url=${h.detail && h.detail.currentUrl}`);
  } else {
    no('/health', JSON.stringify(h).slice(0, 300));
  }

  // 2. /tool/api 只读真实接口
  const projects = await tool('api', { path: '/api/portal/teacher/me/projects', method: 'GET' });
  const list = projects.body && projects.body.data && projects.body.data.data;
  if (projects.httpStatus === 200 && Array.isArray(list)) {
    ok('/tool/api 列项目', `返回 ${list.length} 条，首条=${list[0] && list[0].name}`);
  } else {
    no('/tool/api 列项目', `HTTP ${projects.httpStatus} ` + JSON.stringify(projects.body).slice(0, 200));
  }

  // 3. 路径写错时能否给出明确提示（404 + HTML 必须被识别）
  const wrong = await tool('api', { path: '/api/teacher/projects', method: 'GET' });
  const looksLike404 = (wrong.body && wrong.body.status === 404) || wrong.httpStatus === 502;
  if (looksLike404) {
    ok('错误路径被识别', '已知 /api/teacher/projects 是错路径，返回 ' + (wrong.body && wrong.body.status));
  } else {
    no('错误路径识别', JSON.stringify(wrong.body).slice(0, 200));
  }

  // 4. /tool/dom 读页面
  const h1 = await tool('dom', { op: 'text', selector: 'h1' });
  if (h1.httpStatus === 200 && h1.body && h1.body.ok) {
    ok('/tool/dom 读 h1', String(h1.body.value).slice(0, 40));
  } else {
    no('/tool/dom 读 h1', JSON.stringify(h1.body).slice(0, 200));
  }

  // 5. /tool/dom count
  const cnt = await tool('dom', { op: 'count', selector: 'button' });
  if (cnt.body && cnt.body.ok && typeof cnt.body.value === 'number') {
    ok('/tool/dom count button', '共 ' + cnt.body.value + ' 个');
  } else {
    no('/tool/dom count', JSON.stringify(cnt.body).slice(0, 200));
  }

  // 6. 文件通道：上传路由已注册且能给出明确参数校验（不真上传，避免给平台添噪音）
  const up = await tool('upload', { localPath: '/nonexistent/probe.bin' });
  if (up.body && up.body.ok === false && /本地文件不存在/.test(String(up.body.error))) {
    ok('/tool/upload 就绪', '参数校验正常：' + String(up.body.error).slice(0, 40));
  } else {
    no('/tool/upload 就绪', JSON.stringify(up.body).slice(0, 200));
  }

  // 7. 文件通道：下载路由已注册
  const dl = await tool('download', { sink: '/tmp/smoke-dl.bin' });
  if (dl.body && dl.body.ok === false && /需要 presignPath 或 url/.test(String(dl.body.error))) {
    ok('/tool/download 就绪', '参数校验正常');
  } else {
    no('/tool/download 就绪', JSON.stringify(dl.body).slice(0, 200));
  }

  // 8. 未授权时不能被外人打进来（没配 token 时本机是允许的，这条只作提示）
  console.log('  ℹ️  鉴权模式：' + (TOKEN ? 'token 已配置' : '未配 token，仅本机回环可用'));

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('自检异常:', e.message); process.exit(1); });
