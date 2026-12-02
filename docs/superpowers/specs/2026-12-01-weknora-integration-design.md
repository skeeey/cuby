# cuby × WeKnora 自动接入设计

- 日期：2026-12-01
- 状态：待确认
- 范围：cuby backend（`App/backend`）+ 主配置文件；WeKnora 侧扩展已完成
- WeKnora 侧设计：`/home/skeeey/workspace/WeKnora/docs/superpowers/specs/2026-11-25-cuberouter-weknora-sso-design.md`

## 1. 背景与目标

cuby 用户登录 cuberouter 后，cuby backend 已经在本地保存了可续期的 cuberouter access token。现在希望 cuby 在后台自动：

1. 用这个 token 调 WeKnora 的 `POST /api/v1/auth/sso/cuberouter/exchange`；
2. 保存 WeKnora 返回的 access token 与 MCP endpoint（`/mcp/<id>` + `mcp_...`）；
3. 把它写成 cuby agent 的 `tools.mcpServers.weknora`，并让 agent 热加载；
4. 在状态里暴露成功/失败，失败不阻塞 cuby 登录。

目标：登录后/启动时自动接好，cuby 的 agent 立刻拥有 WeKnora 的只读 MCP 工具。

WeKnora 侧会在 boot 时预建组织（`provisioned_orgs`）和可选组织管理员；cuby 只负责把该组织的成员接到 WeKnora。非该组织成员/非组织用户：exchange 返回 403，cuby 只记状态/log，不写 MCP、不影响登录。

## 2. 非目标（v1）

- 桌面 UI（v1 只提供本地 API 状态/重连；UI 后续加）。
- 多组织选择器；v1 用 `organizations[0]` 或配置里的固定 `orgId`。
- 浏览器 SSO 到 WeKnora 网页。
- 主动刷新 WeKnora access token（每次 link 重新 exchange；MCP token 才是长期凭据）。
- 按设备发放 MCP token。
- 多 cuby 账号的 WeKnora 配置隔离（v1 跟随当前活跃账号；切换账号后重新 link）。

## 3. 现状（已核对代码）

- 登录：`CuberouterAccountService.login` 把 `CuberouterCredentialState`（access/refresh/expiry）写入 `AccountSessionRepository` 的 secret store；`resolveAccessToken()` 负责 15 分钟 access token 的续期。
- 组织：`client.listOrganizations(accessToken)` 返回 `CuberouterOrganization { id: string; name }`；现有逻辑固定用 `organizations[0]`。
- MCP 配置：`memmyConfigWriter.patchMcpServerConfig(name, config)` 写 `~/.cuby/config.yaml` 的 `tools.mcpServers[name]`；启动时用它写 `composio`，随后调 `memmyAgentAdminClient.reloadMcpConfig()` 让 agent 热加载（`App/backend/src/index.ts:185-200`）。**不需要重启 cuby。**
- 本地 API：Fastify 路由在 `adapters/inbound/local-api/routes/*`；登录在 `routes/account.ts`；`server.ts` 注入 services；backend 测试用 vitest。
- 配置：`memmyConfigPath` 必需；已有 `readCuberouterSettings` 这种“读顶层 YAML section”的模式。

## 4. 方案

| 方案 | 说明 | 结论 |
|---|---|---|
| A. backend 集成服务 | 登录/启动后由 backend 用本地凭据调 exchange、写 MCP 配置并热加载 | **选定** |
| B. 桌面端编排 | 前端拿不到 cuberouter token（在 backend secret store），且写配置/热加载也在 backend | 否决 |
| C. 独立 CLI/daemon | 多一个进程和配置同步，收益为零 | 否决 |

## 5. 设计

### 5.1 配置

> 修订（2026-12-02）：集成改为默认启用并内置托管地址 `https://weknora.cuberouter.com`；新增环境变量 `CUBY_WEKNORA_BASE_URL`（优先级：YAML `baseUrl` > 环境变量 > 内置默认）。`enabled: false` 仍是唯一的完全关闭开关。以下为修订后的约定。

主配置（`~/.cuby/config.yaml` 或 `CUBY_CONFIG`）新增顶层 section（可省略，省略时用环境变量或内置默认地址）：

```yaml
weknora:
  baseUrl: https://weknora.example.com   # 可选；省略时用 CUBY_WEKNORA_BASE_URL 或默认地址
  enabled: true     # 可选；默认 true，显式 false 才关闭
```

- 组织不需要配置：link 时取该用户 cuberouter 组织列表的第一个（单组织场景就是该组织）；没有组织时省略 `org_id`，进入个人上下文（WeKnora 的 `personal_enabled` 决定是否允许）。多组织选择后续再做。
- **默认启用**：未配置 `weknora` 段、配置文件不存在或 `baseUrl` 为空时，使用内置地址 `https://weknora.cuberouter.com` 并启用。**只有 `enabled: false` 是完全关闭**：不调用 exchange、不写 `tools.mcpServers.weknora`、不 reload；状态 `configured=false`。如果之前 link 过、后来显式关闭，启动时清理旧的 `tools.mcpServers.weknora` 和当前账号的 WeKnora 凭据（并 reload），避免残留旧工具。
- `CUBY_WEKNORA_BASE_URL` 在 YAML 未提供 `baseUrl` 时生效，用于本地测试（如 `CUBY_WEKNORA_BASE_URL=http://127.0.0.1:8080`）；必须是 http/https URL，末尾 `/` 忽略。
- `weknora` 这个 MCP server 名称归集成所有：手工配置的同名 server 会被覆盖/清理。

