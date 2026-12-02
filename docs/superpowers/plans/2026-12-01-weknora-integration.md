# cuby × WeKnora 自动接入 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** cuby 登录 cuberouter 后自动用本地凭据调 WeKnora exchange，保存 WeKnora/MCP 凭据，写 `tools.mcpServers.weknora` 并让 agent 热加载；未配置时完全关闭并清理旧配置。

**Architecture:** 新增 backend 集成服务，复用 `CuberouterAccountService` 的登录态、`AccountSessionRepository` 的 secret store、`MemmyConfigWriter` 的 MCP 写入和 `MemmyAgentAdminClient.reloadMcpConfig()` 的热加载。登录/启动时 fire-and-forget link；通过本地 API 暴露 status/relink；无桌面 UI。

**Tech Stack:** TypeScript (Node 24, ESM)、Fastify、vitest、YAML（`yaml` 包）、现有 cuby backend 服务/仓储模式

**Spec:** `docs/superpowers/specs/2026-12-01-weknora-integration-design.md`（cuby 仓库）

## Global Constraints

- 配置只有顶层 `weknora: { baseUrl, enabled? }`；不提供 `orgId`；组织取 `organizations[0]`，无组织时省略 `org_id`。
- 未配置或 `enabled: false` = 完全关闭：不交换、不写 MCP；启动时清理旧的 `tools.mcpServers.weknora` 和当前账号 WeKnora 凭据（有变化才 reload）。
- MCP server 名称固定 `weknora`；配置形状 `{ type: "streamableHttp", transport: "streamableHttp", url, headers: { Authorization: "Bearer <token>" }, toolTimeout: 60, enabledTools: ["*"] }`。
- 硬性无权错误（`ORG_NOT_ALLOWED`/`ORG_NOT_MEMBER`/`ORG_INACTIVE`/`MCP_ENDPOINT_DISABLED`）清凭据 + 删除 MCP + reload；瞬时错误（网络/超时/5xx/`CUBEROUTER_UNAVAILABLE`）保留旧配置。
- 不打印任何 WeKnora/cuberouter token；状态只暴露 tenant、endpoint id、错误消息。
- 登录/启动的 link 失败不影响登录；link/startup 不向调用方抛错（返回状态）。
- 无桌面 UI、无 contracts 变更（status/relink 返回普通 JSON）。
- 测试用 vitest；不引入新依赖。

## Review Focus

1. **配置被删后的清理**：之前 link 过、后来移除 `weknora` 配置，启动时必须删除旧 MCP server + 凭据，否则 agent 仍能看到旧工具。——Task 5 `startup disabled` 测试。
2. **非组织/无组织用户**：exchange 403 或 400 时不能写 MCP、不能影响 cuby 登录；无组织时请求省略 `org_id`。——Task 5 `hard org error` / `no organizations` 测试。
3. **MCP token 复用/轮换**：响应不带 `mcp.token` 时复用同 endpoint 的已存 token；没有可复用 token 时带 `rotate_mcp_token: true` 重试一次。——Task 5 两个测试。
4. **热加载失败**：配置已写但 `reloadMcpConfig` 失败/`requires_restart` 时状态标 `requiresRestart`，不能静默成功。——Task 5 `reload failure` 测试。
5. **并发触发**：登录和启动同时 link 只发一次 exchange；网络失败保留旧配置。——Task 5 并发/瞬时错误测试。

## File Structure

| 文件 | 职责 |
|---|---|
| `App/backend/src/infrastructure/memmy-config/weknora-access.ts` | 读取顶层 `weknora` 配置，校验 baseUrl |
| `App/backend/src/infrastructure/app-state-store/repositories/account-session-repo.ts` | 新增 `WeKnoraCredentialState` 的 secret store 读写 |
| `App/backend/src/infrastructure/memmy-config/index.ts` | `MemmyConfigWriter.removeMcpServerConfig` |
| `App/backend/src/services/cuberouter-account-service.ts` | `readLinkContext()` |
| `App/backend/src/services/weknora-integration-service.ts` | link/status/disconnect/startup 的核心服务 |
| `App/backend/src/adapters/inbound/local-api/routes/weknora.ts` | `GET /api/weknora/status`、`POST /api/weknora/relink` |
| `App/backend/src/services/index.ts` | 创建并暴露 `weknoraIntegration` |
| `App/backend/src/adapters/inbound/local-api/server.ts` | 注册 WeKnora 路由 |
| `App/backend/src/adapters/inbound/local-api/routes/account.ts` | 登录/注册后 link；登出 disconnect |
| `App/backend/src/index.ts` | 启动时 `startup()` |
| `docs/weknora-integration.md` | 配置/行为/排障文档 |

