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
| `GET /tool/whoami` | 现在是哪个老师、哪个机构。判定靠 ID（`teacherId` / `organizationId`），`teacherName` / `orgName` 顺带拿到、只用于展示 |
| `POST /tool/api` | 在已登录页面内发同源请求，返回状态码 + 原样响应体 |
| `POST /tool/dom` | 读渲染结果、点按钮、填输入框 |
| `POST /tool/upload` / `POST /tool/download` | 文件进出 |

**问「我是谁」永远先调 `whoami`，不要读页面文字猜。** 页面头像是首字（李/张），`session: valid` 也只证明 cookie 没过期、不证明登录的是对的人。CLI：`node bin/reach-cloud.mjs whoami`。

**身份口径只有一套：`/api/portal/teacher/courses` 的 `ownerTeacherId` + `organizationId`。** 实测同一账号在平台上**有两套 ID**：`/api/portal/teacher/me/projects` 的 `ownerId` 是 `01a0bce8…`，而 `courses` 的 `ownerTeacherId` 是 `01a1a56b…`。AI 桥侧的 `probeIdentity` 用后者，两边必须同源，否则同一账号在两处互判为「换人」。`teacherName` / `orgName` 也从同一响应取（`creatorName` / `organizationName`），不要靠 DOM 正则匹配「Current organization」那行——那行文字带换行，全等/半模糊匹配都会失败。

**起停服务用 `npm start`（即 `node src/server.mjs`），别用 `up` / `down` —— 那两个是上传 / 下载的简写，容易误读。**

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