- `readWeKnoraSettings(configPath, env)`：读 YAML 并解析环境变量/默认地址；`baseUrl` 必须是 http/https；配置非法时返回状态错误，不抛到启动路径。
- 当前 cuberouter 节点 id（如 `hk`）会作为 exchange 的 `node_id`；WeKnora 侧的 `cuberouter_sso.yaml` 必须配置同一个节点 id 和该组织。

### 5.2 凭据存储

在 `AccountSessionRepository` 增加（与现有 `getCuberouterCredential` 同一套 secret store）：

```ts
interface WeKnoraCredentialState {
  baseUrl: string;
  accessToken: string;      // WeKnora JWT，约 1 小时；仅用于状态/排障
  accessExpiresAt: number;  // epoch seconds
  tenantId: number;
  tenantName: string;
  mcpEndpointId: string;
  mcpToken: string;         // 长期 MCP bearer token
}

getWeKnoraCredential(): WeKnoraCredentialState | null;
setWeKnoraCredential(state: WeKnoraCredentialState): void;
clearWeKnoraCredential(): void;
```

- secret ref：`account:<accountUuid>:weknora-credential`，purpose `weknora_credential`；按活跃账号隔离。
- 解析失败按“没有存储”处理（与现有 cuberouter 凭据一致）。

### 5.3 Link context

`CuberouterAccountService` 增加：

```ts
readLinkContext(): Promise<{
  nodeId: string;
  accessToken: string;
  organizations: CuberouterOrganization[];
}>;
```

实现复用内部 `currentOrProbedNodeId()`、`resolveAccessToken(client)`、`client.listOrganizations(accessToken)`；登录态过期时 `resolveAccessToken` 会先刷新 cuberouter token。

### 5.4 Exchange

`POST ${baseUrl}/api/v1/auth/sso/cuberouter/exchange`，10 秒超时：

```json
{
  "node_id": "hk",
  "access_token": "<cuberouter access token>",
  "org_id": 1,
  "mcp_endpoint_id": "<已保存的 endpoint id，可选>",
  "rotate_mcp_token": false
}
```

- 组织：不需要配置。取 `organizations[0]`（单组织场景就是该组织）；`id` 是字符串，转成正整数后作为 `org_id` 发送。没有组织时省略 `org_id`，进入个人上下文（WeKnora `personal_enabled` 决定是否允许）。WeKnora 侧 boot 预建的组织（`provisioned_orgs`）是该 link 的目标；不在其中的组织返回 `ORG_NOT_ALLOWED`，非成员返回 `ORG_NOT_MEMBER`。它只决定这次 WeKnora link 用哪个组织，不限制 cuby 的 cuberouter 登录或其它组织的使用。
- 错误码映射成人类可读消息（`CUBEROUTER_TOKEN_INVALID` / `ORG_NOT_ALLOWED` / `ORG_NOT_MEMBER` / `ORG_INACTIVE` / `MCP_ENDPOINT_DISABLED` / `CUBEROUTER_UNAVAILABLE` / 其他）。
- 不记录请求/响应里的 token；日志只带 tenant、endpoint id、结果。

MCP token 规则：

1. 响应里有 `mcp.token` → 使用；
2. 没有 token，但已存凭据的 `baseUrl` 和 `mcpEndpointId` 与响应一致 → 复用已存 token；
3. 否则用 `rotate_mcp_token: true` 重试一次拿新 token。

### 5.5 MCP 配置与热加载

成功后：

```ts
await memmyConfigWriter.patchMcpServerConfig("weknora", {
  type: "streamableHttp",
  transport: "streamableHttp",
  url: `${baseUrl}${mcp.url_path}`,
  headers: { Authorization: `Bearer ${mcpToken}` },
  toolTimeout: 60,
  enabledTools: ["*"]
});
```

随后调 `memmyAgentAdminClient.reloadMcpConfig()`：
- `ok` → agent 立即拥有 `weknora` 的 MCP 工具；
- 不可用/失败 → 状态里 `requiresRestart: true`，配置已写，下次启动生效。

### 5.6 触发点与本地 API

- **登录成功**：`routes/account.ts` 的 `POST /api/account/login` 返回前，fire-and-forget 调 `weknoraIntegration.link()`；WeKnora 失败不影响登录响应。
- **启动**：`App/backend/src/index.ts` 在 composio MCP 配置 + reload 之后，fire-and-forget 调 `linkIfConfigured()`（有登录态 + cuberouter 凭据 + weknora 配置才执行）。若没有 `weknora` 配置但存在旧的 `tools.mcpServers.weknora`/当前账号凭据，执行 `disconnect()` 清理并 reload。
- **手动**：`POST /api/weknora/relink`。
- **状态**：`GET /api/weknora/status`。
- **登出**：`disconnect()` —— 清当前账号的 WeKnora 凭据、从 `tools.mcpServers` 删除 `weknora`、reload。需要给 `MemmyConfigWriter` 增加 `removeMcpServerConfig(name)`。
- 并发：单个 in-flight link promise，避免登录/启动同时打两次 exchange。

