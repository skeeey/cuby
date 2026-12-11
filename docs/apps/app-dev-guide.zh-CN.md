# Cuby app packages — 开发者指南

> 本文件是 [`app-dev-guide.md`](./app-dev-guide.md) 的简体中文译本，如有歧义以英文原文为准。

一个 app package 是一套自包含的与 Cuby 的垂直整合：一个 MCP server，外加可选的 MCP Apps UI。Cuby 会发现它、启动它的 server、把它的工具注册给 agent，并把指向 `ui://` 资源的工具结果渲染在沙箱 iframe 中。

本指南覆盖与宿主（Cuby）契约，以及构建、运行、打包一个 app 的流程。完整设计见 `docs/superpowers/specs/2026-11-21-cuby-app-packages-design.md`；可运行的参考实现是 `apps/example-notes`，`apps/fixture` 则是宿主（Cuby）测试所用的最小测试替身。

> **v1 范围：** 仅支持构建时内置（build-time/bundled）与 `CUBY_DEV_APPS` 指定的应用。运行时安装、签名、完整 UI 组件库、skills/入口点，以及 OS 级 server 沙箱都不属于 v1。

## 仓库中的应用

仓库内随包提供两个应用包，职责不同：

| 目录 | 职责 |
|---|---|
| `apps/example-notes` | 完整、无依赖的演示。 |
| `apps/fixture` | 宿主自动化测试用的最小测试 package。 |

[`apps/example-notes`](../../apps/example-notes/README.md) 是一个可读的包，展示了整套契约：

- 带 home 入口点、UI 资源、工具白名单、聊天文案与构建选择的 `app.json`；
- 手写的 stdio MCP server（`server.mjs`），实现 `list_notes` / `add_note` / `delete_note`；
- 单文件全页 UI，读取宿主主题 token、通过 bridge 调用工具，并用 `ui/open-chat` 打开宿主 AI 面板；
- 一份 README，说明如何运行、每个文件的作用，以及如何配置和构建。

`apps/fixture` 用于一致性检查：是宿主测试启动的应用（`App/memmy-agent/tests/apps/fixture-app.test.ts` 与 `app-host.test.ts`）。它刻意覆盖 notes 示例没有覆盖的部分 —— `scope: "session"`、两个 `ui.resources` 条目、`hello` / `echo` 工具对，以及基于 `@modelcontextprotocol/sdk` 的 server。保持它最小，并保持它的 id（`fixture`、`mcp_fixture_hello`、`ui://fixture/hello`）稳定；新能力应该加到 `example-notes`。

两者都可以在开发模式下从源码运行：

```sh
CUBY_DEV_APPS="$PWD/apps/example-notes" npm run dev:desktop
CUBY_DEV_APPS="$PWD/apps/fixture" npm run dev:desktop
```

## 快速开始

从 notes 示例开始：

```sh
cp -R apps/example-notes apps/my-app
```

1. 编辑 `apps/my-app/app.json`：把 `id` 改成 `my-app`，修改 `name`、UI 资源 URI（例如 `ui://my-app/home`）、`entryPoints` 与 `chat` 文案，以及 `capabilities.appToolCalls` 列表。
2. 编辑 `apps/my-app/server.mjs`：可以重命名工具，但要保持每个 `_meta.ui.resourceUri` 与 `ui.resources[]` 一致。
3. 编辑 `apps/my-app/ui/index.html`：渲染你自己的数据，把控件指向你的工具。
4. 删除 `apps/my-app/README.md`（它描述的是示例），并从 `build.include` 中移除。
5. 用应用源码根目录以开发模式启动 Cuby：

```sh
CUBY_DEV_APPS="$PWD/apps/my-app" npm run dev:desktop
```

6. 在对话中让模型调用 `mcp_my_app_list_notes`。带 Cuby 外框的应用视图应该出现，并在活动簇收起后保持可见。

`CUBY_DEV_APPS` 接受逗号分隔的应用目录列表。开发条目会覆盖同 `id` 的内置/用户应用；这是最快的编辑回路。路径从 agent 进程的工作目录解析（用 `npm run dev:desktop` 启动时通常是 `App/shell/desktop`），所以请传绝对路径；示例从仓库根目录使用 `$PWD/apps/...`。像 `apps/my-app` 这样的裸相对路径会找不到。

## 工作原理