---

### Task 1: WeKnora 配置读取

**Files:**
- Create: `App/backend/src/infrastructure/memmy-config/weknora-access.ts`
- Test: `App/backend/src/infrastructure/memmy-config/tests/weknora-access.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface WeKnoraSettings {
    baseUrl: string | null;
    enabled: boolean;
  }
  export async function readWeKnoraSettings(configPath: string): Promise<WeKnoraSettings>;
  ```
- 规则：文件/`weknora` section 缺失 → `{ baseUrl: null, enabled: false }`；`enabled: false` → false；`baseUrl` 非空时默认 `enabled: true`；`baseUrl` 必须是 http/https，否则抛错。

- [ ] **Step 1: 写失败的测试**

`weknora-access.test.ts`（用 `mkdtemp` + `writeFile`，模仿 `cuberouter-access.test.ts`）：
- `reads a valid section`：`weknora: { baseUrl: "https://weknora.example.com" }` → baseUrl 解析、enabled true。
- `honors enabled: false` → enabled false。
- `returns disabled when the file/section is missing` → baseUrl null、enabled false。
- `rejects a non-http baseUrl`：`"ftp://x"` → rejects。
- `trims trailing slashes`：`"https://x/"` → `"https://x"`。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd App/backend && npx vitest run src/infrastructure/memmy-config/tests/weknora-access.test.ts`
Expected: FAIL（模块/导出不存在）

- [ ] **Step 3: 实现 `weknora-access.ts`**

读 YAML（`YAML.parse`，参考 `cuberouter-access.ts`）；`weknora` 必须是 record；`baseUrl` 用 `new URL` 校验 scheme；返回 `{baseUrl, enabled}`。

- [ ] **Step 4: 运行测试确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add App/backend/src/infrastructure/memmy-config/weknora-access.ts App/backend/src/infrastructure/memmy-config/tests/weknora-access.test.ts
git commit -m "feat(weknora): read the weknora integration config"
```

---

### Task 2: WeKnora 凭据存储

**Files:**
- Modify: `App/backend/src/infrastructure/app-state-store/repositories/account-session-repo.ts`
- Test: `App/backend/src/infrastructure/app-state-store/tests/account-session-repo.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface WeKnoraCredentialState {
    baseUrl: string;
    accessToken: string;
    accessExpiresAt: number; // epoch seconds
    tenantId: number;
    tenantName: string;
    mcpEndpointId: string;
    mcpToken: string;
  }
  ```
  `AccountSessionRepository` 增加：
  ```ts
  getWeKnoraCredential(): WeKnoraCredentialState | null;
  setWeKnoraCredential(state: WeKnoraCredentialState): void;
  clearWeKnoraCredential(): void;
  ```
- 实现：secret ref `account:${accountUuid}:weknora-credential`，purpose `weknora_credential`；解析失败/字段缺失一律返回 null（不抛）。

- [ ] **Step 1: 写失败的测试**

在现有 `account-session-repo.test.ts` 增加：
- `stores, reads and clears the WeKnora credential`：upsert 一个账号 → set → get 深比较 → clear → null。
- `keeps WeKnora credentials per account`：两个账号各 set 后切换 active → 各自 get 正确。
- `treats a malformed blob as absent`：直接往 secret store 写坏 JSON → get 返回 null。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd App/backend && npx vitest run src/infrastructure/app-state-store/tests/account-session-repo.test.ts`
Expected: FAIL（方法未定义）

- [ ] **Step 3: 实现存储**

在接口与 `createAccountSessionRepository` 返回对象中加三个方法；加 `weknoraCredentialRefFor`/`activeWeKnoraCredentialRef`/`parseWeKnoraCredential`，镜像 cuberouter 凭据的写法。若其他测试 fake 因接口新增方法报类型错，补 no-op 方法。

- [ ] **Step 4: 运行测试确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add App/backend/src/infrastructure/app-state-store/repositories/account-session-repo.ts App/backend/src/infrastructure/app-state-store/tests/account-session-repo.test.ts
git commit -m "feat(weknora): store the WeKnora credential per account"
```

