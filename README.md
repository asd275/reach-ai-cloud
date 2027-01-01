# reach-ai-cloud

无垠学堂教师端的**云主机常驻服务**。让豆包在任何设备上都能操作教师端——手机也行，不依赖个人电脑、不依赖 Chrome 扩展。

**本项目自包含**：业务层（202 个业务函数）和技能说明都在仓库里。clone 一个仓库、跑一条命令就能用，不需要再拉别的仓库。

## 它解决什么问题

原来的方案靠「本机 Chrome + 扩展」借登录态，所以必须有一台开着 Chrome 的电脑。

本项目把这件事搬到云主机：

- 云主机上常驻一个 Chromium（独立 profile、独立端口）
- 用 **CDP** 在页面上下文发请求，浏览器自己带 HttpOnly cookie
- 暴露 `/tool/*` HTTP 接口，业务层通过 `REACH_BRIDGE` 指过来

结果：服务一旦起来，谁的设备都能指挥它；发起方换手机、换电脑都不影响。

## 一键部署

```bash
git clone https://github.com/asd275/reach-ai-cloud.git
cd reach-ai-cloud
node deploy/setup.mjs
```

五步：查环境（Node ≥ 20、Chromium、Xvfb）→ 确认自带业务层 → 配教师账号（交互输入或 `REACH_USER`/`REACH_PASS`）→ 启动服务 → 契约自检。

每个部署实例各持自己的账号，互不影响。

## 三层入口

| 层 | 位置 | 用途 |
|---|---|---|
| 业务层 | `src/biz/platform-client.cjs` | 202 个业务函数，知道「建测验先调哪个接口、参数怎么填」 |
| 薄 CLI | `bin/reach-cloud.mjs` | 排错、临时查一个接口、自带拉活 |
| HTTP | `http://127.0.0.1:8787/tool/*` | 上面两层不方便时直接打 |

业务层用法：

```bash
node -e "require('./src/biz/platform-client.cjs').projects().then(console.log)"
```

它默认连 `http://127.0.0.1:8787`，与本服务一致，零配置。它只用 `api` / `upload` / `download` 三个入口（不用 `dom`），本项目全覆盖。

> **注意扩展名是 `.cjs`。** 本仓库 `package.json` 是 `type=module`，业务层是 CommonJS，不改 `.cjs` 会导出成空对象——这个坑踩过，别改回去。

## 技能说明

| 文件 | 内容 |
|---|---|
| `skills/reach-cloud/SKILL.md` | 本服务的四个入口、五条硬规矩、排错表 |
| `skills/reach-academy/SKILL.md` | 业务层怎么用来干活，含 9 份参考文档（课程/测验/班级/课件/试卷导入等） |

装进豆包技能目录：

```bash
cp -r skills/reach-cloud ~/.doubao/agent_mode/workspace/.user_skills/
```

## 与 reach-ai-bridge 的关系

两者是**独立项目**，各自独立演进。本仓库不含对对方的任何引用、子模块或运行时依赖——clone 下来就能跑，对方仓库删了也不影响。

业务层是**接管的副本**：从原 AI 桥项目取来，现在作为本项目自己的代码放在 `src/biz/`，由本仓库自己维护、自己发版。接管之后两边各自走各自的，不互相升级、不回同步。

## 目录

```
src/cdp.mjs                    CDP 客户端（原生 WebSocket，无第三方依赖）
src/browser.mjs                Xvfb / Chromium 拉起与探活
src/session.mjs                登录、会话探测、自动重登
src/biz/platform-client.cjs    业务层（202 个函数）
src/tools/api.mjs              /tool/api
src/tools/dom.mjs              /tool/dom
src/tools/file.mjs             /tool/upload、/tool/download
src/server.mjs                 HTTP 服务与路由
bin/reach-cloud.mjs            薄 CLI
deploy/setup.mjs               一键部署
deploy/start.sh                容器内拉起（无 systemd，靠 CLI 用时拉活）
skills/                        技能说明
test/smoke.mjs                 契约自检
```

## 状态

见 `任务清单.md`，那里是唯一进度口径。
