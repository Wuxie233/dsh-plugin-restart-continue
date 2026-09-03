# AGENTS.md

dsh 双半插件：host 启动时冷恢复被打断的用户根对话，通用设置里可关。

## Architecture

- `lib/logic.js` 纯函数：资格判定、去重、24h 窗口、并行上限。
- `lib/index.js` host 半：注册 `restart-continue` 设置命名空间；启动扫 persistence；`agents.resume` + plugin followup。
- `lib/client.js` 浏览器半：General Settings → 重启后续跑。
- Deploy by copy (`install.sh`), never symlink.

## Conventions

- Edit → `./install.sh` → restart dsh web（host 半）；刷新页面（浏览器半）。
- Package name must stay identical in three places: `package.json` `name`, `lib/client.js` `__ModuleLoader__.load({ id })`, and the `cordis.patch.yml` mount row `name`.
- Continue source is `{ kind: 'plugin', plugin: '@wuxie/dsh-restart-continue' }`. Do not use `session.prompt` — that attests `kind: 'user'` and would let the model rearm Goal.

## Gotchas & Decisions

- Verified against DSH 0.1.2-alpha.5 (`b4a2a68`). `installModelSelection(agentCtx, ModelSelectionRef)` still lives on `@deepseek-ai/dsh-agent`. `sessionPersistence.list()` returns `{ header, revision, eventCount?, sizeBytes? }`; there is no `inspect()`. Read a cold log with `open(id, 'read')` + `read()` + `close()`. Live sessions use `snapshotEvents()`, not `.events`. `createUserMessage` still takes `source: { kind: 'plugin', plugin, form: 'notice', summary }`. `workspaceRegistry.archivedSessionIds` is a `readonly SessionId[]`.
- Host `session.list` at HEAD only lists (≤1KB cold probe for `interrupted` as a hint). It does **not** cold-resume or send a Continue. `dsh-host-apiproxy` is gone. This plugin still owns the Goal-disarm plugin Continue notice and inspects eligible roots itself.
- Resume setup must `installModelSelection` (logged `requestHeader()`, skipping adapter-defaulted `reasoningEffort`, else `agentDefaultModel`) and `agentPresets.mount` the stored preset (`resolveSessionPreset` in `lib/logic.js` from the log, not the creation header). Host `session.prompt` does this; a bare `agents.resume` does not. Do not import `resolveSessionPreset` from `@deepseek-ai/dsh-agent-presets` — that export is gone.
- Skip `origin: subagent` / `automation`, archived ids, missing `cwd`.
- Dedup a live `running` agent and any existing plugin Continue from this package, `restart-continue`, or a leftover `dsh-host-apiproxy` notice in older logs.
- `inspect()` balances an open tail in memory; qualification treats that tail as interrupted at the last event time.
- Parallel cap defaults to 8, newest interruption first.
- Browser `createSnapshotStore` is `@deepseek-ai/dsh-client-store` (PLATFORM_MODULES seed). `@deepseek-ai/dsh-client-runtime/client` is not in the module table. Client `require()` also hits `react`, `react/jsx-runtime`, `react-dom`, `react-dom/client`, `@deepseek-ai/cordis`, `@deepseek-ai/dsh-client-ui-slots`, `@deepseek-ai/dsh-client-ui-primitives`. Settings row: `ctx.slots.inject('settings.general.item', ...)`.
- `dsh.client.inject` package-name edges stay informational; runtime service inject is `exports.inject` in `lib/client.js`.

## Commands

- `./install.sh` — 部署到运行时（幂等）
- `node scripts/qualify.test.mjs` — 纯函数
- `node --check lib/client.js`
- 生效验证：`cd ~/.dsh/profiles/web && node -e "await import('@wuxie/dsh-restart-continue')"`

## Module Map

单包。`lib/logic.js` + `lib/index.js` + `lib/client.js`。权威合同：`SPEC.md`。