---

### Task 3: 删除 MCP server 配置

**Files:**
- Modify: `App/backend/src/infrastructure/memmy-config/index.ts`
- Test: `App/backend/src/infrastructure/memmy-config/tests/index.test.ts`

**Interfaces:**
- `MemmyConfigWriter` 增加：
  ```ts
  /** Remove tools.mcpServers[serverName]; returns true when it existed. */
  removeMcpServerConfig(serverName: string): Promise<boolean>;
  ```
- 实现：先读当前配置，不存在同名 server → 返回 false（不写文件、不触发 reload）；存在则 `mutateRuntimeConfig` 删除并返回 true。保留 `tools`/其他 server/未知字段。
- `createUnavailableMemmyConfigWriter` 加 `async removeMcpServerConfig() { return false; }`。

- [ ] **Step 1: 写失败的测试**

在 `memmy-config/tests/index.test.ts`：
- `removes an MCP server`：先 `patchMcpServerConfig("weknora", {...})` + 另一个 server → remove("weknora") 返回 true；再 `loadConfig` 断言 weknora 消失、另一个保留。
- `returns false for an absent server`，且文件不变。
- 保留 `composio` 等其他 key。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd App/backend && npx vitest run src/infrastructure/memmy-config/tests/index.test.ts`
Expected: FAIL（方法未定义）

- [ ] **Step 3: 实现**

在接口、`createMemmyConfigWriter`、`createUnavailableMemmyConfigWriter` 加方法；用现有 `readCurrentRuntimeConfig`/`mutateRuntimeConfig` 和 `asRecord`。若其他 `MemmyConfigWriter` fake 报类型错，补 no-op。

- [ ] **Step 4: 运行测试确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add App/backend/src/infrastructure/memmy-config/index.ts App/backend/src/infrastructure/memmy-config/tests/index.test.ts
git commit -m "feat(weknora): allow removing the WeKnora MCP server config"
```

---

### Task 4: cuberouter link context

**Files:**
- Modify: `App/backend/src/services/cuberouter-account-service.ts`
- Test: `App/backend/src/services/tests/cuberouter-account-service.test.ts`

**Interfaces:**
- `CuberouterAccountService` 增加：
  ```ts
  readLinkContext(): Promise<{
    nodeId: string;
    accessToken: string;
    organizations: CuberouterOrganization[];
  }>;
  ```
- 实现：`currentOrProbedNodeId()` → `clientForNode` → `resolveAccessToken(client)` → `client.listOrganizations(accessToken)`；用 `asApiErrors` 包装。

- [ ] **Step 1: 写失败的测试**

在现有 service 测试中加入：
- `readLinkContext returns the current node, token and organizations`：fake client 的 `listOrganizations` 返回 `[{id:"1",name:"yeebo"}]`；断言 nodeId、accessToken、organizations。
- `readLinkContext refreshes an expired credential`：seed 过期 credential + refresh token；断言 `refreshSession` 被调用且使用新 token。
- `readLinkContext rejects without a login`：没有 credential/cloudUuid → rejects。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd App/backend && npx vitest run src/services/tests/cuberouter-account-service.test.ts`
Expected: FAIL（方法未定义）

- [ ] **Step 3: 实现**

在接口与返回对象里加方法；复用内部 `currentOrProbedNodeId`/`resolveAccessToken`/`clientForNode`。若其他 `CuberouterAccountService` fake 报类型错，补一个返回 fake context 的方法。

- [ ] **Step 4: 运行测试确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add App/backend/src/services/cuberouter-account-service.ts App/backend/src/services/tests/cuberouter-account-service.test.ts
git commit -m "feat(weknora): expose the cuberouter link context"
```