```text
model
  │  tools/call mcp_<app>_<tool>
  ▼
Cuby agent ── MCP stdio ──▶ app server
  │                           │
  │  tool result with         │
  │  _meta.ui.resourceUri     │
  ▼                           │
AppManager / AppViewStore     │
  │  tool-event.app           │
  ▼                           │
renderer AppViewHost ── resources/read ──▶ app server
  │
  ├─ inject CSP into the HTML
  ├─ sandboxed iframe (allow-scripts)
  └─ AppViewBridge ◀── postMessage JSON-RPC ──▶ app UI
         │
         ├─ tools/call / resources/read ──▶ agent ──▶ app server
         ├─ ui/message ──▶ chat (provenance + rate limit)
         └─ ui/open-link / ui/download-file (capability-gated)
```

agent 持有 MCP 会话。renderer 只拥有 iframe 和宿主侧的 MCP Apps 协议；真实的 MCP 操作通过 `app_bridge` WebSocket 控制通道转发。

## 目录结构

```text
apps/<id>/
  app.json          # manifest (required)
  server/           # MCP server sources (or server.mjs at the root)
  ui/               # UI source or build output
  runtime/          # bundled Python/Node runtime (optional)
  assets/           # icons and static assets (optional)
  tests/            # app-owned tests (optional)
```

Cuby 从以下位置发现应用：

- `CUBY_BUNDLED_APPS_DIR`（打包后的 `resources/apps`，通过 `registry.json` 读取）
- `CUBY_USER_APPS_DIR`（默认 `~/.cuby/apps`）
- `CUBY_DEV_APPS`（逗号分隔的本地应用目录，优先级最高）

目录名必须与 `app.json.id` 一致；构建会拒绝不匹配的情况。

## Manifest

### 最小 `app.json`

```json
{
  "schemaVersion": 1,
  "id": "my-app",
  "name": "My App",
  "version": "0.1.0",
  "engines": { "cuby": ">=2.0.0" },
  "server": {
    "scope": "session",
    "transport": "stdio",
    "command": "node",
    "args": ["server.mjs"],
    "cwd": "${APP_ROOT}"
  },
  "ui": {
    "resources": [
      { "uri": "ui://my-app/hello", "entry": "ui/index.html" }
    ],
    "defaultResourceUri": "ui://my-app/hello",
    "prefersBorder": true,
    "csp": {}
  },
  "capabilities": {
    "appToolCalls": ["hello"],
    "appMessages": "allow",
    "workspace": "none"
  }
}
```

### 字段参考

| 字段 | 必填 | 含义 |
|---|---|---|
| `schemaVersion` | 是 | 本宿主契约为 `1` |
| `id` | 是 | 稳定、唯一，`[a-z0-9-]+`；必须等于目录名 |
| `name` | 是 | 人类可读名称 |
| `version` | 是 | 应用包的语义化版本 |
| `description` | 否 | 简短描述 |
| `chat` | 否 | 应用聊天面板空状态的文案：`intro`（≤ 200 字符）与 `starters`（1–4 项，每项 ≤ 80 字符）。只面向人 —— 见下文“应用聊天文案”。 |
| `engines.cuby` | 是 | semver 范围；不满足的应用会被禁用并给出错误 |
| `access.organizations` | 否 | 谁可以看到该应用：省略或 `["*"]` = 任意已登录用户；写名字 = 仅这些组织。见下文“按组织可见”。 |
| `server.scope` | 否 | `"global"`（默认）或 `"session"`（每个对话一个进程） |
| `server.transport` | 是 | v1 为 `"stdio"`（`"streamableHttp"` 预留） |
| `server.command` | 是 | 字符串，或 `{ "<platform>-<arch>": "..." }` |
| `server.args` / `cwd` / `env` | 否 | 支持占位符的字符串 |
| `server.toolTimeout` | 否 | 秒；用于工具调用与 app bridge |
| `server.enabledTools` | 否 | 模型侧白名单；默认 `["*"]` |
| `credentials[]` | 否 | `{ key, label, type: "secret"\|"json", required?, schema? }`；v1 从宿主环境注入值 |
| `ui.resources[]` | 否 | `{ uri: "ui://...", entry: "..." }`；工具要渲染 UI 时必填 |
| `ui.defaultResourceUri` | 否 | 默认资源；必须在 `resources[]` 中声明 |
| `ui.displayModes` | 否 | `inline` / `fullscreen` / `pip`；v1 只协商 inline/fullscreen |
| `ui.prefersBorder` | 否 | 请求宿主边框/背景；默认 `true` |
| `ui.csp` | 否 | `connectDomains`、`resourceDomains`、`frameDomains`、`baseUriDomains` |
| `entryPoints[]` | 否 | 声明的入口；v1 使用第一个 `surface: "home"` 入口（工具 + 静态参数）作为侧边栏入口。没有则侧边栏打开 `ui.defaultResourceUri`。 |
| `capabilities.appToolCalls` | 是 | 应用反向调用白名单；`[]` 表示禁用反向调用 |
| `capabilities.appMessages` | 是 | `false` / `"ask"` / `"allow"`；v1 把 `"ask"` 视为拒绝 |
| `capabilities.downloads` | 否 | 允许 `ui/download-file` |
| `capabilities.openLinks` | 否 | 允许 `ui/open-link` |
| `capabilities.workspace` | 否 | `none` / `read` / `write`；要求 `scope: "session"` |
| `capabilities.modelConfig` | 否 | 声明模型协议；v1 不注入 |
| `runtime` | 否 | 运行时类型/版本/平台路径；`bundled: true` 表示解释器随包分发 |
| `setup` | 否 | 安装期一次性初始化命令（装依赖、生成缓存）；只在添加/升级时执行，见下文“安装期初始化” |
| `build` | 否 | `ui.command` / `ui.output` 与 `include` / `exclude` |
| `licenses` | 否 | 第三方声明；供未来打包使用 |
| `integrity` | 否 | 哈希算法；构建时写入 `registry.json` 哈希 |

