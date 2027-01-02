/**
 * 回答「我现在是谁、在哪个机构」。
 *
 * 平台没有「我是谁」接口（/me、/profile、/account、/organizations 等 12 个路径实测全 404），
 * 前端也不把身份写进 localStorage（实测 0 个 key）。所以只能从「带归属标记的业务数据」反推。
 *
 * 取哪个字段（2026-01-02 实测定稿）：
 * - 主：/api/portal/teacher/courses 里 ownedByActor === true 的行。ownedByActor 是平台自己算的
 *   「这条课的拥有者就是当前操作者」，等于平台替我们回答了「我是谁」，这是唯一带「是我」显式判据的字段。
 *   ownerTeacherId 是课程拥有者的教师 ID —— 名字里带「课程」,但配合 ownedByActor 就锚定到了当前账号。
 * - 辅：/api/portal/teacher/me/projects 的 ownerId 是「项目（班级）所有者」。它**没有** ownedByActor
 *   那样的「是我」判据：班级可能是别人建的、机构分配的，ownerId 会是别人。所以只能当低置信度兜底。
 *
 * ⚠️ 禁用兜底 rows[0]：课程列表里若有别人分享给我的课，rows[0] 的 ownerTeacherId 就是别人的 ID。
 *    这正是「拿别人的身份去干活」的入口，宁可报不确定也不能猜。
 *
 * ⚠️ 同一账号有两套 ID：projects.ownerId 是 01a0bce8…，courses.ownerTeacherId 是 01a1a56b…。
 *    AI 桥的 probeIdentity 用后者，两边必须同源，否则同一人在两处互判为换人。
 */

const COURSES = '/api/portal/teacher/courses?page=1&pageSize=30';
const PROJECTS = '/api/portal/teacher/me/projects';

const rowsOf = `(j) => (j && j.data && Array.isArray(j.data.data)) ? j.data.data : (Array.isArray(j && j.data) ? j.data : [])`;

export async function readIdentity(page) {
  const raw = await page.cdp.evaluate(`(async () => {
    const out = {
      scopeHash: null, teacherId: null, organizationId: null, teacherName: null, orgName: null,
      projectOwnerId: null, source: null, confidence: null, warning: null, error: null
    };
    const rowsOf = ${rowsOf};

    // 1) 会话指纹：只用于判断「会话换没换」，禁止当账号指纹
    try {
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

    // 2) 主判据：课程列表里「我自己拥有」的行
    try {
      const r = await fetch(${JSON.stringify(COURSES)}, { credentials: 'include' });
      if (r.status === 401) { out.error = 'session_expired'; return JSON.stringify(out); }
      const rows = rowsOf(await r.json());
      const own = rows.filter(x => x && x.ownedByActor === true && x.ownerTeacherId);
      if (own.length) {
        const ids = [...new Set(own.map(x => x.ownerTeacherId))];
        out.teacherId = ids[0];
        out.organizationId = own[0].organizationId || null;
        out.teacherName = own[0].creatorName || null;
        out.orgName = own[0].organizationName || null;
        out.source = 'courses.ownedByActor';
        out.confidence = ids.length === 1 ? 'high' : 'low';
        if (ids.length > 1) {
          out.warning = '自建课程上出现多个 ownerTeacherId（' + ids.length + ' 个），已取第一个：' + ids.join(', ');
        }
      } else {
        out.warning = '课程列表里没有任何「我拥有」的课程（ownedByActor 全为 false 或列表为空）';
      }
    } catch (e) { out.error = 'courses: ' + e.message; }

    // 3) 低置信度兜底：项目所有者。只在拿不到主判据时使用，且明确标注
    try {
      const r = await fetch(${JSON.stringify(PROJECTS)}, { credentials: 'include' });
      if (r.ok) {
        const rows = rowsOf(await r.json());
        const first = rows[0];
        if (first) {
          out.projectOwnerId = first.ownerId || first.createdBy || null;
          if (!out.teacherId) {
            // 注意：这是「项目所有者」,未必等于账号本身；没有 ownedByActor 那样的「是我」判据
            out.teacherId = out.projectOwnerId;
            out.organizationId = out.organizationId || first.organizationId || null;
            out.source = 'projects.ownerId';
            out.confidence = 'low';
            out.warning = (out.warning ? out.warning + '；' : '') +
              '当前无自建课程，身份退化为「项目所有者ID」，可能不等于账号本身，仅供低置信度使用';
          }
        }
      }
    } catch (e) { /* 兜底失败不影响主判据 */ }

    return JSON.stringify(out);
  })()`);

  let out;
  try { out = JSON.parse(raw); } catch { return { ok: false, reason: 'identity 返回不可解析', raw }; }
  if (out.error === 'session_expired') return { ok: false, reason: 'session_expired' };
  if (!out.teacherId) return { ok: false, reason: 'no_identity', detail: out.error || out.warning };
  return { ok: true, ...out };
}

/**
 * 与期望身份比对。
 *
 * 判据分三档：
 * - teacherId：主判据。换人/换号必变。
 * - organizationId：换机构会变（教师档案是机构内的）。
 * - teacherName：逐字比对，用于**交叉验证 teacherId 是否真的指向这个人**。teacherId 口径一旦被
 *   平台改字段就会静默错位，名字是唯一不受 ID 口径影响的旁证；但名字可改、可重名，所以只在
 *   两边都拿到时作「不一致即报警」，不做「必须相等」的硬门禁（见 nameStrict）。
 *
 * scopeHash 必须排除在外 —— 2026-01-02 实测：同一账号强制登出重登后，scopeHash 从
 * 6622b4e8… 变成 3e5c7213…，而 teacherId / organizationId 不变。它是「这一次会话」的标识，
 * 不是「这个人」的标识。拿它做校验会导致每次重登都误判换人、进而无限重登。
 */
export function matchIdentity(identity, expected = {}) {
  const diffs = [];
  const warns = [];
  if (expected.teacherId && identity.teacherId && expected.teacherId !== identity.teacherId) {
    diffs.push(`teacherId 期望 ${expected.teacherId} 实为 ${identity.teacherId}`);
  }
  if (expected.organizationId && identity.organizationId && expected.organizationId !== identity.organizationId) {
    diffs.push(`organizationId 期望 ${expected.organizationId} 实为 ${identity.organizationId}`);
  }
  if (expected.teacherName && identity.teacherName) {
    const hit = expected.teacherName === identity.teacherName;
    const line = `teacherName 期望 ${expected.teacherName} 实为 ${identity.teacherName}`;
    // 默认：名字不符也算不符（名字是最直观的旁证）；但可用 nameStrict=false 降级为提醒
    if (!hit) (expected.nameStrict === false ? warns : diffs).push(line);
  }
  if (identity.confidence === 'low' && identity.source === 'projects.ownerId') {
    warns.push('身份来自低置信度兜底（项目所有者ID），建议先在该账号下建一门课再 pin');
  }
  return { ok: diffs.length === 0, diffs, warns, source: identity.source || null, confidence: identity.confidence || null };
}
