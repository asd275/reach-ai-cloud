import fs from 'node:fs';
import path from 'node:path';

/**
 * 文件通道。
 *
 * 上传：服务端读本地文件 → base64 → 页面里重建 File → FormData → POST。
 * 为什么这么绕：页面上下文读不到服务器磁盘，只有把字节送进去才能借浏览器的会话去上传。
 *
 * 已考证的平台端点（从平台前端 chunk 里读到的，不是猜的）：
 *   POST /api/teacher/media/upload            FormData: file + binding
 *   GET  /api/teacher/media/presign-download  ?objectKey=…（可带 assetId/courseId/courseNodeId/questionId/submissionId）
 *   POST /api/teacher/quiz/formulas/recognize FormData: file（只要 file，最适合验证通道）
 *   POST /api/teacher/media/upload?courseId=&courseNodeId=   raw body + x-group-file-name / x-group-file-size
 */

const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 40 * 1024 * 1024);

function parseJson(raw, what) {
  let out;
  try { out = JSON.parse(raw); } catch { throw new Error(`${what} 返回无法解析: ` + String(raw).slice(0, 300)); }
  if (out.throw) throw new Error(`${what} 页面内执行失败: ` + out.throw);
  return out;
}

export async function uploadFile(page, payload) {
  const {
    localPath,
    endpoint = '/api/teacher/media/upload',
    fileField = 'file',
    formFields = {},
    contentType,
    mode = 'formdata'   // formdata | raw
  } = payload || {};

  if (!localPath) throw new Error('缺少 localPath（服务端本地文件的绝对路径）');
  if (!fs.existsSync(localPath)) throw new Error('本地文件不存在: ' + localPath);

  const stat = fs.statSync(localPath);
  if (stat.size === 0) throw new Error('文件为空: ' + localPath);
  if (stat.size > MAX_UPLOAD_BYTES) {
    throw new Error(`文件 ${(stat.size / 1048576).toFixed(1)}MB 超过上限 ${(MAX_UPLOAD_BYTES / 1048576).toFixed(0)}MB（base64 过大会撑爆通道）`);
  }

  const buf = fs.readFileSync(localPath);
  const b64 = buf.toString('base64');
  const fileName = path.basename(localPath);
  const ct = contentType || 'application/octet-stream';

  const spec = JSON.stringify({ endpoint, fileField, formFields, b64, fileName, ct, mode });

  const raw = await page.cdp.evaluate(`(async () => {
    const s = ${spec};
    try {
      const bin = atob(s.b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const blob = new Blob([arr], { type: s.ct });

      let r;
      if (s.mode === 'raw') {
        r = await fetch(s.endpoint, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'content-type': s.ct,
            'x-group-file-name': encodeURIComponent(s.fileName),
            'x-group-file-size': String(arr.length)
          },
          body: blob
        });
      } else {
        const file = new File([blob], s.fileName, { type: s.ct });
        const fd = new FormData();
        fd.set(s.fileField, file);
        for (const k of Object.keys(s.formFields || {})) fd.set(k, s.formFields[k]);
        r = await fetch(s.endpoint, { method: 'POST', credentials: 'include', body: fd });
      }

      const txt = await r.text();
      let data = null, isJson = false;
      try { data = JSON.parse(txt); isJson = true; } catch (e) { isJson = false; }
      return JSON.stringify({ status: r.status, isJson, data, text: isJson ? null : txt.slice(0, 800), len: txt.length });
    } catch (e) {
      return JSON.stringify({ throw: String(e && e.message) });
    }
  })()`, { timeoutMs: 180000 });

  const out = parseJson(raw, '上传');
  return {
    ok: out.status >= 200 && out.status < 300,
    status: out.status,
    data: out.isJson ? out.data : out.text,
    bytes: stat.size,
    fileName
  };
}

/**
 * 下载：预签名地址必须在页面里取（同源、带 HttpOnly cookie），
 * 但字节下载交给服务端 Node 直接 fetch —— 因为对象存储直链通常不放行页面跨域 CORS，
 * 在页面里 fetch 会直接 Failed to fetch。Node 没有 CORS 限制，签名 URL 本身免鉴权。
 *
 * payload: { presignPath 或 url, sink, disposition }
 *   presignPath 例：/api/teacher/media/presign-download?objectKey=xxx
 */
export async function downloadFile(page, payload) {
  const { presignPath, url: directUrl, sink, disposition } = payload || {};
  if (!sink) throw new Error('缺少 sink（服务端落盘的绝对路径）');
  if (!presignPath && !directUrl) throw new Error('需要 presignPath 或 url');

  const maxBytes = Number(process.env.MAX_DOWNLOAD_BYTES || 100 * 1024 * 1024);
  let target = directUrl;
  let presignMeta = null;

  if (presignPath) {
    const spec = JSON.stringify({ presignPath, disposition });
    const raw = await page.cdp.evaluate(`(async () => {
      const s = ${spec};
      try {
        const q = s.disposition ? (s.presignPath.includes('?') ? '&' : '?') + 'disposition=' + encodeURIComponent(s.disposition) : '';
        const pr = await fetch(s.presignPath + q, { credentials: 'include' });
        const ptx = await pr.text();
        let pjson = null;
        try { pjson = JSON.parse(ptx); } catch (e) { pjson = null; }
        if (!pjson || !pjson.data || !pjson.data.downloadUrl) {
          return JSON.stringify({ error: '取预签名地址失败', status: pr.status, head: ptx.slice(0, 300) });
        }
        return JSON.stringify({
          ok: true,
          downloadUrl: pjson.data.downloadUrl,
          expiresAt: pjson.data.expiresAt || null,
          objectKey: pjson.data.objectKey || null
        });
      } catch (e) {
        return JSON.stringify({ error: '取预签名异常', detail: String(e && e.message) });
      }
    })()`, { timeoutMs: 60000 });

    let out;
    try { out = JSON.parse(raw); } catch { throw new Error('预签名返回无法解析: ' + String(raw).slice(0, 300)); }
    if (!out.ok) throw new Error('取预签名地址失败: ' + JSON.stringify(out).slice(0, 400));
    target = out.downloadUrl;
    presignMeta = { expiresAt: out.expiresAt, objectKey: out.objectKey };
  }

  if (!target) throw new Error('没有可下载的地址');

  const r = await fetch(target, { redirect: 'follow' });
  if (!r.ok) throw new Error(`下载失败 HTTP ${r.status}`);

  const len = Number(r.headers.get('content-length') || 0);
  if (len && len > maxBytes) throw new Error(`文件 ${(len / 1048576).toFixed(1)}MB 超过上限 ${(maxBytes / 1048576).toFixed(0)}MB`);

  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(`实际 ${(buf.length / 1048576).toFixed(1)}MB 超过上限`);

  fs.mkdirSync(path.dirname(sink), { recursive: true });
  fs.writeFileSync(sink, buf);

  return {
    ok: true,
    bytes: buf.length,
    contentType: r.headers.get('content-type') || '',
    sink,
    presignMeta
  };
}

