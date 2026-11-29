# app 与 app chat 的绑定 — 设计与实施记录

- 日期：2026-11-29
- 状态：A（身份）、B（路由）、C（语境）、app 自述（§7.6）均已实现；§8.1 三条策略待讨论
- 相关：`docs/apps/app-dev-guide.md`（宿主契约）、`docs/superpowers/specs/2026-11-21-cuby-app-packages-design.md`
- 代码：`App/frontend/desktop/src/app/app-page-storage.ts`、`App/frontend/desktop/src/app/live-app-views.ts`、`App/frontend/desktop/src/app/app-view-host.tsx`、`App/frontend/desktop/src/app/app-view-bridge.ts`、`App/frontend/desktop/src/app/agent-runtime-bridge.tsx`、`App/frontend/desktop/src/pages/app-page.tsx`、`App/frontend/desktop/src/pages/app-page-chat.ts`、`App/frontend/desktop/src/pages/agent-thread-messages.tsx`、`App/memmy-agent/src/apps/context.ts`

## 1. 背景

Cuby 的 app 最初是为了解决垂类问题：一个带 UI 的 MCP app。Cuby 想加的不是"再做一个聊天框"，而是让 app 借助 Cuby 的 app chat（agent），让 AI 真正操作 app、与 app 集成。

这份文档把这件事收敛成一个定义，并按定义列出缺口和改动顺序。契约细节仍以 `docs/apps/app-dev-guide.md` 为准，这里只记设计判断和阶段性实现。

## 2. 定义

> Cuby 的 app 是一个垂类领域的自洽封装：一份领域状态、一个工具面、一个界面面，装在可发现的包里。它单独打开就是可用的产品；接上 agent，只是多了一个用自然语言操作它的入口。

三个可检验的性质：

1. **自足**：不连 agent 也能用。UI 是领域模型的表达，不是 agent 的前端外壳。反过来，如果一个 app 的界面只是把对话再渲染一遍，它不是 app。
2. **单一真相**：UI 和 tools 是同一份 state 的两个投影，UI 不持有真相，真相在 app server。这条决定"AI 操作 app"和"用户操作 app"不会打架。
3. **入口封闭**：agent 只能通过 tools 进入，没有别的后门。所以"AI 能操作 app 到什么程度"等于工具面的表达力。

配套地：

> app chat 不是"嵌在 app 里的聊天框"，而是绑定在一个 app 实例上、以该 app 的领域状态为语境的 agent 会话。

它存在的理由不是聊天，是三件事：意图 → 操作、状态 → 语境、结果 → 回落到 app。

## 3. 闭环的四条边与现状

| 边 | 诊断时 | 现在 |
|---|---|---|
| 用户意图 → chat | 有。`ui/message` / `ui/open-chat`，只传文本，拿不到回复 | 同左 |
| chat → agent | 有。一次普通 turn，带 `webui_app_context` | 同左 |
| agent → app | 半条。只有 `tools/call`；产物是 transcript 里一张新卡片，不是改动当前页 | **已补**（§6）：面板打开时结果直接推进已挂载的页面 |
| app 状态 → UI / agent | 缺 | UI 方向已补（§6），进 agent 方向也已补（§7） |

具体表现（诊断时）：

- **改了状态，页面不知道。** 工具调用走 `MCPToolWrapper → AppViewStore.create()`，产出一个新的 view 事件进当前 chat。已挂载的 iframe 只在自己创建时收过一次 `tool-result`，之后没有任何推送通道（websocket 上与 app 相关的事件只有 `apps_open` / `app_bridge`，全是请求-响应）。**已由 §6 修复。**
- **模型不知道你在看什么。** 面板消息只带 `{ appId, name }`，runtime 里就是一行 `Active Cuby app: X (id). prefer its tools`（`App/memmy-agent/src/apps/context.ts`）。`ui/update-model-context` 被 ack 后丢弃。
- **"这个 app 的对话"没有唯一身份。** 侧栏打开时是 `bridgeChatId`（隐藏）+ 首次开面板再新建一个；从聊天卡片打开时两者塌缩成一个。