---

### Task 5: WeKnora 集成服务

**Files:**
- Create: `App/backend/src/services/weknora-integration-service.ts`
- Test: `App/backend/src/services/tests/weknora-integration-service.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface WeKnoraIntegrationStatus {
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

  export interface WeKnoraIntegrationService {
    link(): Promise<WeKnoraIntegrationStatus>;
    status(): WeKnoraIntegrationStatus;
    disconnect(): Promise<void>;
    startup(): Promise<void>;
  }

  export interface CreateWeKnoraIntegrationOptions {
    configPath?: string;
    configWriter: Pick<MemmyConfigWriter, "patchMcpServerConfig" | "removeMcpServerConfig">;
    agentAdminClient?: Pick<MemmyAgentAdminClient, "reloadMcpConfig">;
    accountSessionRepository: Pick<
      AccountSessionRepository,
      "getWeKnoraCredential" | "setWeKnoraCredential" | "clearWeKnoraCredential"
    >;
    linkContext: () => Promise<{ nodeId: string; accessToken: string; organizations: CuberouterOrganization[] }>;
    fetchImpl?: typeof fetch;
    log?: (message: string) => void;
    now?: () => Date;
  }

  export function createWeKnoraIntegrationService(
    options: CreateWeKnoraIntegrationOptions
  ): WeKnoraIntegrationService;
  ```
- Exchange：`POST ${baseUrl}/api/v1/auth/sso/cuberouter/exchange`，body `{ node_id, access_token, org_id? , mcp_endpoint_id?, rotate_mcp_token? }`；10s 超时；响应 `{ success, code?, message?, data?: { access_token, expires_at, tenant: {id,name}, mcp?: {endpoint_id,url_path,token?} } }`。
- 错误分类：`HARD_CODES = ["ORG_NOT_ALLOWED","ORG_NOT_MEMBER","ORG_INACTIVE","MCP_ENDPOINT_DISABLED"]` → `disconnect()` + 状态错误；其余（包括 fetch 异常、非 2xx、`CUBEROUTER_UNAVAILABLE`）→ 保留旧配置 + 状态错误。
- 组织：`organizations[0]`；`id` 转正整数，非法 → 状态错误 `invalid_org`；数组空 → 省略 `org_id`。
- MCP token：响应有 token → 用；否则若已存凭据的 `baseUrl` 相同且 `mcpEndpointId` 匹配 → 复用；否则用 `rotate_mcp_token: true` 重试一次，仍无 token → 状态错误。
- 成功：存储 `WeKnoraCredentialState`；`patchMcpServerConfig("weknora", {type:"streamableHttp",transport:"streamableHttp",url:`${baseUrl}${url_path}`,headers:{Authorization:`Bearer ${mcpToken}`},toolTimeout:60,enabledTools:["*"]})`；`reloadMcpConfig()`，失败/requires_restart → `requiresRestart=true`；状态 linked。若响应没有 `mcp`，跳过 MCP 配置写入，状态仍 linked（`mcpEndpointId` 留空）。
- `startup()`：读配置；disabled（含 `configPath` 缺失）→ `disconnect()` 并把 `configured=false`；enabled 且 `linkContext` 可用 → `link()`；未登录 → 状态 `configured=true,linked=false` + lastError，不清理旧配置。
- `disconnect()`：清当前账号 WeKnora 凭据；`removeMcpServerConfig("weknora")` 返回 true 时 `reloadMcpConfig()`；清 linked/tenant/mcp/lastError（保留 configured）。
- 并发：单个 in-flight link promise；重复调用返回同一个 promise。
- `link()/startup()` 不抛错；内部异常都转成 status.lastError。

- [ ] **Step 1: 写失败的测试**

