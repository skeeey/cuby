# Cuby app packages — 打包与分发

这份文档讲**把已经能跑的应用装进一个 zip**，让它在别人的 Cuby 里通过侧栏「+」装起来。
应用的代码结构、manifest 字段、server / UI 契约见 [开发者指南](./app-dev-guide.zh-CN.md)，这里只讲打包。

## 两条分发路径

| | 仓库内应用 | zip 包 |
|---|---|---|
| 入口 | `cuby.apps.json` + `npm run apps:build` | 侧栏「+」上传 |
| 谁安装 | Cuby 构建时 | 用户自己 |
| 平台 | 构建机所在的 `platform-arch` | 安装机所在的 `platform-arch` |
| 适合 | 随 Cuby 一起发布的官方应用 | 内部分发、第三方应用、单机验证 |

两条路径的最后一步都在用户目录落地：`$CUBY_USER_APPS_DIR/<id>/`（默认 `~/.cuby/apps/<id>`）。
`apps:build` 产出的 `dist/apps/<id>/` 就是一个合法包的**根目录**，把它压成 zip 即可上传，不需要再改结构。

## 包的形状

安装器只找一件事：**`app.json` 在哪**。

```
# ✅ 合法：manifest 在根
my-app.zip
├── app.json
├── server.mjs
├── requirements.txt
└── ui/index.html

# ✅ 合法：唯一顶层文件夹（zip -r my-app.zip my-app/ 的形状）
my-app.zip
└── my-app/
    ├── app.json
    └── ...

# ❌ 拒绝：app.json 埋在两层以上
my-app.zip
└── src/
    └── my-app/app.json

# ❌ 拒绝：多个顶层条目里只有其一有 manifest
my-app.zip
├── app/app.json
└── docs/README.md
```

判定在 `detectPackageRoot()` 里：根有 `app.json` 就直接用根；否则**所有**条目必须收敛到同一个顶层目录，且该目录下有 `app.json`。
打包时如果目标机器直接解压就能看到 `app.json`，形状就是对的。

## 打包前自检

| 检查 | 为什么 |
|---|---|
| `app.json` 是严格 JSON，无注释、无尾逗号 | 解析失败直接 400，错误只说「不是有效的 JSON」 |
| `id` 与预期一致，`version` 已递增 | 同 `id` 重装是**整目录替换**，版本不一致会让用户困惑 |
| 每个 `ui.resources[].entry` 文件都在包里 | 安装期校验，缺文件报「应用缺少 UI 入口文件」 |
| `server.command` 覆盖目标平台（`win32-x64` / `darwin-arm64` …） | 字符串形式对所有平台生效；对象形式缺当前平台会被拒 |
| `server.args` / `cwd` 用的占位符只来自允许集合 | `${APP_ROOT}` / `${APP_DATA}` / `${SESSION_WORKSPACE}` / `${CUBY_USER_DATA}` |
| 没有把密钥写进 `app.json` / `server.env` / `setup.env` | 明文密钥会被 manifest 校验拒绝，改用 `credentials` 声明 |
| 包内没有 `node_modules/.cache`、`__pycache__`、`.git` 之类 | 白占文件数配额，也拖慢解包 |
| 包内没有绝对路径、`..`、反斜杠路径 | `assertSafeZipName()` 逐个拒绝 |

体积与数量上限（安装器侧）：

| 项 | 上限 | 说明 |
|---|---|---|
| zip 文件 | 256 MB | HTTP 上传层 `MAX_APP_PACKAGE_BODY_BYTES`；本地调用 `installAppPackage()` 放宽到 1 GB |
| 解压后 | 1 GB | 逐文件累加，超了直接拒 |
| 文件数 | 20,000 | 不含目录条目、`.DS_Store`、`Thumbs.db`、`__MACOSX/` |

带 embeddable Python + pandas/scipy 的包通常在 1 万到 1.5 万个文件、600 MB 上下，正好在上限内但余量不大；
再叠加 torch 这类依赖就会先撞 1 GB 或 2 万文件，这时应该走「系统运行时 + `setup` 装依赖」的路线。

## 打一个 zip

macOS / Linux（推荐，能保留权限位和符号链接）：

```sh
# 1. 先构建（可选：只有带 UI 构建步骤时才需要）
npm run apps:build -- --apps example-notes

# 2. 在包根目录里打内容（app.json 落在 zip 根）
cd dist/apps/example-notes
zip -ry ../example-notes-0.1.0.zip *

# 3. 或者从上一级把整个文件夹打进去（顶层文件夹形状）
cd dist/apps
zip -ry example-notes-0.1.0.zip example-notes
```

`*` 由 shell 展开成 `app.json`、`server.mjs`、`ui` … 这样的条目名，不带 `./` 前缀；它**不会**带上隐藏文件，
需要时显式列出来。别写成 `zip -ry ../x.zip .`：`zip` 遇到 `.` 会把条目存成 `./app.json`，安装器按「路径里含 `.`」
直接拒绝。