## 4. 关键决策

| # | 决策 | 理由 |
|---|---|---|
| D1 | 一个 app 记一个"最近会话指针"，而不是永久锁死一个 chat | 三扇门要进同一个房间，但不能禁止用户开新对话；指针只解决"回来时回到哪儿" |
| D2 | 面板打开时，那一轮工具结果不再在对话里出卡片，改为更新已经挂载的页面 | 全页已经有了那个 UI，聊天里再出一张同数据的卡片既重复又让"AI 干了什么"只发生在对话里 |
| D3 | 推送复用既有的 `ui/notifications/tool-input` + `ui/notifications/tool-result`，不发明新通知 | 见 6.2：`resources/subscribe` 是 server→client，到不了 iframe；而这对通知的语义本来就是"这个 app 的工具跑了，结果如下" |
| D4 | 保留 trace 行替代整张卡片 | 对话历史仍需可追溯，否则用户以为 AI 没反应 |
| D5 | 面板开关仍是一次性意图，不持久化 | 现有的 `openPanel` strip 是有意为之（见 `app-page-storage.test.ts`）；持久化的是会话身份，不是面板开合 |
| D6 | 分流判定在前端做，服务端照旧 `AppViewStore.create()` | 服务端不知道"用户眼前有没有这个 app 的全页"；保留 view 也让历史、重新挂载、无页面时的卡片都还能拿到数据 |
| D7 | 视图快照跟消息走，不跟会话走：每条面板消息带一份，只对那一轮生效 | 快照描述的是"此刻"，一次上报永久有效会让模型对着过期屏幕说话 |

## 5. A · 身份（已实现）

### 5.1 存储

`app-page-storage.ts` 新增：

- key：`memmy.appChatSessions`，值是一个 `{ [appId]: chatId }` 映射，上限 32 条，超出时丢弃最久未被指向的 app。
- API：`readStoredAppChatId` / `writeStoredAppChatId` / `clearStoredAppChatId`。
- 读取时容错：非对象、非字符串值一律忽略；写入失败（配额）返回 `false`，不抛。

### 5.2 指针何时更新

| 入口 | 行为 |
|---|---|
| 侧栏打开（`origin = "entry"`） | 面板解析出 chat 后立刻写入指针——侧栏没有自己的 chat，不记就永远是新的 |
| 聊天卡片"整页打开"（`origin = "chat"`） | 只借看：面板用那个 chat，但**不写指针**；用户在面板里真正发出第一条消息时才写 |
| 最近任务 "Open in app" | 面板用那条 chat，发消息时写指针 |

这条规则的用意：三天前某个任务对话里出过一张卡片，今天点开看一眼，不应该把 app 的会话指针改到那个无关的对话上。

### 5.3 恢复与校验

`resumablePanelChat()`（`pages/app-page-chat.ts`）：

1. 读指针，没有则返回 null，走新建 chat。
2. 在 `state.agent.tasks` 里找该 chat：找到就返回 `{ chatId, sessionKey }`。
3. 任务列表为空 → 视为"还没加载"，信任指针（`sessionKey` 为 null，由 client 用 `chatIdToSessionKey` 兜底）。
4. 任务列表非空且找不到 → 指针已失效，清掉，走新建 chat。

`openPanelChat()` 新增 `resumeChatId`：非空时 attach + 订阅并返回 `isNewChat: false`，不新建。`origin = "chat"` 的优先级仍高于指针——用户是从那个对话进来的。

### 5.4 历史填充

面板读取非当前 chat 的消息走 `state.agent.messagesByChatId`，所以恢复的会话必须显式水合。用 `hydrateAgentThreadInBackground()`（`app/agent-runtime-bridge.tsx`）灌入 `messagesByChatId`，不切换主聊天的 `currentChatId`——app 页面打开面板不应该顺手改掉主聊天窗口的选择。

### 5.5 建会话必须是幂等的