### 按组织可见

```json
"access": { "organizations": ["*"] }        // 默认：任意已登录用户
"access": { "organizations": ["yeebo"] }    // 仅 yeebo 的成员
"access": { "organizations": [] }           // 谁都不行；等同于禁用
```

- 匹配依据是组织**名称**，会 trim 并做大小写折叠。实例的数字组织 id 每次部署都不同，因此无法写进一个到处发布的 manifest。重命名组织会让应用隐藏，直到 manifest 更新。
- `"*"` 必须单独出现；与名字混写属于 manifest 错误。
- 未认证的调用者只能看到 `"*"` 应用。失败模式始终是“隐藏”。
- 宿主在三处执行该限制，而不只是侧边栏：隐藏的应用**不会启动**、工具**不会注册**给模型、`apps/open`、工具调用与 bridge 调用都**会被拒绝**。只过滤侧边栏会留下一个运行中的 server 和可调用的工具。
- `source: "dev"` 的应用跳过检查，因此本地检出无需登录即可运行。
- 组织范围的应用数据相互隔离：`${APP_DATA}` 变成 `<app-data>/<organization>/<app-id>`，所以一个组织永远读不到另一个组织的文件。通配应用保持 `<app-data>/<app-id>`：它们对所有人是同一个应用，拆开数据会让切换账号后笔记看起来被删了。
- 切换账号或组织会停止所有应用并重启可见集合；app server 会保留启动时的 `APP_DATA`，因此不能跨身份复用。

### 占位符

`server.command` / `args` / `cwd` / `env` 中允许使用：

| 占位符 | 值 |
|---|---|
| `${APP_ROOT}` | 应用包根目录 |
| `${APP_DATA}` | 持久化应用数据目录 |
| `${SESSION_WORKSPACE}` | 当前对话工作区（仅 session scope） |
| `${CUBY_USER_DATA}` | Cuby 用户数据根目录 |

`setup.command` / `args` / `cwd` / `env` 只允许 `${APP_ROOT}` 和 `${CUBY_USER_DATA}` —— 安装发生在登录之前，`${APP_DATA}` / `${SESSION_WORKSPACE}` 还不存在。

未知占位符会被拒绝。`${SESSION_WORKSPACE}` 要求 `server.scope: "session"` 且 `capabilities.workspace != "none"`。`server.env` 中的明文密钥会被拒绝；请在 `credentials` 中声明，由 Cuby 从宿主环境/设置注入值。

### 安装期初始化（`setup`）

解包只能铺文件，装不了依赖。`setup` 在用户添加或升级应用时**执行一次**，不是启动钩子：

```json
"runtime": { "kind": "python", "version": "3.12", "bundled": true },
"setup": {
  "command": "runtime/win32-x64/python.exe",
  "args": ["-B", "-m", "pip", "install", "-r", "requirements.txt", "--no-index", "--find-links", "wheels"],
  "cwd": "${APP_ROOT}",
  "env": { "PIP_CACHE_DIR": "${APP_ROOT}/.pip-cache" },
  "timeout": 600
}
```

