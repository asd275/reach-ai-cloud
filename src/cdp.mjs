// 极简 CDP 客户端：只用 node 原生 WebSocket + JSON-RPC，不引第三方依赖
const DEFAULT_TIMEOUT = 30000;

export class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  async connect(timeoutMs = 10000) {
    const ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 连接超时: ' + this.wsUrl)), timeoutMs);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP 连接失败: ' + this.wsUrl)); };
    });
    this.ws = ws;
    this.closed = false;
    ws.onmessage = (ev) => this._onMessage(ev);
    ws.onclose = () => { this.closed = true; };
    return this;
  }

  _onMessage(ev) {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id && this.pending.has(m.id)) {
      const { resolve, reject, timer } = this.pending.get(m.id);
      this.pending.delete(m.id);
      clearTimeout(timer);
      if (m.error) reject(new Error(`${m.error.message} (code ${m.error.code})`));
      else resolve(m.result);
      return;
    }
    if (m.method) {
      const hs = this.listeners.get(m.method);
      if (hs) for (const h of hs) { try { h(m.params); } catch { /* 监听器异常不影响主流程 */ } }
    }
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(handler);
    return this;
  }

  call(method, params = {}, timeoutMs = DEFAULT_TIMEOUT) {
    if (!this.ws || this.closed) return Promise.reject(new Error('CDP 未连接'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP 调用超时: ' + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  // 在页面上下文求值；awaitPromise 打开时可直接 await 页面内的 Promise
  async evaluate(expression, { awaitPromise = true, timeoutMs = DEFAULT_TIMEOUT } = {}) {
    const r = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true
    }, timeoutMs);
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      const msg = (d.exception && (d.exception.description || d.exception.value)) || d.text || '页面内异常';
      throw new Error('页面内异常: ' + String(msg).slice(0, 500));
    }
    return r.result ? r.result.value : undefined;
  }

  close() {
    try { if (this.ws) this.ws.close(); } catch { /* 已关闭 */ }
    this.closed = true;
  }
}
