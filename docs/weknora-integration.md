# cuby × WeKnora 自动接入

cuby 登录 cuberouter 后，backend 会自动用当前 cuberouter 会话调用 WeKnora 的 SSO 交换接口，取得该用户在 WeKnora（通常是组织空间）的身份和只读 MCP endpoint，并写入 agent 的 `tools.mcpServers.weknora`。整个过程在后台完成，失败只记录状态和日志，不影响 cuby 登录或其它功能。

WeKnora 侧的配置、部署和错误码细节见 WeKnora 仓库的 `internal/extensions/cuberoutersso/README.md` 与 `DEPLOYMENT.md`。本文只描述 cuby 侧。

## 1. 配置

在 cuby 的主配置文件（默认 `~/.cuby/config.yaml`，启动时可用 `CUBY_CONFIG` 指定）增加顶层 `weknora` 段：

```yaml
weknora:
  baseUrl: https://weknora.example.com
  enabled: true            # 可选，默认 true
```

| 字段 | 说明 |
| --- | --- |
| `baseUrl` | WeKnora 服务地址，必须是 `http`/`https` URL；末尾的 `/` 会被忽略。cuby 访问 `${baseUrl}/api/v1/auth/sso/cuberouter/exchange`，并写入 `${baseUrl}${url_path}` 作为 MCP 地址。 |
| `enabled` | 可选，默认 `true`；显式设为 `false` 等同于关闭。 |

**未配置 = 关闭。** 满足以下任一条件时集成关闭：

- 没有 `weknora` 段，或 `baseUrl` 为空；
- 配置文件不存在或不可读（按关闭处理，不报错）；
- `enabled: false`。

关闭时：

- 不调用 exchange、不写 `tools.mcpServers.weknora`、不做 MCP reload；
- `GET /api/weknora/status` 返回 `configured: false`；
- 登录/启动时若发现以前 link 留下的当前账号凭据或 `tools.mcpServers.weknora`，会清理它们并 reload。

注意：

- 配置在每次 link 时重新读取（登录、启动、手动 relink）；修改 `baseUrl` 后重新登录或调用 relink 即可生效。
- `weknora` 这个 MCP server 名称由集成独占；手工写的同名配置会被覆盖或删除。
- `baseUrl` 不是 http/https 时不会静默关闭，而是在状态 `lastError.message` 中报告 `weknora.baseUrl must be an http(s) URL`。

## 2. 行为

### 2.1 触发时机

| 时机 | 行为 |
| --- | --- |
| cuberouter 注册/登录成功 | fire-and-forget 调用 link，登录响应不等待 WeKnora；link 失败不影响登录。 |
| cuby 启动 | 启动流程在写完其它 MCP 配置后后台调用 link；没有登录态时只记录 `lastError`，不影响启动。 |
| `POST /api/weknora/relink` | 重新执行一次 link，并返回最新状态。 |
| 登出 `POST /api/account/logout` | 清理当前账号的 WeKnora 凭据；删除 `tools.mcpServers.weknora`（存在时）并 reload。 |

多个触发同时发生（例如启动和登录）时只会执行一次 exchange。

### 2.2 交换与凭据

link 读取当前 cuberouter 会话（节点、access token、组织列表），向 WeKnora 发送：

```
POST ${baseUrl}/api/v1/auth/sso/cuberouter/exchange
Content-Type: application/json
```

```json
{
  "node_id": "hk",
  "access_token": "<cuberouter access token>",
  "org_id": 1,
  "mcp_endpoint_id": "<已保存的 endpoint id，可选>",
  "rotate_mcp_token": false
}
```

请求 10 秒超时。成功后把以下内容保存到当前账号的 secret store（ref 为 `account:<uuid>:weknora-credential`）：

- WeKnora access token 与过期时间（仅用于状态/排障，不写入 agent 配置）；
- tenant id/name；
- MCP `endpoint_id`、`mcp_token`。

MCP token 的取值顺序：

1. 响应带回 `mcp.token` → 直接使用；
2. 响应没有 token，但已存凭据的 `baseUrl`、`mcpEndpointId` 与响应一致 → 复用已存 token；
3. 否则带 `rotate_mcp_token: true` 重试一次，取新 token；重试仍没有 token 则本次 link 失败。