- 在应用目录**换入之后**执行，因此 venv / `pip --target` 写下的绝对路径是对的。
- 失败时：新目录被删除、上一版本被还原、registry 不更新，安装接口返回 400 并附 stderr 尾部；完整输出在 `$CUBY_USER_APPS_DIR/.setup-logs/<id>.log`。
- 每次安装/升级都重跑，**必须幂等**，不能假设目录是空的。
- 默认超时 300s，可配，上限 1800s；超时按进程树 kill。
- 命令解析规则同 `server.command`：含路径分隔符的一律落在 `${APP_ROOT}` 内，裸命令查 `PATH`。
- 继承 Cuby 进程环境（`pip`/`npm` 需要代理、证书、`HOME`），再用 `setup.env` 覆盖，并额外注入 `APP_ROOT`。
- 需要凭证的应用不要指望 `setup` 拿得到密钥：安装发生在登录前。

## Server 契约

实现一个 stdio MCP server，响应以下请求：

- `initialize`
- `tools/list`
- `tools/call`
- `resources/list`
- `resources/read`

每个要渲染 UI 的工具都要声明：

```js
_meta: { ui: { resourceUri: "ui://my-app/hello" } }
```

该 URI 必须出现在 `ui.resources[]` 中。针对该 URI 的 `resources/read` 必须返回 `text/html;profile=mcp-app` 类型的 HTML。

一个最小的 server 骨架：

```js
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "my-app", version: "0.1.0" },
  { capabilities: { tools: {}, resources: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "hello",
    description: "Say hello",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
    },
    _meta: { ui: { resourceUri: "ui://my-app/hello" } },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => ({
  content: [{ type: "text", text: `Hello, ${request.params.arguments?.name ?? "world"}` }],
}));

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [{
    uri: "ui://my-app/hello",
    mimeType: "text/html;profile=mcp-app",
  }],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => ({
  contents: [{
    uri: request.params.uri,
    mimeType: "text/html;profile=mcp-app",
    text: "<html>...</html>",
  }],
}));

await server.connect(new StdioServerTransport());
```

server 必须只向 stdout 写 JSON-RPC；日志与诊断信息写到 stderr。污染 stdout 的 server 会在发现阶段失败，并给出协议污染提示（protocol pollution hint）。

工具错误应返回 `{ isError: true, content: [...] }`；宿主不会为 `isError` 结果渲染应用视图。

## UI 契约

UI 是自包含 HTML，加载进带 `sandbox="allow-scripts"`、不带 `allow-same-origin` 的 iframe。它不得 import Cuby 的 React 组件或 Cuby 契约。它通过 `postMessage` 讲标准 MCP Apps 协议（`2026-01-26`）。

### 握手

```text
App  -> Host: ui/initialize { protocolVersion, appCapabilities, appInfo }
Host -> App:  result { protocolVersion, hostInfo, hostCapabilities, hostContext }
App  -> Host: ui/notifications/initialized
Host -> App:  ui/notifications/tool-input { arguments }
Host -> App:  ui/notifications/tool-result { content, structuredContent? }
```

主题、显示模式或尺寸变化时，宿主还会发送 `ui/notifications/host-context-changed`。应用可以发送 `ui/notifications/size-changed` 与 `ui/notifications/request-teardown`。

`hostCapabilities` 只列出当前视图真正可用的能力：`openLinks` 与 `downloadFile` 在宿主接好了对应处理器时出现，`chatPanel` 只对声明了 `appMessages: "allow"` 的全页应用出现，`serverTools` / `serverResources` 始终存在。把缺失的键当作“不可用”，降级处理而不是直接调用。

### 在框外产生的结果

`tool-input` / `tool-result` 不是一次性握手。当应用以全页形式打开、且它的 Cuby 聊天面板也打开时，agent 在该对话中发起的工具调用会以同样方式送达已挂载的视图：先 `tool-input` 带参数，再 `tool-result` 带调用结果。对话会把这次调用记成一行 trace，而不是一张卡片，因为页面本身已经在展示这份数据。

所以，一个应用没有主动请求的 `tool-result` 意味着“你的状态变了”。如果它带的是你的数据就直接应用；否则重新读取自己的状态（例如调用你自己的 list 工具）。忽略额外结果的应用仍然可用 —— 只是在下次重新加载前不会反映 agent 的修改。面板关闭后路由停止，因此其他任何对话产生的结果仍然以卡片形式到达。

### 宿主方法

