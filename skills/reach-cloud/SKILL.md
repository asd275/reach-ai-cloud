---
name: reach-cloud
description: 在云主机上操作无垠学堂教师端（课程/班级/测验/批阅/文件）。当需要查教师端数据、读页面、点按钮填表、上传或下载平台文件，或用户说「无垠学堂」「教师端」「班里」「课程」「测验」「上传文件到平台」时使用。调用入口是本机 8787 桥，不依赖任何个人电脑或 Chrome 扩展。
---

# reach-cloud：云主机上的无垠学堂教师端操作桥

## 这是什么

云主机上常驻一个 Chromium，用 CDP 接管，已用教师账号登录。对外暴露与 `platform-client.js` 相同形状的 `/tool/*` 接口。**没有扩展、不依赖任何人的电脑。**

服务地址：`http://127.0.0.1:8787`（只监听回环，外部访问不到，这是有意的——它握着教师账号的完整权限）

## 三个层次，按需要选

| 层 | 位置 | 什么时候用 |
|---|---|---|
| **业务层**（推荐） | `src/biz/platform-client.cjs` | 干活。200+ 业务函数，知道「建测验先调哪个接口、参数怎么填」。用 `REACH_BRIDGE` 指过来即可，无需改它一行代码 |
| **薄 CLI** | `bin/reach-cloud.mjs` | 排错、临时查一个接口 |
| **HTTP** | `http://127.0.0.1:8787/tool/*` | 上面两层都不方便时 |

业务层验证过的用法（本机实测，`projects` 6 条 / `courseList` 8 条 / `timetables` 1 条）：

```bash
export REACH_BRIDGE=http://127.0.0.1:8787
export REACH_CACHE=/tmp/reach-cache     # Linux 上必须覆盖，默认值是 Windows 路径
node -e "require('./src/biz/platform-client.cjs').projects().then(console.log)"
```

业务层只用 3 个入口：`api` / `upload` / `download`（**完全不用 `dom`**），本服务全覆盖。响应形状已对齐：`/tool/api` 返回带 `result`，`/tool/upload` 认 `bodyBase64`，`/tool/download` 认 `path` + `sink`。

## 怎么调（薄 CLI）

```bash
cd /home/user/Doubao/chats/38459071050196226/reach-ai-cloud

node bin/reach-cloud.mjs health
node bin/reach-cloud.mjs api GET /api/portal/teacher/me/projects
node bin/reach-cloud.mjs api POST /api/some/path '{"k":"v"}'
node bin/reach-cloud.mjs dom text h1
node bin/reach-cloud.mjs dom count button
node bin/reach-cloud.mjs up /abs/file.png /api/teacher/quiz/formulas/recognize image/png   # up=上传，不是启动服务
node bin/reach-cloud.mjs down '/api/teacher/media/presign-download?objectKey=xxx' /abs/out.pdf   # down=下载，不是停止服务
```

CLI **自带拉活**：服务挂了会自己跑 `deploy/start.sh` 并等就绪（最长 120s）。容器重启后直接调用即可，不需要先手动启动。

也可以直接打 HTTP（等价）：

```bash
curl -sS http://127.0.0.1:8787/health
curl -sS -X POST http://127.0.0.1:8787/tool/api -H 'Content-Type: application/json' \
  -d '{"path":"/api/portal/teacher/me/projects","method":"GET"}'
```

## 四个入口

| 入口 | 用途 |
|---|---|
| `GET /health` | 三环状态：`browser` / `session` / `channel`，坏哪环报哪环；另报 `identity` 与 `identityMatch`（`match` / `mismatch` / `unpinned`）。**`ok` 只回答服务能不能用，不含身份**；身份不符时 `ok` 仍为 true，另给 `attention: "identity_mismatch"` |
| `GET /tool/whoami` | 现在是哪个老师、哪个机构。返回 `teacherId` / `teacherName` / `organizationId` / `orgName`，以及 `source` + `confidence`（见下「身份从哪来」） |
| `POST /tool/relogin` | **换账号的唯一正式入口**：强制登出 → 用给定凭证真登录 → 回 `before`/`after` → 默认把新身份写回配置（`pin:false` 可关） |
| `POST /tool/org` | 机构（平台叫 workspace）：`{op:"list"}` 列机构，`{op:"switch",target:"机构名或workspaceId"}` 切换 |
| `POST /tool/api` | 在已登录页面内发同源请求，返回状态码 + 原样响应体 |
| `POST /tool/dom` | 读渲染结果、点按钮、填输入框 |
| `POST /tool/upload` / `POST /tool/download` | 文件进出 |

**问「我是谁」永远先调 `whoami`，不要读页面文字猜。** 页面头像是首字（李/张），`session: valid` 也只证明 cookie 没过期、不证明登录的是对的人。CLI：`node bin/reach-cloud.mjs whoami`。