`-y` 让 zip 把符号链接存成链接而不是**跟随链接把目标内容复制一遍**（自带 Python 的包里这会差出几百 MB，而且语义错了）。
`-r` 是递归。也别加 `-X`：它会丢掉扩展属性。

Windows PowerShell 只能打「无自带运行时、无符号链接」的包：

```powershell
Compress-Archive -Path .\example-notes\* -DestinationPath example-notes.zip -Force
```

`Compress-Archive` **不写 Unix 权限位，也不保存符号链接**。包只在 Windows 上安装没问题（Windows 不看权限位），
但一旦拿到 macOS / Linux 安装，`bin/python3` 没有执行位会以 `EACCES` 起不来，链接则变成普通文件。
要产出跨平台包，请在 macOS / Linux（或 WSL）上打。

## 权限位与符号链接

自带解释器、自带 `.so` 的包必须注意这两件事：

```sh
# 打之前先给执行位
chmod +x runtime/bin/python3

# 打完检查：符号链接应显示 lrwxrwxrwx，执行文件应有 x
zipinfo -l example-notes.zip | grep -E '^l|python3'
```

安装器按 zip 条目里的 `unixPermissions` 恢复 mode（仅非 Windows），按 `(mode & 0o170000) === 0o120000` 识别符号链接。
所以**压缩工具必须写这些字段**，上面推荐的 `zip -ry` 会写。

符号链接的规则：

- 只允许**相对**链接，且必须落在应用目录内；绝对路径、`../` 越界、`a -> b -> /etc` 这类链式逃逸在解包阶段就拒绝。
- 链接在文件全部落盘、目录换到最终位置**之后**才创建 —— 这是为了让 `pip --target` / venv 写下的绝对路径是对的，
  也为了不让 `a -> b` 变成「穿过链接写到链接目标」。
- Windows 上目录链接退化为 junction（不需要开发者模式）；**文件**链接需要开发者模式或管理员权限，建不出来就直接报错，
  不会悄悄变成一个同名目录（那样应用读文件会 `ENOENT`，更难查）。

典型的多版本布局：

```
runtime/
├── current -> versions/v1        # 目录链接：Windows 上是 junction
└── versions/v1/bin/python3
```

## 自带运行时

```json
"runtime": { "kind": "python", "version": "3.12", "bundled": true },
"server": {
  "command": "runtime/current/bin/python3",
  "args": ["-B", "-m", "app.server"],
  "cwd": "${APP_ROOT}"
}
```

- `bundled: true` 配**裸命令**（`python`、`node`）是 manifest 错误：既然声明了自带，就必须给包内路径。
- `command` 里有路径分隔符的，一律解析到 `${APP_ROOT}` 内，越界拒绝；裸命令才去查 `PATH`。
- 声明了 `runtime.version` 时安装会真的执行一次 `--version` 核对：不符或问不出结果直接 400。
  探测只对 `kind: "python"` / `"node"` 生效，`"binary"` 视为不透明产物跳过。
  若你的 `server.command` 不是解释器本身（例如 `bin/myserver`），不要写 `runtime.version`，否则必然探测失败。
- 用**系统**运行时（`runtime.kind` 存在但 `bundled` 不为 `true`）时，需要用户环境有 `CUBY_ALLOW_SYSTEM_RUNTIME=1`。
  面向普通用户发布时别依赖这个开关，要么自带，要么在文档里写清前置条件。

裁剪建议（按收益排序）：

1. 删 `__pycache__/`、`*.pyc`、`.pytest_cache/`、`.mypy_cache/`、`tests/`、`docs/`；
2. Node 侧删 `node_modules/**/{test,tests,__tests__,example,examples,docs,*.md,*.map}`；
3. 保留 `*.dist-info/`（`importlib.metadata` 要读），保留 `.so` / `.dll` / `.dylib` 的同目录兄弟版本；
4. 别在包里放 venv —— 见下一节。

## 用 `setup` 代替塞 venv

把 venv 打进 zip 通常不成立：`pyvenv.cfg` 和 shebang 里写的是**打包机**的绝对路径，到用户机器上就是死的。
安装期钩子才是对的做法：

```json
"runtime": { "kind": "python", "version": "3.12", "bundled": true },
"setup": {
  "command": "runtime/current/bin/python3",
  "args": ["-B", "-m", "pip", "install", "-r", "requirements.txt",
           "--no-index", "--find-links", "wheels"],
  "cwd": "${APP_ROOT}",
  "env": { "PIP_CACHE_DIR": "${APP_ROOT}/.pip-cache" },
  "timeout": 600
}
```