| 方法 | 行为 |
|---|---|
| `ui/initialize` | 返回宿主能力与上下文 |
| `tools/call` | 转发给本应用的 MCP server；受 `appToolCalls` 限制 |
| `resources/read` | 转发给本应用的 MCP server |
| `ui/message` | 当 `appMessages: "allow"` 时进入对话；有速率限制（10 次/分钟/视图） |
| `ui/open-chat` | Cuby 扩展，仅全页应用：当 `appMessages: "allow"` 时打开宿主 AI 聊天面板；可选的 `message` 会作为应用消息发送，可选的 `context` 对象会附加其上（见“告诉 agent 屏幕上是什么”）。只打开面板时省略 `message` —— 带上它，宿主会代表用户发送，并显示为用户自己的一轮。先检查 `hostCapabilities.chatPanel`。应用收不到助手回复。 |
| `ui/open-link` | 需要 `capabilities.openLinks`；会请求确认 |
| `ui/download-file` | 需要 `capabilities.downloads`；走原生保存对话框 |
| `ui/request-display-mode` | `inline` / `fullscreen` |
| `ui/update-model-context` | 保存应用视图快照，并在下次面板消息时一并发送（≤ 2 KB，仅 JSON） |

### 告诉 agent 屏幕上是什么

面板发送的每条消息都带 `{ appId, name, viewId }`，以及（当应用上报过时）一份 `view` 快照。正是这份快照让“重命名这个”能工作：没有它，模型只有对话记录，只能猜用户指的是哪条笔记。

两种提供方式：

- `ui/update-model-context` 传一个 JSON 对象 —— 保留到下一次面板消息，然后丢弃。在选中项、筛选条件或打开的记录变化时调用。`{ context: {...} }` 和裸对象都接受。
- `ui/open-chat { message, context }` —— 只给这一次请求附加快照，不改变后续消息上报的内容。

约束：仅 JSON（函数、`undefined` 和循环引用会在往返中被剥掉），序列化后最多 2 KB。超出时宿主会压缩快照而不是丢弃 —— 长列表保留前几项，长字符串被截断，键保持完整，并告知模型快照被缩短。无论哪种情况，都发 id 和标签，而不是整个记录集。

把 `message` 和 `context` 分开。`message` 是用户本来会打的那句话，所以它只承载意图（“给这个列表建议一个短标题”），绝不要复制数据 —— 同一份列表已经在 `context` 里，消息里再放一份会在列表一变化时就过期。

宿主会把它变成模型每轮上下文里的一行额外信息，与已有的“当前应用”行并列。它只作用于那一轮，不会重放进后续轮次，所以用户移动位置时要重新发送。

### 应用聊天文案

没有历史记录的面板会显示一句话，以及可选的一些起始提示。两者都来自 manifest：

```json
{
  "chat": {
    "intro": "A tiny notes app. Ask Cuby to jot something down, tidy the list, or summarize it.",
    "starters": [
      "Create a note for my today's meeting",
      "Summarize these notes",
      "Find duplicate notes"
    ]
  }
}
```

- `intro` 是空状态。没有它时，面板回退到 `description`，再回退到宿主的通用文案。
- `starters` 在下面按行渲染。点击其中一条会**填入输入框**并聚焦；用户仍需自己按发送。起始提示是模板 —— 人们经常先改一个词再发 —— 把发送权留给用户，对话记录里就永远不会出现他们没写过的话。
- 不做翻译：用你 UI 使用的语言写文案。

这些字符串是给人看的。它们不会被注入模型上下文 —— agent 通过工具、视图快照，以及（对 MCP 原生描述而言）server 的 `initialize` instructions 了解一个应用。最后这条路径尚未接通：宿主目前会丢弃 `initialize` 结果，所以模型仍然只能看到工具名和描述。让 manifest 文本进入提示词会成为绕过工具的第二道门。

### 宿主上下文

宿主上下文包含 `theme`、`styles.variables`（由 Cuby 设计 token 映射而来）、`displayMode`、`availableDisplayModes`、`containerDimensions`、`locale`、`timeZone`、`platform: "desktop"`、`deviceCapabilities` 与 `safeAreaInsets`。把 `styles.variables` 应用到你的文档根节点；不要硬编码 Cuby 的颜色。

`safeAreaInsets` 在 v1 中**保留，且四条边始终上报 `0`**。宿主为自己预留窗口顶部条带 —— Windows 的标题栏按钮、macOS 的红绿灯，以及拖拽区域 —— 应用框从它下方开始，所以你的框没有任何部分被遮挡，也没有任何需要避让的东西。不要自己加标题栏 padding。

