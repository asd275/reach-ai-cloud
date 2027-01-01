---
name: reach-cloud
description: 在云主机上操作无垠学堂教师端（课程/班级/测验/批阅/文件）。当需要查教师端数据、读页面、点按钮填表、上传或下载平台文件，或用户说「无垠学堂」「教师端」「班里」「课程」「测验」「上传文件到平台」时使用。调用入口是本机 8787 桥，不依赖任何个人电脑或 Chrome 扩展。
---

# reach-cloud：云主机上的无垠学堂教师端操作桥

## 这是什么

云主机上常驻一个 Chromium，用 CDP 接管，已用教师账号登录。对外暴露与 `platform-client.js` 相同形状的 `/tool/*` 接口。**没有扩展、不依赖任何人的电脑。**

服务地址：`http://127.0.0.1:8787`（只监听回环，外部访问不到，这是有意的——它握着教师账号的完整权限）

## 怎么调（优先用 CLI）

```bash
cd /home/user/Doubao/chats/38459071050196226/reach-ai-cloud

node bin/reach-cloud.mjs health
node bin/reach-cloud.mjs api GET /api/portal/teacher/me/projects
node bin/reach-cloud.mjs api POST /api/some/path '{"k":"v"}'
node bin/reach-cloud.mjs dom text h1
node bin/reach-cloud.mjs dom count button
node bin/reach-cloud.mjs up /abs/file.png /api/teacher/quiz/formulas/recognize image/png
node bin/reach-cloud.mjs down '/api/teacher/media/presign-download?objectKey=xxx' /abs/out.pdf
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
| `GET /health` | 三环状态：`browser` / `session` / `channel`，坏哪环报哪环 |
| `POST /tool/api` | 在已登录页面内发同源请求，返回状态码 + 原样响应体 |
| `POST /tool/dom` | 读渲染结果、点按钮、填输入框 |
| `POST /tool/upload` / `POST /tool/download` | 文件进出 |

## 必须遵守的硬规矩

1. **路径绝对不要猜。** 平台真实路径和业务语义经常不一致（例：项目列表是 `/api/portal/teacher/me/projects`，而 `/api/teacher/projects` 是 404）。要用新接口，先抓包：CDP 监听 `Network.requestWillBeSent` / `Network.responseReceived`，在页面正常操作时把真实请求打出来。
2. **上传的 MIME 必须真实。** `contentType` 传 `application/octet-stream` 会被平台以 `415` 拒；必须给 `image/png`、`application/pdf` 这类真实类型。
3. **附件上传端点需要 `binding`**（`POST /api/teacher/media/upload`，multipart）。缺了回 `quiz_media_binding_required`，盲猜无效——真实结构要进课程节点编辑弹窗的「文件附件」处抓一次真实请求。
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

## 边界（不能违反）

本项目与 GitHub 上的 `asd275/reach-ai-bridge` 是**两个独立项目**：独立仓库、独立目录、独立进程，不合并、不复制、不引用对方代码。只做接口形状兼容。也不改豆包连接器版 `reach-academy` skill。
