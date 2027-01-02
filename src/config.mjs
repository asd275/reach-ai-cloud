import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

// 优先用环境变量；没有则读 config/config.json（该文件不入库、权限 600）
const fileCfg = readJsonSafe(path.join(ROOT, 'config', 'config.json')) || {};

export const config = {
  // 服务
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 8787),
  token: process.env.CLOUD_TOKEN || fileCfg.token || '',

  // 浏览器
  // 注意：9222 被「系统内置浏览器」长期占用（/opt/browser/chrome --user-data-dir=/runtime/aio/app-data/browser），
  // 用 9222 会连到系统实例而不是自己的实例，故本项目默认走 9333 + 独立 profile。
  chromeBin: process.env.CHROME_BIN || '/usr/local/bin/chromium',
  chromePort: Number(process.env.CHROME_PORT || 9333),
  display: process.env.XVFB_DISPLAY || ':99',
  screen: process.env.XVFB_SCREEN || '1280x900x24',
  profileDir: process.env.PROFILE_DIR || path.join(ROOT, 'runtime', 'chrome-profile'),
  headless: process.env.HEADLESS === '1',

  // 平台
  baseUrl: 'https://teacher.reachacademy.cn',
  portalUrl: 'https://portal.reachacademy.cn',
  signInUrl: 'https://portal.reachacademy.cn/auth/sign-in',
  teacherHome: 'https://teacher.reachacademy.cn/teacher',

  // 账号（只从 env 或 config.json 读，绝不写进代码）
  username: process.env.REACH_USER || fileCfg.username || '',
  password: process.env.REACH_PWD || fileCfg.password || '',

  // 会话
  sessionProbePath: '/api/portal/teacher/me/projects',
  reloginCooldownMs: Number(process.env.RELOGIN_COOLDOWN_MS || 60000),

  // 期望身份：每个部署实例各持一个账号时，用它防止「登录的是上一个人」
  // 只钉账号级 ID；scopeHash 是会话级（重登就变），不能参与比对
  // 没配就不比对（首次部署正常登录即可），配了就用 bin/reach-cloud.mjs pin 钉住
  expected: {
    teacherId: process.env.EXPECT_TEACHER || (fileCfg.expect && fileCfg.expect.teacherId) || '',
    organizationId: process.env.EXPECT_ORG || (fileCfg.expect && fileCfg.expect.organizationId) || '',
    // 账号名：逐字比对，用来交叉验证 teacherId 是否真的指向这个人（teacherId 换了字段口径会静默错位）
    teacherName: process.env.EXPECT_NAME || (fileCfg.expect && fileCfg.expect.teacherName) || '',
    // true = 名字不符直接判不符；false = 只提醒不判错（名字可改、可重名）
    nameStrict: (fileCfg.expect && fileCfg.expect.nameStrict) !== false,
    // 默认 false：机构是「当前所在」，老师主动切机构不算换人，不能因此强制登出。
    // 仅在「这台机器必须固定在某个机构」时设为 true。
    orgStrict: (fileCfg.expect && fileCfg.expect.orgStrict) === true
  },

  root: ROOT,
  logDir: path.join(ROOT, 'runtime', 'logs')
};

const CONFIG_PATH = path.join(ROOT, 'config', 'config.json');

/**
 * 把账号/期望身份写回 config/config.json（600），并同步内存 config。
 * 用途：relogin 换人之后，「下次重启还是这个人」这件事必须落到盘上，否则重启就回到旧账号。
 */
export function persistAccount(patch = {}) {
  const cur = readJsonSafe(CONFIG_PATH) || {};
  const next = { ...cur };
  if (patch.username !== undefined) next.username = patch.username;
  if (patch.password !== undefined) next.password = patch.password;
  if (patch.expect) next.expect = { ...(cur.expect || {}), ...patch.expect };
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), { mode: 0o600 });
  // 同步内存，避免同一个进程里读到旧值
  if (patch.username !== undefined) config.username = patch.username;
  if (patch.password !== undefined) config.password = patch.password;
  if (patch.expect) config.expected = { ...config.expected, ...patch.expect };
  return { path: CONFIG_PATH, expect: config.expected };
}

export function ensureDirs() {
  for (const d of [config.profileDir, config.logDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
}