面板打开时会调用 `resolvePanelChat()` 解析"这个 app 现在该用哪个会话"。这个函数是 `useCallback`，依赖 `state.agent.tasks` 等，**每次相关状态变化都会换一个新引用**；而 `AppChatPanel` 的 ensure effect 把 `onEnsureChat` 放进了依赖数组。于是首次打开时，只要在 `newChat` 返回前发生一次重渲染（attach 后的 history / queue snapshot 都会触发），effect 就重跑并再要一个 chat——socket 上 `pendingNewChat` 只允许一个，第二个直接被拒：`newChat already in flight`。

修法是把"建会话"当成幂等操作：`panelChatInFlightRef` 持有第一个 promise，后来的调用者直接等它；另外配一个 `panelChatEpochRef`，视图切换时自增，晚到的结果不再写回已经换掉的面板（否则旧 app 的 chat 会显示在新 app 的面板里）。

### 5.6 未做

`(appId, viewId) ↔ chatId` 活视图登记表**没有**随 A 一起做：它唯一的消费者是 B 的分流逻辑。它在 B 里实现了，但形态与最初设想不同——不是 redux state，而是一个进程内登记表（见 6.1）。

## 6. B · 路由（已实现）

目标：AI 改了状态，眼前这个页面当场变，对话里只留一行 trace。

### 6.1 活视图登记表

`app/live-app-views.ts`，模块级 `Map<viewId, registration>`：

```ts
registerLiveAppView({ viewId, appId, chatIds, onChange }): () => void
findLiveAppView(appId, chatId): registration | null
isAppViewLive(appId, chatId): boolean
routeLiveAppToolResult(event, fallbackChatId?): void
subscribeLiveAppViews / liveAppViewsRevision   // 给 useSyncExternalStore
```

- **登记条件**：页面已挂载（iframe 的 HTML 已就绪）**且**面板打开并解析出 chat。`AppViewHost` 收一个新的 `liveChatIds?: string[]`，只有 `layout="page"` 的宿主会传。
- **`chatIds` 是必需的**。登记的是"这个会话现在有一张活页面"，不是"这个 app 有活页面"。没有 chat 就不匹配，结果继续走卡片——否则主聊天里问一句，卡片会莫名消失，而用户并没有在看 app 页。
- 面板关闭 → 注销 → 后续结果回到卡片路径。
- 不做持久化：它描述的是"此刻屏幕上有什么"。

### 6.2 推送通道

`resources/subscribe` 在这里帮不上忙：MCP 里它是 client 订阅、**server 发**通知，方向是 app server → 宿主，进不了 iframe。iframe 那一侧只有 `ui/*` postMessage 这条通道。

所以推送复用既有的一对通知，语义也正好对得上（"这个 app 的工具跑了，结果是这个"）：

```
ui/notifications/tool-input   { arguments }
ui/notifications/tool-result  <CallToolResult>
```

即首次挂载时 `AppViewBridge` 已经在发的那两条。没有新协议，app 不需要认一个新方法名。

两个实现细节：

- 如果 app 还在 `ui/initialize` 阶段，宿主收到的推送会被它丢掉。`AppViewHost` 用一个 `pendingUpdateRef` 存最新一条，`onInitialized` 之后再发。
- 契约（写进 `docs/apps/app-dev-guide.md`）：**发来的 `tool-result` 如果不是自己发起的调用，应当当作"状态变了"的提示**——能直接应用就应用，不能就重读自己的状态。示例 app 就是这么处理的（`apps/example-notes/ui/index.html` 的 `applyNotes`）。

### 6.3 卡片怎么消失

服务端照旧 `AppViewStore.create()`（D6），所以事件里仍然带着 `app`。消失发生在渲染层：`agent-thread-messages.tsx` 的 `AppViewList` 过滤掉 `isAppViewLive(view.appId, chatId)` 的视图，并用 `useSyncExternalStore` 订阅登记表，面板开关时立即重算。

