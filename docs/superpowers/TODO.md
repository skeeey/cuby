# TODO

## Cuby independence from Memmy

Memmy → Cuby data migration is explicitly out of scope: users install Cuby
fresh, and the two products must be able to run independently. The desktop now
ships one universal installer per platform/arch; legal/docs pages follow the UI
language. The remaining work to remove Memmy infrastructure dependencies:

- [ ] **Cloud service** — `CUBY_CLOUD_SERVICE` still points at
  `https://api.memmy.cn`. The backend cloud client, analytics transport, agent
  external API, and update checks all use it. Move it to the Cuby backend.
- [ ] **Online update channel (deferred)** — online upgrades are not used right
  now; users reinstall with the installer. When online updates are added, move
  `/api/memmy/desktop/latest` and the `platformType` keys to a Cuby namespace,
  and plan the transition for already-installed clients (keep publishing under
  the old keys, or force an update with `minSupportedVersion`).
- [ ] **Docs** — Memory documentation still links to `memmy.cn` / `memmy.bot`.
  Point it at the Cuby domains. The service and data agreements now ship as
  bundled local Markdown and no longer depend on remote URLs.

## App visibility by organization

Decided 2026-11-29. An app declares `access.organizations` in `app.json`:
`["*"]` (or the field missing) means any signed-in user, `["yeebo"]` means only
that organization, `[]` means effectively disabled. Matching is by organization
**name**, normalized (trim, case-folded), because the instance's numeric org id
changes per deployment and cannot be written into a static manifest. The
signed-in organization reaches the agent as runtime identity carried by the
`POST /api/apps` body — a claim from the renderer, treated as one: a wrong claim
hides apps, never reveals them, and the hardening path is main-process injection
(see below). An HTTP header was ruled out because organization names are not
ASCII-safe there.
Enforcement is one function called at three points: `summaries()`,
`startEntry()` (a hidden app is neither spawned nor gets tools registered), and
`openEntryPoint` / `callTool` / bridge. Filtering only in the sidebar hides the
row while leaving the process running and the tools exposed to the model.

- [ ] **Multi-organization accounts** — `provisionKey` takes `organizations[0]`
  (`cuberouter-account-service.ts:378`), and `AccountProfileView.organizationName`
  is a single value (`account-session-repo.ts:272`). Storage already accommodates
  more: `cloud_accounts.raw_profile_json` is free JSON and needs no migration.
  Multi-org needs a contract field, an active-organization selector, and per-org
  key/quota selection — not just a wider row. The reason this stays cheap is
  that app filtering reads one `identity` provider instead of the profile, so
  only that provider changes here.
- [x] **Account identity reaches the agent** — done 2026-11-29. `POST /api/apps`
  carries `{ identity }` in the same round trip as the list, so the agent applies
  it before answering (`handleAppsList` → runtime-control `action: "identity"` →
  `AppManager.applyIdentity`). One call, not two, because a separate "set
  identity" step leaves a window where the sidebar lists an app the account can
  no longer open. `GET /api/apps` still reads with the last applied identity.
  Login, logout, and organization switches all reload through it, since all three
  arrive as `accountUpdated`. A malformed body answers 400 instead of degrading
  to anonymous — a typo must not look like every scoped app disappeared.
- [ ] **The renderer's identity is a claim, not a fact** — accepted for now. If
  main can be the source, `CUBY_ACCOUNT_IDENTITY` at spawn plus the same control
  action after a change; main does not hold a backend connection today, so this
  is plumbing rather than a swap. The channel, the enforcement, and the manifest
  schema do not move. Blast radius until then: a local renderer sees another
  organization's app from the same package, whose data is already separated per
  organization on disk.
- [x] **`${APP_DATA}` is per app, not per organization** — done 2026-11-29.
  Organization-scoped apps resolve `${APP_DATA}` to
  `<app-data>/<organization>/<app-id>`; wildcard apps keep `<app-data>/<app-id>`,
  because splitting data for an app every organization sees only makes notes look
  deleted on an account switch. Switching identities tears down every app and
  restarts the visible set, since a server keeps the `APP_DATA` it was spawned
  with. Old transcripts lose their app cards after a switch by design — there is
  no view-record migration.
- [ ] **Organization rename** — name matching means a rename silently hides the
  app until every manifest is updated. Decide between warning at login and
  moving to a `nodeId:orgId` key.