`weknora-integration-service.test.ts` 用假依赖（fake fetch、configWriter、adminClient、credential repo、linkContext；`configPath` 用临时 YAML）：
- `links and writes the MCP config`：成功响应含 token；断言 fetch 的 URL/body（node/token/org 1）、凭据 set、`patchMcpServerConfig("weknora", ...)` 的 URL/Authorization、`reloadMcpConfig` 被调用、status linked/tenant。
- `reuses a stored MCP token when the response omits it`：已存同 endpoint token；响应无 token；断言不再 rotate、配置用旧 token。
- `rotates once when no token is available`：无已存 token、响应无 token；两次 fetch，第二次 `rotate_mcp_token=true`；配置用第二次 token。
- `omits org_id when the user has no organizations`：organizations 空；body 无 `org_id`；成功。
- `hard org error clears the credential and MCP config`：响应 `success:false, code:"ORG_NOT_MEMBER"`；断言 `clearWeKnoraCredential`、`removeMcpServerConfig`、reload、status error、未写新配置。
- `transient error keeps the old configuration`：fetch rejects；断言未 clear/remove、status error。
- `reload failure sets requiresRestart`：`reloadMcpConfig` 返回 `{ok:false,requires_restart:true}`；status requiresRestart true。
- `disabled startup cleans up a previous link`：临时 YAML 无 weknora（或 enabled false）；已存凭据 + remove 返回 true；`startup()`；断言 clear、remove、reload、status configured false。
- `concurrent link calls share one exchange`：两次 `link()` 并发；fetch 只调用一次。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd App/backend && npx vitest run src/services/tests/weknora-integration-service.test.ts`
Expected: FAIL（模块/导出不存在）

- [ ] **Step 3: 实现服务**

按上面的 Interfaces/规则写；fetch 用 `options.fetchImpl ?? fetch`，超时用 `AbortSignal.timeout(10_000)`；日志只带 tenant/org/endpoint/结果，不带 token。

- [ ] **Step 4: 运行测试确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add App/backend/src/services/weknora-integration-service.ts App/backend/src/services/tests/weknora-integration-service.test.ts
git commit -m "feat(weknora): link cuby accounts to WeKnora automatically"
```

---

### Task 6: 本地 API status/relink

**Files:**
- Create: `App/backend/src/adapters/inbound/local-api/routes/weknora.ts`
- Test: `App/backend/src/adapters/inbound/local-api/tests/account-routes.test.ts`（或新增 `weknora-routes.test.ts`）

**Interfaces:**
- Produces:
  ```ts
  export interface RegisterWeKnoraRoutesOptions {
    integration: Pick<WeKnoraIntegrationService, "status" | "link">;
    authenticateRuntimeToken: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  }
  export function registerWeKnoraRoutes(
    app: FastifyInstance,
    options: RegisterWeKnoraRoutesOptions
  ): void;
  ```
- `GET /api/weknora/status` → `integration.status()`；`POST /api/weknora/relink` → `integration.link()`；都挂 `authenticateRuntimeToken` + `withErrorEnvelope`。

- [ ] **Step 1: 写失败的测试**

用现有 local API 测试模式（注入 fake auth）：
- `GET status returns the integration status`。
- `POST relink calls link and returns its status`。
- 未通过 auth 时 401（复用现有 fake auth 行为）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd App/backend && npx vitest run src/adapters/inbound/local-api/tests/weknora-routes.test.ts`
Expected: FAIL（路由/导出不存在）

- [ ] **Step 3: 实现路由**

参考 `routes/account.ts` 的 `withErrorEnvelope` 用法；不新增 contracts schema，直接返回 status 对象。

- [ ] **Step 4: 运行测试确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add App/backend/src/adapters/inbound/local-api/routes/weknora.ts App/backend/src/adapters/inbound/local-api/tests/weknora-routes.test.ts
git commit -m "feat(weknora): expose status and relink routes"
```

---

### Task 7: 接线（services/server/account/startup）

**Files:**
- Modify: `App/backend/src/services/index.ts`
- Modify: `App/backend/src/adapters/inbound/local-api/server.ts`
- Modify: `App/backend/src/adapters/inbound/local-api/routes/account.ts`
- Modify: `App/backend/src/index.ts`

**Interfaces:**
- `BackendServices` 增加 `weknoraIntegration: WeKnoraIntegrationService`。
- `createBackendServices` 在 `cuberouterAccount` 之后创建：
  ```ts
  weknoraIntegration: createWeKnoraIntegrationService({
    configPath: options.memmyConfigPath,
    configWriter: memmyConfigWriter,
    agentAdminClient: memmyAgentAdminClient,
    accountSessionRepository: options.appStateStore.repositories.accountSession,
    linkContext: () => cuberouterAccount.readLinkContext(),
    log: (message) => console.info(message)
  })
  ```