### 5.7 状态模型

```ts
interface WeKnoraIntegrationStatus {
  configured: boolean;
  linked: boolean;
  baseUrl?: string;
  organizationId?: string;
  organizationName?: string;
  tenantId?: number;
  tenantName?: string;
  mcpEndpointId?: string;
  linkedAt?: string;
  requiresRestart?: boolean;
  lastError?: { code?: string; message: string; at: string };
}
```

不返回任何 access token / MCP token。

### 5.8 失败与边界

| 场景 | 行为 |
|---|---|
| 显式 `enabled: false` | 状态 `configured=false`；不调用 exchange；启动时清理旧的 `weknora` MCP server + 当前账号凭据并 reload |
| 没有 cuberouter 登录态/凭据 | 状态未链接；登录流程不受影响 |
| 没有组织 | 省略 `org_id`，进入个人上下文；WeKnora 返回 `ORG_REQUIRED` 时记录错误 |
| exchange 返回硬性无权错误（`ORG_NOT_MEMBER`/`ORG_NOT_ALLOWED`/`ORG_INACTIVE`/`MCP_ENDPOINT_DISABLED`） | 记录状态错误；清掉当前账号的 WeKnora 凭据 + 删除 `tools.mcpServers.weknora` + reload（避免残留无效长期 token）；不影响登录 |
| exchange 返回瞬时错误（网络/超时/5xx/`CUBEROUTER_UNAVAILABLE`） | 保留旧配置和凭据，只记录状态错误；下次登录/启动/relink 重试 |
| agent reload 失败 | 配置已写；`requiresRestart=true` |
| 登出 | 清凭据 + 删除 MCP server + reload |

### 5.9 涉及文件

- 新增：`App/backend/src/services/weknora-integration-service.ts`
- 新增：`App/backend/src/infrastructure/memmy-config/weknora-access.ts`
- 新增：`App/backend/src/adapters/inbound/local-api/routes/weknora.ts`
- 修改：`account-session-repo.ts`（凭据方法）
- 修改：`cuberouter-account-service.ts`（`readLinkContext`）
- 修改：`memmy-config/index.ts`（`removeMcpServerConfig`）
- 修改：`routes/account.ts`（登录后 link、登出 disconnect）
- 修改：`server.ts`、`services/index.ts`、`index.ts`（注入/启动触发）
- 测试：服务单测、凭据生命周期、`readLinkContext`、配置读取、路由、writer remove

### 5.10 测试

- fake fetch + 临时 YAML + fake config writer/admin client/credential repo：
  - 成功：exchange 请求体、凭据落库、MCP 配置、reload 被调用；
  - 复用已存 MCP token / rotate 重试；
  - 组织取 `organizations[0]`；没有组织时省略 `org_id` 走个人上下文；
  - 硬性无权错误清凭据+MCP 配置+reload；瞬时错误保留旧配置并记录状态；
  - `disconnect` 删除配置和凭据；
  - 未配置时使用默认地址；未登录时 no-op；显式关闭时清理。
- 手工 E2E：本地 WeKnora（hk + yeebo）+ cuby 登录 → 检查 `~/.cuby/config.yaml` 的 `tools.mcpServers.weknora` → agent 调 `list_knowledge_bases`。

### 5.11 安全

- MCP token 存 secret store；MCP server 配置里必须有该 token（agent 需要），`~/.cuby/config.yaml` 权限依赖 cuby 现有模型。
- 不打印 token；错误消息不含 token。
- 生产使用 HTTPS；WeKnora exchange 是公开端点，按 IP 限流。
- 登出清理 MCP server，避免残留长期 token。

## 6. 我做主的决定（可纠正）

- 配置放主配置的顶层 `weknora:` section，而不是单独文件。
- v1 不做桌面 UI；用本地 API 状态/重连 + 配置。
- 默认启用并使用内置托管地址（2026-12-02 修订，原为“未配置 = 完全关闭”）；可用 `CUBY_WEKNORA_BASE_URL` 覆盖地址，用 `enabled: false` 完全关闭。
- 登录/启动自动 link；失败只记录状态，不影响登录。
- 非组织/非 provisioned org 用户只记 log/状态，不写 MCP；硬性无权错误清理旧配置，瞬时错误保留旧配置重试。
- 登出删除 MCP server。
- 组织不配置；用 `organizations[0]`（单组织即该组织；多组织选择后续）。

## 7. 后续（不在 v1）

- 桌面设置页：WeKnora URL/组织选择/状态/重连。
- 多组织选择与按组织切换 MCP 配置。
- 多 cuby 账号的隔离。
- 浏览器 SSO 到 WeKnora 网页。
- WeKnora access token 的后台续期（目前每次 link 重新 exchange 即可）。
