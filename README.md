# reach-ai-cloud

无垠学堂教师端的**云主机常驻桥**。让豆包在任何设备上都能操作教师端——手机也行，不依赖个人电脑、不依赖 Chrome 扩展。

## 它解决什么问题

原来的方案靠「本机 Chrome + 扩展」借登录态，所以必须有一台开着 Chrome 的电脑。

本项目把这件事搬到云主机：

- 云主机上常驻一个 Chromium（独立 profile、独立端口）
- 用 **CDP** 在页面上下文发请求，浏览器自己带 HttpOnly cookie
- 对外暴露 `/tool/*` HTTP 接口，形状与原方案对齐

结果：服务一旦起来，谁的设备都能指挥它；发起方换手机、换电脑都不影响。

## 一键部署

```bash
git clone https://github.com/asd275/reach-ai-cloud.git
cd reach-ai-cloud
node deploy/setup.mjs
```

`setup.mjs` 依次做五件事：查环境（Node ≥ 20、Chromium、Xvfb）→ 拉业务层到 `client/` → 配教师账号（交互输入或 `REACH_USER`/`REACH_PASS` 环境变量）→ 启动服务 → 契约自检。

部署完就能用。每个部署实例各持自己的账号，互不影响。

## 三层入口

| 层 | 位置 | 用途 |
|---|---|---|
| 业务层 | `client/reach-ai-bridge/pipeline/platform-client.js` | 200+ 业务函数，知道「建测验先调哪个接口、参数怎么填」 |
| 薄 CLI | `bin/reach-cloud.mjs` | 排错、临时查一个接口、自带拉活 |
| HTTP | `http://127.0.0.1:8787/tool/*` | 上面两层不方便时直接打 |

业务层用法：

```bash
export REACH_BRIDGE=http://127.0.0.1:8787
export REACH_CACHE=/tmp/reach-cache          # Linux 必须覆盖，默认是 Windows 路径
node -e "require('./client/reach-ai-bridge/pipeline/platform-client.js').projects().then(console.log)"
```

**业务层零改动即可运行。** 它只用 `api` / `upload` / `download` 三个入口（不用 `dom`），本项目全覆盖，响应形状已对齐。

## 接口

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/health` | 分别报告 browser / session / channel 三环状态 |
| POST | `/tool/api` | 页面内发同源请求，返回带 `result` 包裹 |
| POST | `/tool/dom` | 页面内读写 DOM |
| POST | `/tool/upload` | 两种形状自动分派：`bodyBase64`（业务层）/ `localPath`（本地文件） |
| POST | `/tool/download` | 两种形状自动分派：`path+sink`（页面内请求落盘）/ `presignPath`（预签名直链） |
| GET | `/tool/pages` | 调试用，列出当前标签页 |

鉴权：配了 `token` 则校验 `x-cloud-token` 头或 `?token=`；**没配 token 时只允许本机回环访问**。

## 硬边界

本项目与 `asd275/reach-ai-bridge` 是**两个独立项目**：独立仓库、独立目录、独立进程、独立维护。

- `src/`、`bin/`、`deploy/` 是本项目自己的代码，不混入对方的业务函数。
- `client/reach-ai-bridge/` 是**外置依赖挂载点**，由 `setup.mjs` clone，已被 `.gitignore` 排除，永不入库、不改其源码。
- 唯一的耦合是**接口形状**，不共享一行实现。

详见 `项目开发手册.md`。

## 目录

```
src/cdp.mjs         CDP 客户端（原生 WebSocket，无第三方依赖）
src/browser.mjs     Xvfb / Chromium 拉起与探活
src/session.mjs     登录、会话探测、自动重登
src/tools/api.mjs   /tool/api
src/tools/dom.mjs   /tool/dom
src/tools/file.mjs  /tool/upload、/tool/download（含业务层兼容形状）
src/server.mjs      HTTP 服务与路由
bin/reach-cloud.mjs 薄 CLI
deploy/setup.mjs    一键部署
deploy/start.sh     容器内拉起（无 systemd，靠 CLI 用时拉活）
skills/reach-cloud/ 给豆包的技能说明
test/smoke.mjs      契约自检
```

## 状态

见 `任务清单.md`，那里是唯一进度口径。