`containerDimensions` 描述的是应用真正拿到的框，而不是窗口：当宿主把 AI 聊天面板停靠在应用旁边时它会缩小，框被调整大小时会通过 `host-context-changed` 重新发布。按它来布局，而不是假设整个窗口。

### CSP（Content Security Policy） 与网络

宿主会向 HTML 注入默认拒绝的 CSP：

```text
default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
img-src data:; base-uri 'none'; object-src 'none'; form-action 'none'
```

只有 `ui.csp.connectDomains`、`resourceDomains`、`frameDomains` 与 `baseUriDomains` 会追加允许的源。需要网络请求的 UI 必须在 manifest 中声明该源。

### 显示模式与尺寸

`ui/request-display-mode` 在 v1 支持 `inline` 与 `fullscreen`。宿主会带上新的 `displayMode` 发送 `host-context-changed`。应用可以通过 `ui/notifications/size-changed` 上报高度；宿主会把它应用到 iframe。

`containerDimensions` 是 `{ width, maxHeight }`，单位为像素。内联时是固定的对话预算，`800 × 640`。全屏时是框的实测宽度，以及窗口中它下方剩余的高度，窗口被缩放时宿主会再次发送 `host-context-changed`。全页应用页面则上报 `{ width, height }` —— 页面框自身的实测盒子，已经排除了标题栏条带与停靠的聊天面板。

### 大结果

超过 256 KiB 或包含图片的工具结果会被外置到 `${APP_DATA}/views/<viewId>/`。对话记录中保存 `resultRef`；视图挂载时，宿主调用 `view/result` 恢复完整载荷，再发送 `tool-result`。应用应同时处理内联结果与恢复结果。

## 开发与测试

在你复制出来的应用上迭代：

```sh
CUBY_DEV_APPS="$PWD/apps/my-app" npm run dev:desktop
```

新应用的手工检查清单：

- 工具以 `mcp_<app>_<tool>` 注册并对模型可见；
- 应用视图能渲染，并在活动簇收起后保持可见；
- iframe 能通过 bridge 调用白名单内的工具；
- `ui/message` 以带应用 id 的用户消息出现；
- 声明能力后，`ui/open-link` 会请求确认，`ui/download-file` 会打开保存对话框；
- 切换 Cuby 明暗主题会发送新的宿主上下文，UI 随之更新；
- 超大结果在刷新后仍能恢复。

常用命令：

```sh
npm run apps:list
npm run apps:build
npm run test:apps            # manifest validation + staging
npm --prefix App/memmy-agent test -- tests/apps   # host-side app tests, runs apps/fixture
```

## 构建选择与暂存

在 `cuby.apps.json` 中选择应用：

```json
{ "schemaVersion": 1, "apps": ["example-notes"] }
```

或在命令行/环境变量中选择：

```sh
CUBY_APPS=example-notes npm run apps:build
node scripts/apps/build-apps.mjs --apps example-notes --out dist/apps
npm run apps:list
```

选择优先级为 CLI `--apps` > `CUBY_APPS` > `cuby.apps.json`。`*` 选择所有被发现的应用；显式空的 `CUBY_APPS` 表示一个都不选。

构建会：

- 校验每个 manifest；
- 检查目录名与 `manifest.id` 一致；
- 检查每个 `ui.resources[].entry` 存在；
- 检查 `server.command` 有当前 `process.platform-process.arch` 的条目；
- 在声明了 `build.ui.command` 时运行它，并检查 `build.ui.output`；
- 把 `app.json`、server/UI/assets 以及含版本与 SHA-256 哈希的 `registry.json` 暂存到 `dist/apps/<id>/`；
- 跳过无法在当前平台运行的应用；设置 `CUBY_APPS_STRICT=1` 则改为失败。

### 上传 zip 包

用户也可以在侧栏「+」里直接安装 zip，不必进 `cuby.apps.json`。完整的打包、裁剪、自检与排错流程见
[打包与分发](./app-packaging-guide.zh-CN.md)；下面只列安装器接受的边界。打包时注意：