### 2.3 写入 agent 并热加载

拿到 MCP endpoint 后，cuby 把以下配置写入 `~/.cuby/config.yaml` 的 `tools.mcpServers.weknora`：

```json
{
  "type": "streamableHttp",
  "transport": "streamableHttp",
  "url": "https://weknora.example.com/mcp/<endpoint_id>",
  "headers": { "Authorization": "Bearer mcp_..." },
  "toolTimeout": 60,
  "enabledTools": ["*"]
}
```

随后调用 agent 的 MCP reload：

- reload 成功：agent 立即获得 WeKnora 的只读 MCP 工具；
- reload 不可用或失败：配置已经写好，状态里 `requiresRestart: true`，重启 cuby/agent 后生效。

### 2.4 本地 API

两个接口都由本地 runtime token 保护。token 和本地 API 地址在 `~/.cuby/runtime.json`（`localToken`、`baseUrl`），请求头为 `x-cuby-local-token`。本地 API 只监听 `127.0.0.1`。

```bash
BASE=$(jq -r .baseUrl ~/.cuby/runtime.json)
TOKEN=$(jq -r .localToken ~/.cuby/runtime.json)

curl -sS "$BASE/api/weknora/status" -H "x-cuby-local-token: $TOKEN"
curl -sS -X POST "$BASE/api/weknora/relink" -H "x-cuby-local-token: $TOKEN"
```

**GET /api/weknora/status** 返回最近一次 link 的状态，永远不包含任何 token：

| 字段 | 说明 |
| --- | --- |
| `configured` | 是否启用了集成：有非空 `baseUrl` 且 `enabled` 不为 `false`。`baseUrl` 非法时仍为 `true`，错误见 `lastError`。 |
| `linked` | 当前账号是否已成功 link。 |
| `baseUrl` | 本次使用的 WeKnora 地址。 |
| `organizationId` / `organizationName` | 使用的 cuberouter 组织（`organizations[0]`）；无组织（个人空间）时不出现。 |
| `tenantId` / `tenantName` | WeKnora 侧租户。 |
| `mcpEndpointId` | WeKnora MCP endpoint id。 |
| `linkedAt` | 成功 link 的时间（ISO 8601）。 |
| `requiresRestart` | 配置已写但 agent 热加载未成功，需要重启 cuby/agent。 |
| `lastError` | 最近一次失败：`{ code?, message, at }`；没有失败时省略。 |

**POST /api/weknora/relink** 重新 link；成功或失败都通过返回的状态体表示（`link()` 不抛异常），失败不会返回 5xx。

### 2.5 失败处理

| 场景 | 行为 |
| --- | --- |
| 硬性无权错误（`ORG_NOT_ALLOWED` / `ORG_NOT_MEMBER` / `ORG_INACTIVE` / `MCP_ENDPOINT_DISABLED`） | 记录 `lastError`；清掉当前账号的 WeKnora 凭据、删除 `tools.mcpServers.weknora`（存在时）并 reload，避免残留失效的长期 token。 |
| 瞬时错误（网络、超时、5xx、非 JSON、`CUBEROUTER_UNAVAILABLE`） | 保留已有凭据和 MCP 配置，只记录 `lastError`；下次登录/启动/relink 重试。 |
| agent reload 失败 | 配置已写；`requiresRestart: true`。 |
| 没有 cuberouter 登录态 | 只记录 `lastError`（例如“尚未登录 cuberouter 账号”）；登录后自动重试。 |

## 3. 组织

- cuby 不做组织选择，固定使用当前 cuberouter 会话返回的 `organizations[0]`（`GET /api/organizations` 列表的第一项）。单组织场景就是该组织。
- 账号没有任何组织时，exchange 请求省略 `org_id`，进入 WeKnora 的个人空间；WeKnora 的 `personal_enabled` 决定是否允许。被禁用时报 `ORG_REQUIRED`。
- WeKnora 侧的组织准入由其 `cuberouter_sso.yaml` 决定：boot 预建的 `provisioned_orgs` 自动准入（通常只配置这个），也可以用 `allowed_org_ids` / `allowed_org_groups` 白名单扩展。
- 账号不属于被准入的组织时，exchange 返回 403（`ORG_NOT_ALLOWED` 或 `ORG_NOT_MEMBER`）；WeKnora 不会创建该用户，cuby 只在状态和日志里记录，不写 MCP 配置，cuby 登录及其它功能不受影响。
- 同一组织的成员共享该组织的 WeKnora 空间；角色映射（owner/admin → admin，member → viewer）由 WeKnora 决定。