/**
 * —— 与 AI 桥业务层对齐的两个形状 ——
 * 业务层（pipeline/*.js）调的是 { path, method, contentType, headers, bodyBase64 } 与
 * { path, method, body, sink }，不是本文件上面的 localPath / presignPath 形状。
 * 这里补齐，让同一套业务代码既能跑在 AI 桥，也能跑在云主机。
 *
 * 注意 upload 的 bodyBase64 可能是上层已经拼好的 multipart（含 boundary），
 * 所以必须原样发送、不能自作主张重新包 multipart。
 */

export async function uploadCompat(page, payload) {
  const {
    path: reqPath, method = 'POST', contentType, headers = {}, bodyBase64, maxMs
  } = payload || {};
  if (!reqPath) throw new Error('缺少 path');
  if (!bodyBase64) throw new Error('缺少 bodyBase64');

  const buf = Buffer.from(bodyBase64, 'base64');
  const spec = JSON.stringify({ reqPath, method, ct: contentType || 'application/octet-stream', headers, b64: bodyBase64, timeout: maxMs || 300000 });

  const raw = await page.cdp.evaluate(`(async () => {
    const s = ${spec};
    try {
      const bin = atob(s.b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const r = await fetch(s.reqPath, {
        method: s.method,
        credentials: 'include',
        headers: Object.assign({ 'content-type': s.ct }, s.headers || {}),
        body: arr
      });
      const txt = await r.text();
      let data = null, isJson = false;
      try { data = JSON.parse(txt); isJson = true; } catch (e) {}
      return JSON.stringify({ status: r.status, data, text: isJson ? null : txt.slice(0, 800) });
    } catch (e) {
      return JSON.stringify({ throw: String(e && e.message) });
    }
  })()`, { timeoutMs: (maxMs || 300000) + 30000 });

  let out;
  try { out = JSON.parse(raw); } catch { throw new Error('上传返回无法解析: ' + String(raw).slice(0, 300)); }
  if (out.throw) throw new Error('上传失败: ' + out.throw);

  const data = out.data || { status: out.status, raw: out.text };
  return {
    ok: out.status >= 200 && out.status < 300,
    status: out.status,
    data,
    result: { status: out.status, data },
    bytes: buf.length
  };
}

/**
 * 业务层的 download 语义：在页面里发请求（GET 或 POST 带 body），把响应体写到 sink。
 * 用于响应太大的场景（读测验草稿近 300KB），走 api 通道会堵。
 */
export async function downloadCompat(page, payload) {
  const { path: reqPath, method = 'GET', body, sink, maxMs } = payload || {};
  if (!reqPath) throw new Error('缺少 path');
  if (!sink) throw new Error('缺少 sink');

  const spec = JSON.stringify({ reqPath, method, body: body === undefined ? null : body, timeout: maxMs || 120000 });
  const maxB64 = Number(process.env.MAX_DOWNLOAD_BYTES || 100 * 1024 * 1024);

  const raw = await page.cdp.evaluate(`(async () => {
    const s = ${spec};
    const MAX = ${maxB64};
    try {
      const opt = { method: s.method, credentials: 'include' };
      if (s.body !== null) {
        opt.headers = { 'content-type': 'application/json' };
        opt.body = typeof s.body === 'string' ? s.body : JSON.stringify(s.body);
      }
      const r = await fetch(s.reqPath, opt);
      const buf = await r.arrayBuffer();
      if (buf.byteLength > MAX) return JSON.stringify({ error: '响应过大', bytes: buf.byteLength });
      const bytes = new Uint8Array(buf);
      let bin = '';
      const CH = 0x8000;
      for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
      return JSON.stringify({ ok: true, status: r.status, bytes: bytes.length, b64: btoa(bin) });
    } catch (e) {
      return JSON.stringify({ error: '异常', detail: String(e && e.message) });
    }
  })()`, { timeoutMs: (maxMs || 120000) + 30000 });

  let out;
  try { out = JSON.parse(raw); } catch { throw new Error('下载返回无法解析: ' + String(raw).slice(0, 300)); }
  if (!out.ok) throw new Error('下载失败: ' + JSON.stringify(out).slice(0, 300));

  fs.mkdirSync(path.dirname(sink), { recursive: true });
  fs.writeFileSync(sink, Buffer.from(out.b64, 'base64'));

  return { ok: out.status >= 200 && out.status < 300, status: out.status, bytes: out.bytes, sink };
}