这样做的好处是历史仍然完整：重新打开一个没有活页面的聊天，卡片还在；面板关掉以后新产生的结果也照常出卡片。

### 6.4 trace 行

`tool_events` 原样进 reducer，所以那行 trace（`Called mcp_notes_add_note`）本来就在，不需要额外拼文案。"点回页面"没有做：面板就贴在页面上，跳转是多余的。

### 6.5 与最初计划的差异

| 计划 | 实际 | 原因 |
|---|---|---|
| 服务端分流，不 `create` 新 view | 服务端照旧 create，前端决定卡片可见性 | 服务端不知道屏幕状态（D6）；保留 view 让历史与重新挂载都能用 |
| `resources/subscribe` 推送 | 重发 `tool-input` / `tool-result` | 方向不对，到不了 iframe（6.2） |
| 灰度：未声明订阅的 app 退回卡片 | 不需要 | 所有 app 走同一条 `tool-result` 路径，天然向后兼容 |
| 轻量 trace 带"已在 X 中更新 N 项" | 沿用现有 trace 行 | 现有行已经是"一行"，且页面就在旁边 |

## 7. C · 语境（已实现）

目标：让模型知道"你在看什么"，从而把"第三条"、"改成蓝色"这类指代落到具体对象上。

### 7.1 数据形状

`webui_app_context` 从 `{ appId, name? }` 扩成：

```ts
{ appId: string; name?: string; viewId?: string; view?: Record<string, unknown> }
```

`view` 是 app 自定义的快照（选中项、筛选、当前页……），宿主不解释它的键。

### 7.2 两个来源，一个出口

| 来源 | 生效范围 |
|---|---|
| `ui/update-model-context` | 持续：存到 `modelContextRef`，之后每条面板消息都带 |
| `ui/open-chat { message, context }` | 一次性：存到 `pendingAppContextRef`，只作用于这一条消息，发完清空 |

`appContextForMessage()`（`pages/app-page.tsx`）是唯一的出口：`pending ?? live`，再补上 `appId` / `name` / `viewId`，交给 `sendPanelUserMessage`。

清空时机：换视图（`view.viewId` 变化）、面板关闭、消息发送成功。前两条是防止陈旧快照跟着走——三秒前选中的那条笔记不该描述下一句话。

### 7.3 上限与净化

快照是 prompt 文本，每条面板消息一份，所以有两道同样的限制（前端 `app-view-bridge.ts`、agent `apps/context.ts`）：

- 只保留 JSON 数据：过一遍 `JSON.parse(JSON.stringify(...))`，函数、`undefined`、原型、getter 全部消失。
- 序列化后 **≤ 2000 字符原样发送；超了先压缩，而不是整份丢弃**：保留全部键，只对数组截项（10 → 5 → 3）和对**数组内**的字符串截断（120 → 80 → 50 字符）。压缩成功时 runtime 多一行提示"快照被缩短过，总数看 app 自己的字段"。
- 唯一的例外：如果体积主要来自**顶层单个超长字符串**（比如 app 直接把一篇文档塞进 `summary`），仍然整份丢弃，只留 `appId` / `viewId`。因为截断一段正文只会给模型半句话，而截断一个列表仍然能指认"第几条"。

前端（`app-view-bridge.ts`）与 agent（`apps/context.ts`）执行同一套规则和同一个上限，否则前端会先把快照丢掉，agent 侧的压缩根本没有机会运行——这正是手工验证时踩到的坑：example-notes 的 20 条快照序列化后是 2057 字符，刚好越过 2000，于是模型什么状态都没拿到。

### 7.4 runtime 行

`appContextRuntimeLines` 从一行变成最多三行：

```
Active Cuby app: Example Notes (example-notes). For requests about this app, prefer its tools (names starting with mcp_example-notes_) and do not reinterpret app or note content as reminders.
The user is looking at Example Notes view v-42. Resolve references like "this one" or "the selected item" from the state below, not from earlier messages.
App view state (JSON, app-defined keys, snapshot taken when this message was sent): {"noteCount":3,"notes":[{"id":"1","text":"milk"}]}
```

