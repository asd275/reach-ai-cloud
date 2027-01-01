/**
 * /tool/dom：在已登录页面里做 DOM 读取与交互。
 * 动作集与既有桥保持同一形状（count/text/texts/html/attr/click/clickText/fill/type），
 * 这样上层调用方不用改。
 * 注意：这是「接口形状兼容」，不是把别处代码搬进来。
 */
export async function domOp(page, payload) {
  const { op, selector, value = null, index = 0, attr = null, maxChars = 200000 } = payload || {};

  const spec = JSON.stringify({ op, selector, value, index, attr, maxChars });

  const raw = await page.cdp.evaluate(`(() => {
    const a = ${spec};
    const cut = (s) => {
      const t = s == null ? '' : String(s);
      return t.length > a.maxChars ? t.slice(0, a.maxChars) + '…（已截断）' : t;
    };
    const txt = (el) => (el.innerText || el.textContent || '').trim();

    if (a.op === 'count') {
      return JSON.stringify({ ok: true, value: a.selector ? document.querySelectorAll(a.selector).length : 1 });
    }

    const els = a.selector ? Array.from(document.querySelectorAll(a.selector)) : [document.body];
    if (!els.length) return JSON.stringify({ ok: false, error: '找不到元素: ' + a.selector });

    const el = els[a.index];
    if (!el) return JSON.stringify({ ok: false, error: '索引越界: ' + a.index + '，共 ' + els.length + ' 个' });

    try {
      switch (a.op) {
        case 'text':
          return JSON.stringify({ ok: true, value: cut(txt(el)) });
        case 'texts': {
          const out = [];
          for (const e of els.slice(0, 300)) out.push(cut(txt(e)));
          return JSON.stringify({ ok: true, count: els.length, value: out });
        }
        case 'html':
          return JSON.stringify({ ok: true, value: cut(el.innerHTML) });
        case 'attr':
          return JSON.stringify({ ok: true, value: el.getAttribute(a.attr) });
        case 'clickText': {
          const hit = els.find(e => txt(e) === a.value);
          if (!hit) return JSON.stringify({ ok: false, error: '没有文字等于「' + a.value + '」的元素，候选: ' + els.slice(0, 20).map(txt).join(' / ') });
          hit.click();
          return JSON.stringify({ ok: true, value: 'clicked' });
        }
        case 'click':
          el.click();
          return JSON.stringify({ ok: true, value: 'clicked' });
        case 'fill': {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
          setter.call(el, a.value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return JSON.stringify({ ok: true, value: 'filled' });
        }
        case 'type': {
          el.focus();
          const text = a.value == null ? '' : String(a.value);
          if (el.isContentEditable) {
            document.execCommand('insertText', false, text);
          } else {
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
            setter.call(el, (el.value || '') + text);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
          return JSON.stringify({ ok: true, value: 'typed' });
        }
        default:
          return JSON.stringify({ ok: false, error: '不支持的动作: ' + a.op });
      }
    } catch (e) {
      return JSON.stringify({ ok: false, error: String(e && e.message) });
    }
  })()`);

  let out;
  try { out = JSON.parse(raw); } catch { throw new Error('DOM 返回无法解析: ' + String(raw).slice(0, 300)); }
  return out;
}