- `app.json` 放在包根目录，或放在唯一的顶层文件夹里（`zip -r app.zip my-app/` 的形状），两者都接受。
- 上限：zip 256 MB、解压后 1 GB、20000 个文件。带 embeddable Python 加 pandas/scipy 的包通常是 1 万到 1.5 万个文件、600 MB 上下，仍在范围内。
- Unix 权限位会保留。包内的 `bin/python3` 需要可执行位：先 `chmod +x` 再压，或用 `zip -y` 保留属性；否则 macOS/Linux 上会因 `EACCES` 起不来（Windows 不看权限位，所以本地测不出来）。
- 允许包内的相对符号链接，例如 `libpython3.12.so.1 -> libpython3.12.so.1.0.0`。解包后逐个解析：绝对路径、`../` 越界、以及 `a -> b -> /etc` 这类链式逃逸一律拒绝。Windows 上目录链接会退化为 junction（不需要开发者模式），文件链接需要开发者模式或管理员权限，创建不了就直接报错，不会悄悄变成目录。
- `.DS_Store`、`__MACOSX/` 这类垃圾项会被忽略。
- 声明了 `runtime.version` 时，安装会真的执行一次解释器（`--version`）核对版本：不符或报不出结果直接 400，而不是装完后在侧栏留红点。校对只对 `kind` 为 `python` / `node` 生效；`binary` 视为不透明产物，跳过。

## 安全规则

- 在 v1 中 app server 是可信的构建时代码。没有 OS 沙箱时不要安装第三方应用包。
- UI iframe 只开放 scripts 沙箱；没有同源访问。
- 网络访问通过注入的 CSP 默认拒绝；只允许 `ui.csp` 声明的域。
- 反向工具调用按应用白名单；不可能跨应用调用。
- `ui/message` 需要 `"allow"`，有速率限制，并在对话记录中标记为应用发起。
- `ui/download-file` 与 `ui/open-link` 需要对应能力；下载有大小限制，并通过原生对话框保存。
- 不要把密钥放进 `app.json`、`server.args` 或 UI 代码。声明 `credentials`，由宿主注入值。

## 故障排查

| 症状 | 检查 |
|---|---|
| `Invalid app manifest` | 严格字段、未知占位符、重复的 `ui.resources` URI、明文密钥、没有 session scope 却使用 `SESSION_WORKSPACE` |
| 应用工具缺失 | `server.command` 的平台条目、`cwd`、可执行文件路径、server stdout 污染、凭证；在 agent 日志中查看 `[apps]` |
| `app 宿主不可用` / App host unavailable | 该对话没有可用的 WebSocket 连接，或 agent 没有暴露 `app_bridge` |
| iframe 空白 | `resources/read` 返回 `text/html;profile=mcp-app`；`ui/initialize` 握手；CSP 拦住了网络请求 |
| `ui/message` 被拒绝 | `appMessages` 不是 `"allow"`、内容为空，或触发了 10 次/分钟限制 |
| `chat panel is not allowed` | 应用在没有 `capabilities.appMessages: "allow"` 的页面里调用了 `ui/open-chat` / `ui/message` |
| `chat panel is unavailable` | 视图不是以全页形式渲染的；只有 `layout: "page"` 才有面板，内联视图必须走 `ui/message` 的正常聊天路径 |
| `ui/open-link` / 下载被拒绝 | 声明 `capabilities.openLinks` / `capabilities.downloads` |
| 超大结果不可见 | 检查 `${APP_DATA}/views/<viewId>/result.json`；宿主通过 `view/result` 恢复 |
| 会话状态在多个对话间串了 | 使用 `scope: "session"`；不要在 `global` server 里共享状态 |
| 应用状态是 `failed`，错误只说「启动后立即退出」 | 看 `<userData>/logs/apps/<id>.log`：应用自己的 stderr 全文在那里，界面里只显示尾部 4 KB |
| 安装被拒，提示版本不符 | 包内解释器版本与 `runtime.version` 不一致；`python -V` / `node -v` 复核，或修正 manifest |

应用启动失败的完整原因写两处：界面上的应用状态带 stderr 尾部与日志路径，agent 日志里是 `[apps] <id> failed to start`。日志文件在 `<userData>/logs/apps/<id>.log`（默认 `~/.cuby/logs/apps/`），单个应用超过 2 MB 会轮转成 `.log.1`，只保留一代。

## 版本与兼容性

- `schemaVersion` 是 manifest 结构版本（`1`）。
- `engines.cuby` 用 Cuby 版本约束应用；不满足的应用会被禁用并给出原因。
- MCP Apps 协议版本是 `2026-01-26`。
- `registry.json` 带 `schemaVersion` 与 `hostApiVersion`；这些字段为兼容性检查预留，但 v1 尚不拒绝不兼容的 registry，也不复验已存的哈希。
- UI 应使用 `styles.variables` 与宿主上下文，而不是 Cuby 私有 CSS 或 React 内部实现。