## 4. 排障

先看 `GET /api/weknora/status` 的 `lastError`，再看 cuby backend 日志里带 `[weknora]` 前缀的行（日志不会打印 token）。

| code / 现象 | 含义 | 处理 |
| --- | --- | --- |
| `ORG_NOT_ALLOWED` | 组织不在 WeKnora 的准入范围（不是 boot 预建的 `provisioned_orgs`，也不在白名单）。 | 核对 WeKnora `cuberouter_sso.yaml` 的 `provisioned_orgs` / `allowed_org_ids` / `allowed_org_groups` 与 cuberouter 组织的实际 id/group。cuby 会清掉旧凭据和 MCP 配置。 |
| `ORG_NOT_MEMBER` | 账号不在该组织，或已被移出。 | 在 cuberouter 侧确认组织成员关系；恢复后重新登录或 relink。cuby 会清掉旧凭据和 MCP 配置。 |
| `ORG_INACTIVE` | 组织被禁用或解散。 | 联系 WeKnora 管理员恢复组织；cuby 会清掉旧凭据和 MCP 配置。 |
| `MCP_ENDPOINT_DISABLED` | WeKnora 管理员禁用了该用户的 MCP endpoint。 | 让管理员恢复或重建 endpoint；cuby 会清掉旧凭据和 MCP 配置。 |
| `CUBEROUTER_UNAVAILABLE`（WeKnora 返回 502） | WeKnora 访问不到 cuberouter 节点（DNS/TLS/代理/出站问题）。 | 在 WeKnora 主机上检查到 cuberouter 节点的网络。这是瞬时错误，cuby 保留原配置，恢复后下次登录/启动/relink 自动重试。 |
| 网络错误 / 超时 / 5xx（无 code） | cuby 访问不到 WeKnora，或 WeKnora 暂时不可用。 | 检查 `weknora.baseUrl`、网络和 WeKnora 服务状态；保留原配置，稍后 relink。 |
| `CUBEROUTER_TOKEN_INVALID` | cuberouter access token 失效（约 15 分钟有效）。 | 重新登录 cuberouter；cuby 下次 link 会用新会话重试。 |
| `ORG_REQUIRED` | 没有组织时进入个人空间，但 WeKnora 关闭了个人空间（`personal_enabled: false`）。 | 让账号加入被准入的组织，或让 WeKnora 打开个人空间。 |
| MCP 调用返回 401 | MCP token 已失效：被 rotate、endpoint 被删除，或多设备互相覆盖。 | 调用 `POST /api/weknora/relink`；cuby 在拿不到可用 token 时会自动带 `rotate_mcp_token: true` 重试一次。仍失败时登出再登录（会清掉本地凭据并强制重新建链）。 |
| `requiresRestart: true` | `tools.mcpServers.weknora` 已写入，但 agent 热加载失败/不可用。 | 重启 cuby/agent；确认 `~/.cuby/config.yaml` 里已有该 server。 |
| `configured: false` 但已配置 | 配置文件不是 cuby 正在用的那个，或 `enabled: false`，或 `baseUrl` 为空，或文件不可读。 | 检查 `~/.cuby/config.yaml` 与启动时的 `CUBY_CONFIG`。 |
| `lastError.message` 为 `weknora.baseUrl must be an http(s) URL` | `baseUrl` 不是合法的 http/https URL。 | 修正配置后 relink。 |
| 启动时 `尚未登录 cuberouter 账号` | 启动 link 时还没有登录态。 | 正常现象；登录后会自动 link。 |

## 5. 安全