- `server.ts` 注册 `registerWeKnoraRoutes(app, { integration: options.services.weknoraIntegration, authenticateRuntimeToken })`。
- `account.ts`：
  - `RegisterAccountRoutesOptions` 增加 `weknoraIntegration?: Pick<WeKnoraIntegrationService, "link" | "disconnect">`。
  - register/login 成功后：`void options.weknoraIntegration?.link().catch((error) => console.warn(...))`。
  - logout：在 `options.account.logout()` 之前 `await options.weknoraIntegration?.disconnect()`。
  - `server.ts` 传入该服务。
- `index.ts`：在 composio MCP 配置 + reload 之后：
  ```ts
  void services.weknoraIntegration.startup().catch((error) => console.warn(`WeKnora integration startup failed: ${...}`));
  ```

- [ ] **Step 1: 写失败的测试**

- 在 `server`/`account` 路由测试中断言：login 成功会触发 `weknoraIntegration.link`（fake）；logout 会先 `disconnect`。
- 在 `services/index.test.ts`（若存在）断言返回 services 含 `weknoraIntegration`。
- 运行 `npx tsc -p tsconfig.json --noEmit`（或 `npm run typecheck`）发现 fakes 缺字段。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd App/backend && npx vitest run src/adapters/inbound/local-api/tests/account-routes.test.ts`
Expected: FAIL（link/disconnect 未调用 / 类型缺字段）

- [ ] **Step 3: 实现接线**

按上面的签名改动；`BackendServices.weknoraIntegration` 设为**必填**，更新测试 fake（补一个返回固定 status / no-op link 的 fake）。

- [ ] **Step 4: 运行测试与类型检查**

Run: `cd App/backend && npx vitest run src/adapters/inbound/local-api/tests/ src/services/tests/ && npx tsc -p tsconfig.json --noEmit`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add App/backend/src/services/index.ts App/backend/src/adapters/inbound/local-api/server.ts App/backend/src/adapters/inbound/local-api/routes/account.ts App/backend/src/index.ts
git commit -m "feat(weknora): wire the integration into login, logout and startup"
```

---

### Task 8: 文档与手工联调

**Files:**
- Create: `docs/weknora-integration.md`
- (Optional) Modify: `README.md` 增加一段链接

**内容：**
- 配置：`~/.cuby/config.yaml` 的 `weknora: { baseUrl }`；未配置 = 关闭。
- 行为：登录/启动自动 link；`GET /api/weknora/status`、`POST /api/weknora/relink`；写 `tools.mcpServers.weknora` 并热加载；登出清理。
- 组织：`organizations[0]`；WeKnora 侧 boot 预建的 `provisioned_orgs` 才准入；非组织/非该组织 403 + log。
- 排障：`ORG_NOT_ALLOWED`/`ORG_NOT_MEMBER`（不是 WeKnora 预建组织）、`CUBEROUTER_UNAVAILABLE`（WeKnora 不可达）、MCP 401（rotate）、reload 失败（requiresRestart）。
- 安全：MCP token 存在 secret store 和 `~/.cuby/config.yaml`；不打印 token；生产用 HTTPS。
- 手工 E2E：
  1. WeKnora 本地已 boot 预建 yeebo + admin；
  2. cuby 配置 `weknora.baseUrl`；
  3. 登录 cuby（hk/yeebo）→ 等待 link；
  4. `cat ~/.cuby/config.yaml` 的 `tools.mcpServers.weknora`；或在 agent 里调 `list_knowledge_bases`；
  5. 移除非 yeebo 账号测试 → 状态有 403，登录不受影响。

- [ ] **Step 1: 写文档**

- [ ] **Step 2: 校验（markdown 无需测试；确认 `npm run typecheck` 仍通过）**

- [ ] **Step 3: Commit**

```bash
git add docs/weknora-integration.md README.md
git commit -m "docs(weknora): document the cuby integration"
```
