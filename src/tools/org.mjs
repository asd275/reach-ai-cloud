/**
 * 机构（平台叫 workspace）的切换动作。
 *
 * 为什么单独做一个工具（2026-01-02 实测）：
 * - 平台**没有**切机构的后端接口。点开机构面板后页面显示「Select organization / The current workspace
 *   will refresh after switching」，而 CDP Network 全程**零**机构相关请求 —— 机构列表在前端内存里，
 *   切换只是本地换 workspace id 后重新拉业务数据。所以「正式动作」只能落成一次明确、可校验的 DOM 动作。
 * - 机构项的 innerText 是两行（机构名 + workspaceId），且 workspaceId 与 API 返回的 organizationId
 *   **不是同一个值**（实测 a6df45c5… vs 01a08e4f…）。所以任何「文字全等匹配」都会失败，
 *   必须用「包含 + 唯一性校验」：匹配到多个就报错，绝不点第一个。
 * - React 不认 el.click()，必须走 CDP 的 Input.dispatchMouseEvent 真鼠标。
 *
 * 可校验性：切换后重新拉课程列表，比对返回行的 organizationId 是否变成目标机构。
 * 注意：账号只有一个机构时这个比对恒等于「没变」，此时只能证明动作跑通，不能证明切换生效。
 */

const ORG_TRIGGER_RE = /Current organization|Select organization/i;

async function mouseClick(page, x, y) {
  await page.cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
  await new Promise(r => setTimeout(r, 60));
  await page.cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0 });
  await new Promise(r => setTimeout(r, 600));
}

/** 面板是否已打开 */
async function panelOpen(page) {
  return await page.cdp.evaluate(`(() => {
    const t = (document.body.innerText || '');
    return /Select organization/i.test(t);
  })()`);
}

/** 打开面板：找「Current organization」触发区并真点 */
async function openPanel(page) {
  if (await panelOpen(page)) return true;
  const pos = await page.cdp.evaluate(`(() => {
    for (const e of document.querySelectorAll('button,[role=button],div')) {
      const t = (e.innerText || '').replace(/\\s+/g, ' ').trim();
      if (!/Current organization/i.test(t)) continue;
      if (t.length > 80) continue;
      const r = e.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), text: t.slice(0, 60) });
    }
    return '';
  })()`);
  if (!pos) return false;
  const p = JSON.parse(pos);
  await mouseClick(page, p.x, p.y);
  return await panelOpen(page);
}

/** 面板里的机构项：机构名 + workspaceId + 可点坐标（坐标已校验落点） */
async function listItems(page) {
  const raw = await page.cdp.evaluate(`(() => {
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const found = [];
    for (const e of document.querySelectorAll('span,div')) {
      const t = (e.innerText || '').trim();
      if (!uuidRe.test(t)) continue;

      // 找「这一行」：往上走，第一个高度像一行（18~120px）的祖先。
      // 不能拍死层数 —— 往上 3 层在多机构时常常已经是整个列表容器，中心点会落到别的行或空白。
      let row = e, name = '', rowRect = null;
      for (let i = 0; i < 6; i++) {
        row = row.parentElement;
        if (!row) break;
        const rr = row.getBoundingClientRect();
        if (rr.height < 18 || rr.height > 120 || rr.width < 80) continue;   // 不像一行，继续往上但先别定
        const lines = (row.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean).filter(s => !uuidRe.test(s));
        if (!lines.length) continue;
        // 机构名是这些行里最长的那条；头像首字（如「河」）只有 1 个字，不能取第一行
        name = lines.sort((a, b) => b.length - a.length)[0];
        rowRect = rr;
        break;
      }
      // 退路：找不到像行的祖先时，就点 uuid 元素自己（事件会冒泡到行容器），绝不落到别的行
      const target = rowRect ? { x: rowRect.x + rowRect.width / 2, y: rowRect.y + rowRect.height / 2 } : (() => {
        const r = e.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })();
      if (target.x < 0 || target.y < 0) continue;

      // 点了会不会打偏：该坐标上的元素必须属于这一行
      const hit = document.elementFromPoint(target.x, target.y);
      const onRow = !!(hit && row && (row.contains(hit) || hit.contains(row)));
      found.push({
        name, workspaceId: t,
        x: Math.round(target.x), y: Math.round(target.y),
        clickSafe: onRow,
        clickSafeWhy: onRow ? null : '该坐标上的元素不属于这一行（可能被弹层遮挡或层级判断失败）'
      });
    }
    const seen = new Set(); const out = [];
    for (const f of found) { if (seen.has(f.workspaceId)) continue; seen.add(f.workspaceId); out.push(f); }
    return JSON.stringify(out);
  })()`);
  return JSON.parse(raw || '[]');
}

