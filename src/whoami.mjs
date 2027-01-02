/**
 * 回答「我现在是谁、在哪个机构」。
 *
 * 设计原则：判定靠 ID，不靠文字。
 * - scopeHash：前端把当前账号的 hash 写进所有本地存储 key 的 scope 段，换账号必变，是最便宜的强指纹；
 * - teacherId / organizationId：来自 /api/portal/teacher/me/projects，需鉴权，换人或换机构都会变；
 * - teacherName / orgName：只用于展示，从页面文本兜底，允许取不到。
 * 换账号校验只比对前两项，任何一项不一致即视为「不是期望的人」。
 */

const PROJ = '/api/portal/teacher/me/projects';

export async function readIdentity(page) {
  const raw = await page.cdp.evaluate(`(async () => {
    const out = { scopeHash: null, teacherId: null, organizationId: null, teacherName: null, orgName: null, error: null };
    try {
      // 1) scope hash：遍历两类存储，取所有 "…:<32位以上十六进制>" 后缀，选出现次数最多的
      const tally = {};
      for (const s of [window.sessionStorage, window.localStorage]) {
        for (let i = 0; i < s.length; i++) {
          const k = s.key(i) || '';
          const m = k.match(/[:\\/]([0-9a-f]{32,64})$/);
          if (m) tally[m[1]] = (tally[m[1]] || 0) + 1;
        }
      }
      const top = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
      if (top) out.scopeHash = top[0];
    } catch (e) { out.error = 'scope: ' + e.message; }

    // 2) 身份 ID：必须走鉴权接口，失败说明会话已死
    try {
      const r = await fetch(${JSON.stringify(PROJ)}, { credentials: 'include' });
      if (r.status === 401) { out.error = 'session_expired'; return JSON.stringify(out); }
      const j = await r.json();
      const items = (j && j.data) || [];
      if (items.length) {
        out.organizationId = items[0].organizationId || null;
        out.teacherId = items[0].ownerId || items[0].createdBy || null;
      }
    } catch (e) { out.error = 'projects: ' + e.message; }

    // 3) 显示名：只作展示，取不到不影响判定
    try {
      const t = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ');
      const org = t.match(/Current organization\\s+(.{2,40}?)\\s+(?:Switch|Back|组织|课程)/);
      if (org) out.orgName = org[1].trim();
    } catch { /* 忽略 */ }

    return JSON.stringify(out);
  })()`);

  let out;
  try { out = JSON.parse(raw); } catch { return { ok: false, reason: 'identity 返回不可解析', raw }; }
  if (out.error === 'session_expired') return { ok: false, reason: 'session_expired' };
  if (!out.scopeHash && !out.teacherId) return { ok: false, reason: 'no_identity', detail: out.error };
  return { ok: true, ...out };
}

/**
 * 与期望身份比对：只比账号级 ID。
 *
 * scopeHash 必须排除在外 —— 2026-01-02 实测：同一账号强制登出重登后，scopeHash 从
 * 6622b4e8… 变成 3e5c7213…，而 teacherId / organizationId 不变。它是「这一次会话」的标识，
 * 不是「这个人」的标识。拿它做校验会导致每次重登都误判换人、进而无限重登。
 */
export function matchIdentity(identity, expected = {}) {
  const diffs = [];
  if (expected.teacherId && identity.teacherId && expected.teacherId !== identity.teacherId) {
    diffs.push(`teacherId 期望 ${expected.teacherId} 实为 ${identity.teacherId}`);
  }
  if (expected.organizationId && identity.organizationId && expected.organizationId !== identity.organizationId) {
    diffs.push(`organizationId 期望 ${expected.organizationId} 实为 ${identity.organizationId}`);
  }
  return { ok: diffs.length === 0, diffs };
}