- 在目录**换入最终位置之后**执行，所以 `pip --target` / venv 记录的前缀是对的。
- 每次安装/升级都会重跑，**必须幂等**：先 `test -d` 再决定要不要建，或者干脆用 `pip install --upgrade`。
- 默认 300 s，可配到 1800 s；超时按进程树 kill。
- 继承 Cuby 进程环境（代理、证书、`HOME`），再被 `setup.env` 覆盖，并额外注入 `APP_ROOT`。
- 只允许 `${APP_ROOT}` / `${CUBY_USER_DATA}`：安装发生在登录之前，`${APP_DATA}` 还不存在。
- 失败会回滚到上一个版本，registry 不更新，并写 `.setup-logs/<id>.log`（完整输出，界面只显示尾部）。
- `setup` 拿不到凭证，需要密钥的初始化放到首次启动，而不是这里。

离线分发可以走 `--find-links wheels`：把 `.whl` 一起打进包，安装期只做本地解包，不依赖网络和 PyPI。
这时 `wheels/` 的文件数也要算进 2 万的上限。

## 安装过程做了什么

知道顺序，才知道报错停在哪一步：

1. 读 zip，丢掉目录条目与垃圾项（`.DS_Store`、`Thumbs.db`、`__MACOSX/`），检查路径合法性与文件数；
2. 解析包根、读出所有符号链接的**链接文本**（此时还不创建）；
3. 解包到 `$CUBY_USER_APPS_DIR/.install-XXXX/` 暂存目录，按 `unixPermissions` 恢复权限位；
4. 校验链接目标（纯路径计算，越界即拒），读 `app.json` 并做 manifest 校验；
5. 把旧版本重命名为 `<id>.old-<时间戳>`，暂存目录 rename 成 `<id>/`（同一文件系统内，原子换入）；
6. 创建符号链接 → 校验 UI 入口存在 → 探测运行时（含版本）→ 执行 `setup`；
7. 对最终落盘目录算 SHA-256（**含 setup 装出来的依赖**），写入 `registry.json`，删掉备份。

任一步失败：删新目录、恢复旧版本、registry 不动。所以「装失败」不会留下半个应用，也不会顶掉原来能用的版本。

## 装完自检

```sh
# 1. 落地目录与权限位
ls -l "$CUBY_USER_APPS_DIR/<id>/runtime/current/bin/"     # 默认 ~/.cuby/apps/<id>

# 2. registry 里有记录（id / version / hash）
cat "$CUBY_USER_APPS_DIR/registry.json"

# 3. setup 失败时的完整输出
cat "$CUBY_USER_APPS_DIR/.setup-logs/<id>.log"
```

界面侧：侧栏出现条目、状态点是绿色、点开能渲染首页。
如果状态点是红色，看 `<userData>/logs/apps/<id>.log`（默认 `~/.cuby/logs/apps/<id>.log`，超 2 MB 轮转一代），
应用自己的 stderr 全文在那里，界面提示里只有尾部 4 KB。

## 故障对照

| 现象 | 原因 |
|---|---|
| 「应用包根目录缺少 app.json」 | manifest 埋在两层以下，或包里有多个顶层条目 |
| 「应用包文件过多」 | 超 2 万文件，通常是没清 `__pycache__` 或打包了 `node_modules` 全量 |
| 「应用包解压后体积超过上限」 | 超 1 GB，一般是把 venv 或模型权重塞进了包 |
| 「应用包内存在绝对路径」/「非法路径」 | 用了 `zip -j` 之外的反斜杠路径、`..`，或从 Windows 资源管理器压缩出的怪路径 |
| macOS/Linux 上 `EACCES`、状态 failed | 执行位没保住：打包时漏了 `chmod +x`，或用了 `Compress-Archive` |
| Windows 上装完能开但读文件 `ENOENT` | 文件类符号链接没建成（缺开发者模式），实际应该已经在安装期报错；检查是否绕过了上传通道 |
| 安装被拒，提示版本不符 | 包内解释器版本与 `runtime.version` 不一致，`python -V` / `node -v` 复核 |
| 装成功但侧栏红点「启动后立即退出」 | 看 `logs/apps/<id>.log`：多半是 `server.command` 的路径或 `cwd` 不对 |
| `setup` 失败并回滚 | 看 `.setup-logs/<id>.log` 最后一段；离线安装时先确认 `wheels/` 里有所需平台的 wheel |

## 分发前的最后三件事

1. **在一台干净机器上装一遍**：`~/.cuby/apps` 清空、没有系统 Python / Node，验证自带运行时路径真的成立。
2. **升级路径走一遍**：同一 `id` 装 v2 覆盖 v1，确认旧目录被替换、`setup` 幂等、用户数据（`${APP_DATA}`）没被清。
3. **确认包是可信代码**：v1 的 app server 没有 OS 沙箱，装包等于让对方代码以你的用户身份运行。只装你信任来源的包。

## 参考

- [开发者指南](./app-dev-guide.zh-CN.md) —— manifest 字段、server / UI 契约、CSP、显示模式
- [应用包设计](../superpowers/specs/2026-11-21-cuby-app-packages-design.md) —— 上限、软链接、setup 的取舍记录
- `App/memmy-agent/src/apps/install.ts` —— 安装器实现
- `App/memmy-agent/src/apps/setup.ts` —— 安装期钩子
- `apps/example-notes/` —— 最小可打包示例
