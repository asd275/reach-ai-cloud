/**
 * /tool/api：在已登录页面上下文里发同源请求。
 * 关键点：credentials:'include' 让浏览器自己带 HttpOnly cookie；不碰、也碰不到 cookie 本身。
 */
export async function callApi(page, payload) {
  const { path: p, method = 'GET', body = null, headers = {} } = payload || {};
  if (!p || typeof p !== 'string') throw new Error('缺少 path');

  const spec = JSON.stringify({ path: p, method: String(method).toUpperCase(), body, headers });

  const raw = await page.cdp.evaluate(`(async () => {
    const spec = ${spec};
    try {
      const init = { method: spec.method, credentials: 'include', headers: Object.assign({}, spec.headers) };
      const hasBody = spec.body !== null && spec.body !== undefined && spec.method !== 'GET' && spec.method !== 'HEAD';
      if (hasBody) {
        if (typeof spec.body === 'string') {
          init.body = spec.body;
          const hasCT = Object.keys(init.headers).some(k => k.toLowerCase() === 'content-type');
          if (!hasCT) init.headers['Content-Type'] = 'application/json';
        } else {
          init.body = JSON.stringify(spec.body);
          init.headers['Content-Type'] = 'application/json';
        }
      }
      const r = await fetch(spec.path, init);
      const ct = r.headers.get('content-type') || '';
      const txt = await r.text();
      let data = null, isJson = false;
      const looksJson = /json/i.test(ct) || /^[\\[{]/.test(txt.trim());
      if (looksJson) { try { data = JSON.parse(txt); isJson = true; } catch (e) { isJson = false; } }
      return JSON.stringify({
        status: r.status,
        contentType: ct,
        isJson,
        data,
        text: isJson ? null : txt.slice(0, 20000),
        len: txt.length
      });
    } catch (e) {
      return JSON.stringify({ throw: String(e && e.message) });
    }
  })()`);

  let out;
  try { out = JSON.parse(raw); } catch { throw new Error('接口返回无法解析: ' + String(raw).slice(0, 300)); }
  if (out.throw) throw new Error('页面内请求失败: ' + out.throw);

  const ok = out.status >= 200 && out.status < 400;
  return {
    ok,
    status: out.status,
    contentType: out.contentType,
    data: out.isJson ? out.data : out.text,
    len: out.len,
    // 404 且返回 HTML 基本等于「路径写错了」，明确标出来，避免被误判成鉴权问题
    hint: out.status === 404 && !out.isJson ? '路径不存在（返回 HTML 而非 JSON），去核对真实接口路径' : undefined
  };
}