第三行带"snapshot taken when this message was sent"，是因为它不进历史：`appContextRuntimeLines(msg.metadata)` 只对当前这条用户消息生效，后续 turn 不会重放。这也意味着用户移动之后必须重新上报，而不是一次上报永久有效。

快照被压缩过时，后面再多一行：

```
The snapshot above was shortened to fit the prompt budget (long lists and strings cut); prefer the app's own total fields over counting entries.
```

### 7.5 未做

- 主聊天窗口里的消息不带 `webui_app_context`（只有面板带）。从最近任务列表点进一条 app 会话时，模型仍然只靠历史文本。
- 快照没有结构化 schema。app 报什么键就是什么键，宿主不校验，所以"resolver"仍然依赖模型读 JSON。
- `ui/update-model-context` 的响应只是一次 ack 加存储，没有回传给 app 确认"宿主理解了"。

### 7.6 app 自述（chat copy）

面板空状态原本只有一句和 app 无关的「开始和 Cuby 对话」，用户不知道这个 app 能问什么。manifest 增加一个 `chat` 段：

```json
"chat": {
  "intro": "A tiny notes app. Ask for a summary, a better title, or a cleanup.",
  "starters": ["Suggest a short title", "Summarize these notes", "Find duplicates"]
}
```

- `intro` ≤ 200 字符，缺省回落到已有的 `description`，再缺省用宿主文案。所以只写 `description` 的老 app 也能受益。
- `starters` 1–4 条、每条 ≤ 80 字符。渲染成空状态下的行，**点击只填入输入框并聚焦，不自动发送**。理由与 §5.5 是同一个：`ui/open-chat` 带 `message` 会把 app 的句子变成用户的消息，starter 若不拦住，等于把这个问题又引回来一次。
- 单语。宿主不翻译，app 按自己 UI 的语言写。

边界：这段文字**只给人看，不进模型上下文**。agent 认识 app 的途径仍然是 tools、视图快照，以及（MCP 原生的）`initialize.instructions`——最后这条目前还没接线，见 TODO-4。manifest 文案若能进 prompt，就成了绕过 tools 的第二扇门。

## 8. 非目标

`skills`、settings 入口、多 entryPoint、`appMessages: "ask"` 的确认流、运行时安装/签名、OS 级沙箱——这些是平台化，不在本轮。

### 8.1 待讨论（TODO）

TODO-1 到 TODO-3 不是"接通一条边"，而是策略选择。手动验证后确认它们不影响 A/B/C 的可用性，先标 TODO，等产品层面讨论后再决定要不要做、做成什么样。TODO-4 不是策略选择，是一条本轮明确留白的线——它比 §7.6 那几句人情话更值得做，但会改到模型上下文，不塞进这一轮。TODO-5 是"决定不做、但契约里已经有个钩子"的边界，要写清楚免得下一个人以为它可用。