**身份口径只有一套：`/api/portal/teacher/courses` 的 `ownerTeacherId` + `organizationId`。** 实测同一账号在平台上**有两套 ID**：`/api/portal/teacher/me/projects` 的 `ownerId` 是 `01a0bce8…`，而 `courses` 的 `ownerTeacherId` 是 `01a1a56b…`。AI 桥侧的 `probeIdentity` 用后者，两边必须同源，否则同一账号在两处互判为「换人」。`teacherName` / `orgName` 也从同一响应取（`creatorName` / `organizationName`），不要靠 DOM 正则匹配「Current organization」那行——那行文字带换行，全等/半模糊匹配都会失败。

**起停服务用 `npm start`（即 `node src/server.mjs`），别用 `up` / `down` —— 那两个是上传 / 下载的简写，容易误读。**

**身份从哪来（`source` / `confidence` 必须看，别只看 `teacherId` 非空就信）。**

| `source` | 含义 | `confidence` |
|---|---|---|
| `courses.ownedByActor` | 取自课程列表里「我自己拥有」的行（`ownedByActor === true`）。这是唯一带「是我」显式判据的数据 | `high`（多行 ID 一致）/ `low`（多行出现多个 ID） |
| `projects.ownerId` | 没有自建课程时的兜底，取自项目（班级）所有者。**它未必等于账号本身**（班级可能是别人建的/机构分配的） | `low` |

`confidence: low` 时**不要拿它去 pin 或做换人判断**，先在该账号下建一门课、让主判据成立。
`whoami` 同时返回 `projectOwnerId`，可用于对照两套 ID 是否指向同一个人。

**换账号用 `relogin`，不要改配置文件再重启。** 重启时 `doLogin` 看到「已登录且身份与期望一致」就直接复用，期望还是旧人，于是照样是上一个老师——这就是「换账号假成功」。`node bin/reach-cloud.mjs relogin [账号] [密码]`：不传参数=用配置里的账号重登一遍（刷新会话）；传了=换人，成功后默认把新身份钉住。
失败时看 `reason`：`bad_credentials` 表示平台拒了这组凭证——**但这一条有两种成因，文案完全相同**：① 账号或密码真的错；② 自己短时间内强制登出重登太多次，触发了尝试次数限流（页面会显示 `Attempts remaining: N`，用完后等 5 分钟）。
所以看到 `bad_credentials` **不要直接去改凭证**。先确认是不是自己试太多次；要验证一组可疑凭证，用独立临时 profile 起第二个 Chrome 单独试（`--remote-debugging-port=9444 --user-data-dir=/tmp/probe-profile`），**绝不要在主会话上反复强制登出**——那既消耗尝试次数，又毁掉本来有效的会话。`login_stuck` 才是风控或页面改版。

**切机构和钉身份是两件事，别让它们互相打架。** `organizationId` 是软判据：老师切了机构，`whoami` 只进 `warns` 不判 mismatch，不会把人踢下线。硬判据只有 `teacherId` + `teacherName`（判「人」）。返回值带 `judgedBy` / `softJudgedBy`，一眼看出这次比了什么。要「这台机器固定在某机构」才设 `orgStrict: true`。

**切机构用 `org`，平台没有切换接口。** 实测：点开机构面板只显示「The current workspace will refresh after switching」，CDP Network 全程零机构请求——列表在前端内存里，切换是本地行为。且机构项里的 `workspaceId`（形如 `a6df45c5-…`）与 API 的 `organizationId`（`01a08e4f-…`）**不是同一个值**，所以按名字/ID 匹配时用「包含 + 唯一性校验」：匹配到多个直接报错，不点第一个。
`node bin/reach-cloud.mjs org list` / `org switch 河南省昌华高级中学`。切换是否生效，只能用「回读课程列表的 `organizationId` 是否变化」判定；单机构账号下恒不变，此时只能证明动作跑通。

回包里的 `confirmedBy` 是**确认强度枚举**，按弱到强取到哪一档就是哪一档：

| 值 | 含义 | 该怎么读 |
|---|---|---|
| `clickedRow` | 只点了机构行，页面上没有二次确认按钮 | 动作发出去了，但平台没给任何正面回执。**不代表失败，也不代表成功** |
| `switchButton` | 点了机构行 + 点到了 `Switch workspace` 二次按钮 | 平台接受了点击，但机构 ID 未变（单机构场景正常） |
| `orgIdChanged` | 回读 `organizationId` 真的变了 | 唯一客观证据，切换确认生效 |

别把它读成布尔：「没点确认按钮」只是弱证据，不是「疑似失败」。需要客观证据时看 `changed` / `orgIdBefore` / `orgIdAfter`，`evidence` 字段已用人话把这三档的区别写出来。

**点击坐标不许靠「往上几层」猜。** 往固定层数取容器，单条数据时看着对，多条时那几层已经是整个列表面板，中心点会落到**别的行**上（仿造两家机构实测：点第一家，命中第二家的 workspaceId）。现在的做法是：往上找第一个「高度像一行（18~120px）」的祖先读名字 → 点击坐标优先用元素自身 → 点击前用 `elementFromPoint` 校验落点是否属于本行，不属于就报错**不点**。`org list` 会回传 `clickSafe`，为 `false` 时 `switch` 直接拒绝执行。

