# reach-ai-cloud

无垠学堂教师端的**云主机常驻桥**。让豆包在任何设备上都能操作教师端，不依赖个人电脑、不依赖 Chrome 扩展。

## 它解决什么问题

原来的方案靠「本机 Chrome + 扩展」借登录态，因此必须有一台开着 Chrome 的电脑。本项目把这件事搬到云主机：

- 云主机上常驻一个 Chromium（独立 profile、独立端口）
- 用 **CDP** 直接在页面上下文发请求，浏览器自己带 HttpOnly cookie
- 对外暴露 `/tool/*` HTTP 接口，上层 CLI / skill / 连接器按原有形状调用

## 硬边界

**本项目与 `asd275/reach-ai-bridge` 是两个独立项目。** 不合并、不复制、不引用它的任何代码。两边的接触只有一个：`/tool/api`、`/tool/dom` 这类**接口形状**保持兼容，好让上层不用重写。

详见 `项目开发手册.md`。

## 快速开始

```bash
# 1. 配置（密码不进 git）
cp config/config.example.json config/config.json
chmod 600 config/config.json
# 填入 username / password / token

# 2. 启动
node src/server.mjs

# 3. 看状态
curl -s http://127.0.0.1:8787/health
```

## 接口

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/health` | 分别报告 browser / session / channel 三环状态 |
| POST | `/tool/api` | 页面内发同源请求，`{path, method, body, headers}` |
| POST | `/tool/dom` | 页面内读写 DOM，`{op, selector, value, index, attr}` |
| GET | `/tool/pages` | 调试用，列出当前标签页 |

鉴权：配了 `token` 则校验 `x-cloud-token` 头或 `?token=`；**没配 token 时只允许本机回环访问**。

## 目录

```
src/cdp.mjs        CDP 客户端（原生 WebSocket，无第三方依赖）
src/browser.mjs    Xvfb / Chromium 拉起与探活
src/session.mjs    登录、会话探测、自动重登
src/tools/api.mjs  /tool/api
src/tools/dom.mjs  /tool/dom
src/server.mjs     HTTP 服务与路由
deploy/            systemd 单元
test/              冒烟与契约自检
```

## 状态

见 `任务清单.md`，那里是唯一进度口径。