export async function orgOp(page, payload = {}) {
  const op = payload.op || 'list';

  if (op === 'list') {
    const opened = await openPanel(page);
    if (!opened) return { ok: false, error: '打不开机构面板：页面上找不到「Current organization」触发区（可能不在教师端首页）' };
    const items = await listItems(page);
    // 打开后顺手关掉，保持页面原状
    await page.cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    return { ok: true, count: items.length, items };
  }

  if (op === 'switch') {
    const target = String(payload.target || '').trim();
    if (!target) return { ok: false, error: '缺少 target：要切到的机构名或 workspaceId' };
    const opened = await openPanel(page);
    if (!opened) return { ok: false, error: '打不开机构面板' };
    const items = await listItems(page);

    // 包含匹配 + 唯一性校验：匹配多个就报错，绝不点第一个
    const k = target.toLowerCase();
    const hits = items.filter(i => (i.name || '').toLowerCase().includes(k) || (i.workspaceId || '').toLowerCase() === k);
    if (!hits.length) {
      return { ok: false, error: '没有匹配的机构：' + target, candidates: items.map(i => i.name + ' / ' + i.workspaceId) };
    }
    if (hits.length > 1) {
      return {
        ok: false, error: '匹配到 ' + hits.length + ' 个机构，为避免点错已中止，请改用完整机构名或 workspaceId',
        candidates: hits.map(i => i.name + ' / ' + i.workspaceId)
      };
    }
    const hit = hits[0];

    // 点之前先确认这个坐标真的落在那一行上 —— 宁可报错也不打偏到别的机构
    if (hit.clickSafe === false) {
      return {
        ok: false,
        error: '坐标校验失败，未执行点击：' + (hit.clickSafeWhy || '未知'),
        target: hit,
        candidates: items.map(i => i.name + ' / ' + i.workspaceId)
      };
    }

    // 记录切换前的机构，用于事后校验
    const before = await readOrgId(page);

    await mouseClick(page, hit.x, hit.y);

    // 有些实现需要再点一次「Switch workspace」确认
    const btn = await page.cdp.evaluate(`(() => {
      for (const e of document.querySelectorAll('button,[role=button],span,div')) {
        const t = (e.innerText || '').replace(/\\s+/g, ' ').trim();
        if (t !== 'Switch workspace') continue;
        const r = e.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
      }
      return '';
    })()`);
    let confirmed = false;
    if (btn) { const b = JSON.parse(btn); await mouseClick(page, b.x, b.y); confirmed = true; }

    // 等前端刷新 workspace 后重新拉数据
    await new Promise(r => setTimeout(r, 4000));
    const after = await readOrgId(page);

    // 确认强度按信封从弱到强，取最高的一档 —— 别用布尔值表达，false 会被读成「没确认、也许失败」
    //   clickedRow   只点了行（当前页面没有二次确认按钮），动作发出去了，但平台没给正面回执
    //   switchButton 点了行 + 二次确认按钮，平台接受了这次点击
    //   orgIdChanged 回读机构 ID 真的变了，这是唯一客观证据
    const confirmedBy = before !== after ? 'orgIdChanged' : (confirmed ? 'switchButton' : 'clickedRow');

    return {
      ok: true,
      target: hit,
      confirmedBy,
      orgIdBefore: before,
      orgIdAfter: after,
      changed: before !== after,
      note: before === after
        ? (items.length <= 1 ? '本账号只有一个机构，机构ID不变属正常；只能证明动作跑通，不能证明切换生效'
                             : '机构ID未变：切换可能未生效，请人工确认页面顶部机构名')
        : '机构ID已变，切换生效',
      evidence: confirmedBy === 'orgIdChanged'
        ? '机构ID已变，切换生效'
        : (confirmedBy === 'switchButton'
            ? '已点二次确认按钮，但机构ID未变（单机构场景属正常），未取得客观证据'
            : '页面上没有二次确认按钮，只发出了点行动作，未取得任何正面回执；orgId 未变不代表失败，也不代表成功'),
      // 机构变了但钉住的是旧机构时，不必重 pin —— 机构是软判据；只有 orgStrict=true 的部署才需要
      pinHint: before !== after
        ? '若这台机器要求固定在某个机构（orgStrict），需要重新 pin；默认 orgStrict=false，机构变化只提醒不登出'
        : null
    };
  }

  return { ok: false, error: '未知 op：' + op + '（支持 list / switch）' };
}

/** 用课程接口回读当前机构 ID —— 这是唯一能客观验证「切到哪了」的口径 */
async function readOrgId(page) {
  return await page.cdp.evaluate(`(async () => {
    try {
      const r = await fetch('/api/portal/teacher/courses?page=1&pageSize=5', { credentials: 'include' });
      if (!r.ok) return null;
      const j = await r.json();
      const rows = (j && j.data && Array.isArray(j.data.data)) ? j.data.data : (Array.isArray(j && j.data) ? j.data : []);
      const own = rows.find(x => x && x.ownedByActor) || rows[0];
      return own ? (own.organizationId || null) : null;
    } catch (e) { return null; }
  })()`);
}