- **MCP token 存在两处**：当前账号的 secret store（AES-256-GCM 加密的本地 SQLite，按账号隔离；密钥可来自 `CUBY_SECRET_KEY`），以及 `~/.cuby/config.yaml` 的 `tools.mcpServers.weknora.headers`（agent 需要明文读取）。请按凭据保护该配置文件，不要提交到仓库。
- WeKnora access token 只存 secret store，不写 agent 配置。
- `GET /api/weknora/status`、`POST /api/weknora/relink` 不返回 token；cuby 日志只打印组织/租户/endpoint id 和错误信息，不打印 token。
- 生产环境使用 HTTPS：exchange 请求体包含 cuberouter access token，MCP 使用 Bearer token；明文 HTTP 只适合本机联调。WeKnora 的 exchange 是公开端点，按 IP 限流。
- 登出会删除 MCP server 配置和凭据，避免长期 MCP token 残留。
- `weknora` MCP server 名称归集成所有；不要手工往 `tools.mcpServers.weknora` 写配置，会被覆盖或清理。
- 本地 API 只监听 `127.0.0.1`，并要求 `x-cuby-local-token`。

## 6. 手工 E2E

前置：WeKnora 已在本地启动，boot 已按 `provisioned_orgs` 预建 `yeebo` 组织和管理员（见 WeKnora 仓库的 `internal/extensions/cuberoutersso/DEPLOYMENT.md` §3.1）；cuby 能访问该 WeKnora 地址；手上有一个属于 yeebo 的 cuberouter hk 账号。

1. **确认 WeKnora 侧就绪**：`cuberouter_sso.yaml` 的 `provisioned_orgs` 中有 `yeebo`，并用管理员账号在浏览器登录一次 WeKnora，创建一个知识库（E2E 验证用）。
2. **配置 cuby**：在 `~/.cuby/config.yaml` 增加：

   ```yaml
   weknora:
     baseUrl: http://<weknora-host>:<port>   # 生产用 https://
   ```

   重启 cuby；或保持运行，登录后调用 `POST /api/weknora/relink`。
3. **登录 cuby**：用 cuberouter hk 节点的 yeebo 成员账号登录（注册或登录均可）。登录响应不等待 WeKnora；等几秒让后台 link 完成。
4. **验证 link**：
   - `GET /api/weknora/status`：`configured: true`、`linked: true`，`organizationName` 是 `yeebo`，`tenantName` 是 `yeebo`，`mcpEndpointId` 非空；
   - `cat ~/.cuby/config.yaml`：看到 `tools.mcpServers.weknora`，`url` 形如 `${baseUrl}/mcp/<endpoint_id>`，`headers.Authorization` 以 `Bearer ` 开头（不要把 token 贴进工单）；
   - 在 cuby agent 里调用 `list_knowledge_bases`（WeKnora 的只读 MCP 工具），应返回第 1 步创建的知识库；也可调用 `search_knowledge` / `read_document` 等。
5. **反向验证（不影响登录）**：换一个不属于 yeebo／未被 WeKnora 准入的 cuberouter 账号登录 cuby。等待 link 后：
   - cuby 登录正常，其它功能不受影响；
   - `GET /api/weknora/status` 为 `linked: false`，`lastError.code` 是 `ORG_NOT_ALLOWED` 或 `ORG_NOT_MEMBER`（对应 WeKnora 的 403）；
   - `~/.cuby/config.yaml` 中没有 `tools.mcpServers.weknora`（如果之前有，会被清掉）；
   - backend 日志出现 `[weknora] link denied (...)` 或 `[weknora] link failed (...)`。

   换回 yeebo 账号登录或调用 `relink`，应恢复 `linked: true`。

可选的清理/恢复验证：

```bash
# 登出：应删除 MCP 配置和当前账号凭据
curl -sS -X POST "$BASE/api/account/logout" -H "x-cuby-local-token: $TOKEN"
# 重新登录后应自动 link
```

## 7. 已知限制

- **多设备 MCP token 交替**：同一用户多台设备共用一个 endpoint；后一次 rotate 会让前一台失效，前一台需要重新 link（必要时登出再登录强制 rotate）。
- **多组织**：v1 固定用 `organizations[0]`，没有组织选择器；多组织用户会进入列表第一项对应的 WeKnora 空间。
- **单 cuberouter 节点**：WeKnora 侧一套 WeKnora 只接一个 cuberouter 节点（如只接 hk 或只接 cn）。
- **桌面 UI**：v1 只有本地 API 状态/relink，没有设置页。
- **MCP 只读**：WeKnora 默认工具集不含写知识库的工具（`add/update/delete_document`）；`ask` 会创建会话记录。详见 WeKnora 侧 README。