**多实例部署前必须 `pin`。** `node bin/reach-cloud.mjs pin` 把当前 `teacherId` + `organizationId` 钉进 `config/config.json` 的 `expect`；之后重启若登录的不是这个人，`doLogin` 会清 cookie 强制重登。不 pin 的话，用别人的浏览器/机器改完配置重启，实际登的可能是上一个人。

**`scopeHash` 不能当身份用。** 2026-01-02 实测：同一账号强制登出重登后它从 `6622b4e8…` 变成 `3e5c7213…`，而 `teacherId` / `organizationId` 不变。它是会话级标识，拿它校验会导致每次重登都误判换人。

## 必须遵守的硬规矩

1. **路径绝对不要猜。** 平台真实路径和业务语义经常不一致（例：项目列表是 `/api/portal/teacher/me/projects`，而 `/api/teacher/projects` 是 404）。要用新接口，先抓包：CDP 监听 `Network.requestWillBeSent` / `Network.responseReceived`，在页面正常操作时把真实请求打出来。
2. **上传的 MIME 必须真实。** `contentType` 传 `application/octet-stream` 会被平台以 `415` 拒；必须给 `image/png`、`application/pdf` 这类真实类型。
3. **附件上传端点需要 `binding`**（`POST /api/teacher/media/upload`，multipart）。缺了回 `quiz_media_binding_required`。**结构已确认**，是表单里的一个字段：

   ```js
   binding = JSON.stringify({ questionId, surface, courseId, courseNodeId: nodeId })
   ```

   `surface` 取值：`question`（题干图）/ `analysis`（解析图）/ `answer`（答案图）/ `feedback`（反馈图）。配 `idempotency-key` 头。业务层的 `quizAttachMedia` 已经拼好了，直接调它。
4. **下载不要在页面里做。** 对象存储直链不放行跨域 CORS，页面内 `fetch` 直接 `Failed to fetch`。正确做法是预签名地址在页面取、字节由服务端下载——`/tool/download` 已经这么实现了，直接用。
5. **判断数据是否真在，看 DOM，不只看接口返回。** 接口 200 不代表页面渲染出来了。
6. **会话过期是正常现象**，服务会自动重登；重登有冷却，不要连续猛打接口把账号撞锁。

## 已确认可用的平台接口

- `GET /api/portal/teacher/me/projects` — 项目/班级列表
- `GET /api/portal/teacher/me/timetables` — 课表
- `GET /api/teacher/classroom/{id}/classroom/overview` — 班级概览
- `GET /api/teacher/quiz/review/submissions` — 待批阅提交
- `GET /api/teacher/messages/unread-count` — 未读消息数
- `POST /api/teacher/quiz/formulas/recognize` — 公式图识别，返回 LaTeX（FormData `file`）
- `GET /api/teacher/media/presign-download?objectKey=` — 取文件下载地址

## 页面路由（已实测）

- 教学首页 `/teacher`
- 课程列表 `/teacher/courses`
- 课程详情 `/teacher/courses/{courseId}?tab=modules`
- 评估 `/teacher/assessments?projectId={projectId}&source=quiz`
- 班级课堂 `/teacher/classroom?projectId={projectId}`

## 出问题怎么查

| 现象 | 原因 |
|---|---|
| `/health` 报 `session` 坏 | 会话过期，等自动重登；持续失败看 `runtime/logs/server.log` |
| `/tool/api` 回 404 且是 HTML | 路径写错了，不是鉴权问题 |
| 上传回 `415` | MIME 不对 |
| 上传回 `quiz_media_binding_required` | 缺 `binding`，去真实调用点抓 |
| 页面内 fetch 直链 `Failed to fetch` | 跨域 CORS，改走 `/tool/download` |
| CLI 报拉起超时 | 看 `runtime/logs/server.log`，或手动 `./deploy/start.sh` |

## 别人怎么部署自己的那一套

把仓库地址给对方，clone 后跑一条命令：

```bash
git clone https://github.com/asd275/reach-ai-cloud.git
cd reach-ai-cloud
node deploy/setup.mjs        # 查环境 → 确认自带业务层 → 配账号 → 启动 → 自检
```

**一个仓库、一条命令，不用再拉别的仓库。** 业务层和技能说明都在本仓库里，`setup.mjs` 不 clone 任何外部仓库。每个部署实例各持自己的教师账号，互不影响。

## 边界（不能违反）

本项目与 `asd275/reach-ai-bridge` 是**两个独立项目**：独立仓库、独立目录、独立进程、独立维护。

- 业务层 `src/biz/platform-client.cjs` 是**接管副本**，归本仓库所有、由本仓库维护发版；不引用对方、不依赖对方仓库存在。
- 两边各自演进，**不互相升级、不回同步**。
- 也不改豆包连接器版 `reach-academy` skill —— 那是第三套东西，同样不通。
- **业务层扩展名必须是 `.cjs`**：本仓库 `package.json` 是 `type=module`，改成 `.js` 会让 `require` 返回空对象、202 个函数静默消失。