- **TODO-1 编辑冲突**：用户在页面上手动编辑、agent 同时改同一条记录时怎么合并。宿主只负责通知，合并策略归 app；但现在没有"agent 改动带着版本号"这类信息，app 无法判断自己手里的编辑是否已经过期。
- **TODO-2 不可逆操作确认**：删除、改期、记账这类操作是否要用户先确认。v1 直接执行；`appMessages: "ask"` 也没有确认流。若要做，落点应该在工具调用层而不是 UI 层，否则模型换个工具就绕过了。
- **TODO-3 会话数量**：一个 app 只记一个"最近会话指针"，历史会话仍在最近任务列表里，但 app 页内没有切换入口。要不要做多会话、保留几个、怎么命名，都未定。
- **TODO-4 `initialize.instructions` 没有接线**：MCP 服务在 `initialize` 里返回的 `instructions`，是"这个 app 是干什么的、什么时候该叫我"的官方通道，也是文档里唯一允许 app 自述进入模型上下文的地方。现在这条线是断的：`core/agent-runtime/tools/mcp.ts` 的 `connectMcpServer` 把 `initialize()` 的返回值直接丢掉——只从里面取 tools / resources / prompts，`McpServerConnection` 也没有字段承载 `instructions` 和 `serverInfo`，所以模型只能靠工具名和工具描述猜这个 app 的用途。
  要做的话是三段，不是一处：
  1. **取**：连接时保存 `instructions`（截断，比如 2k 字符）和 `serverInfo.title`，挂到连接对象上，app 重启时重取。
  2. **用**：只对"当前活着的 app"注入（`appContextRuntimeLines` 那条通道，和视图快照同源），不要全量注入——装了十个 app 就是十段自述，prompt 直接爆。
  3. **信**：app 的 `instructions` 是第三方文本，优先级低于 system/developer，只能当背景说明，不能当指令执行；同时 `instructions` 里出现越权要求时要有兜底（与 §7.6 的"manifest 文案不进 prompt"是同一个防线，只是这条门是 MCP 标准开的，所以要更小心地开）。
  与 manifest `chat` 的分工要写清楚：`chat` 给人看，`instructions` 给模型看，两条线不能互相顶替——这也是这一轮 `intro` 只进 UI、不进 prompt 的原因。
- **TODO-5 app 提供的 skills，app chat 调不了**：结论先写死——v1 不支持，且不建议支持成"app 自带 SKILL.md 被全局加载"。现状是三处都断：`AppManifestSchema` 里有 `skills: [{ path, readonly? }]`，但 `App/memmy-agent/src` 里没有任何代码读 `manifest.skills`，写了等于静默空操作；`SkillsLoader` 的 roots 写死为 `<workspace>/skills` 与内置 skills 目录，app 包目录不在其中；app server 的 MCP `prompts` 虽然被 `connectMcpServer` 采到，但 `startEntry` 只把 tools 包成 `MCPToolWrapper`（`manager.ts:538`），prompts 直接丢弃（全局 MCP 路径至少还包成工具，`mcp.ts:898`）。
  为什么不做：tool 是"可调用的动作"，有 schema、有返回、有审计点；skill 是"写进上下文的一段话 + 可选脚本"，改的是模型的行为方式。让 app 提供 skill = 让第三方包往 system 区域写任意长度文本，比 TODO-4 的 `instructions` 宽得多（后者一段、可截断；前者 N 段、可带脚本）。而 app 的表达力目前够：工具名 + 描述给动作，`instructions` 给自述，视图快照给状态。真缺的"怎么组合多个工具干一件事"，属于 agent 侧策略，落在 `memory.skills` 的"智能习得"里，不由 app 分发。
  若将来一定要做，形态必须是这样：命名空间 `app-skills/<appId>/<skill>/SKILL.md`，summary 只出 `appId:skill` 一行，正文等模型显式请求再加载；信任级低于 workspace / user skills，禁止 `always` 常驻，脚本执行仍受 `skill_script_requires_sandbox` 约束；app 卸载或禁用时整段命名空间一起消失；每 app 有数量与字符配额，且与视图快照共享注入预算。
  当下要处理的只是诚实性：schema 里那个字段标为 v1 保留（见 `app-manifest.ts` 注释与 `docs/apps/app-dev-guide.md` 的 "Not in v1"），不删——删它是破坏性契约变更，等 TODO-5 真正定形态时再一起改。

## 9. 验收

- 关掉 app 再回来 → 点 Ask Cuby，还是那个会话，历史在（A）
- 从聊天卡片整页打开 → 面板是那个对话；只是看一眼不改变指针（A）
- 会话被删后回来 → 自动新建，不会卡在空面板（A）
- 面板里说"把第三条标红" → 页面当场变化，聊天里只有一行 trace（B）
- 面板关掉，在主聊天里再让 AI 改一次 → 卡片照常出现（B 的边界）
- 接着问"改成蓝色" → 模型从快照里认出"第三条"是哪个 id（C）
- 换一个视图再问 → 快照跟着换，不会沿用上一个视图的选择（C）