## 应用页面与 AI 聊天

带 `ui.resources` 的应用会出现在桌面左侧边栏。点击它会运行第一个 `surface: "home"` 入口点（或打开 `ui.defaultResourceUri`），并把应用渲染成**独立全页**。宿主负责摆放应用框，包括平台窗口装饰所占的条带，因此应用可以贴着边缘绘制而不与原生控件冲突。这条路径不启动模型轮次、不创建可见对话、也不写对话记录。页面内部使用一个隐藏的 bridge 对话来完成 `tools/call` / `resources/read`；应用看不到这个对话。

```json
"entryPoints": [
  {
    "surface": "home",
    "title": "My App",
    "action": { "kind": "tool", "tool": "list_notes", "arguments": {} }
  }
]
```

`ui/open-chat` 是 Cuby 宿主为页面“AI 聊天”入口提供的扩展。当应用声明 `capabilities.appMessages: "allow"` 时，应用可以调用 `ui/open-chat`（可选带 `{ message }`）打开宿主聊天面板。全页应用里的 `ui/message` 也会打开面板并发送消息。

面板本身是宿主 UI，不是应用 UI：应用不能给它设样式、调尺寸或读取内容。它停靠在应用框右侧，所以面板打开时 `containerDimensions` 会变窄。用户可以在 260 到 900 CSS 像素之间调整它（默认 420），并且宽度会跨重启记住。这些都不会触及应用自己的文档。

可用性并非普遍存在，所以要探测而不是假设：

- **仅全页应用。** 内联渲染在对话里的 UI 没有面板，那里 `hostCapabilities.chatPanel` 不存在。
- **还需要 `appMessages: "allow"`。** `ui/initialize` 只在应用真能用时才会声明 `chatPanel`；否则探测会报出一个一用就抛错的能力。

在上述条件不满足时调用 `ui/open-chat`（或页面里的 `ui/message`）会失败，错误为 `chat panel is not allowed`（缺少 `appMessages: "allow"`）或 `chat panel is unavailable`（该布局没有面板）。

面板里的对话是带应用来源标记的普通对话：

- 宿主只在面板打开时创建可见对话；应用消息带来源标记并受限速。应用收不到助手回复，v1 也没有 `chat/send` 或 `chat/subscribe` API。
- 该对话会出现在侧边栏最近列表中，用应用名加应用徽标标注，并且离开应用页面后仍然存在。点击该行会像其他任务一样打开对话。该行的“在应用中打开”操作会带着同一个对话（含历史）回到应用页面并在面板中恢复，因此从应用里开始的对话之后还能在那里继续。如果应用页面打开失败，该操作可以重试而不丢失对话。
- 宿主还会按应用记住该应用页面最后真正交谈过的对话，因此从侧边栏重新打开应用时会续接那段对话，而不是开一个空对话。从对话卡片打开页面属于借用视图，在有人在那里发消息之前不会移动该指针。

面板打开期间，对话拥有这个页面。在其中产生的工具结果会更新已挂载的应用，而不是往对话记录里加卡片 —— 机制见上文“在框外产生的结果”。关闭面板后结果回到卡片路径。设计理由与剩余缺口见 `docs/superpowers/specs/2026-11-29-cuby-app-chat-binding-design.md`。

## v1 不包含

- 运行时安装、签名与更新
- app server 的 OS 级沙箱
- 设置入口点、应用 skills 与共享 UI 组件库

  `skills[]` 在 manifest schema 中存在，但在 v1 是**静默无效**的：宿主的 skill 加载器只扫描 workspace 与 builtin 根目录，因此应用包里附带的 `SKILL.md` 永远不会被发现。该字段为兼容性保留，不是可用功能 —— 应用通过工具描述以及（接通后的）`initialize` instructions 教 agent 如何使用它。
- 应用驱动的聊天 API（`chat/send` / `chat/subscribe`）
- Manifest `dev` 覆盖（用 `CUBY_DEV_APPS`）
- 可见的应用状态面板
- 在应用包内打包 Python/Node 运行时
- 用 electron-builder 打包 `dist/apps`
- FinanceBuddy 迁移

## 参考

- 完整设计：`docs/superpowers/specs/2026-11-21-cuby-app-packages-design.md`
- 可运行代码：`apps/example-notes`（演示）与 `apps/fixture`（`App/memmy-agent/tests/apps/` 使用的测试替身）
- 构建脚本：`scripts/apps/build-apps.mjs`
- MCP Apps 规范：`2026-01-26`（SEP-1865）
