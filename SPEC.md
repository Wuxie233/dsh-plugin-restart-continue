# Restart Continue

Accepted contract for `dsh-plugin-restart-continue` (`@wuxie/dsh-restart-continue`).

## Goal

After `dsh web` (or an equivalent host process) restarts, automatically cold-resume user-facing root conversations whose latest turn was crash/reload-interrupted within 24 hours, and let the model continue.

## Scenario

An agent is mid-turn. The host process dies. On the next boot those conversations come back as live agents and continue without a manual “continue”.

## In scope

- Ordinary user root conversations (`header.origin` is not `subagent` or `automation`).
- Latest turn is `interrupted` (including an open tail that a persistence `open`/`read` balances with synthetic closers).
- Interruption timestamp is within the last 24 hours.
- Cold-resume the Agent, then send one plugin-source Continue notice.
- Conversations waiting on approval / question / plan review still continue.
- Default on; General Settings toggle can disable the next boot.
- Subagents and AgentTeams members are not started by this plugin.
- Half-finished tools keep DSH crash-repair text; the Continue notice reminds the model not to replay side effects blindly.
- Skip archived conversations.
- Skip identities with no project `cwd` (Host resume refuses them).
- Host boot scan once; no browser connection required.
- Failures log a warning and do not interrupt the UI.

## Out of scope

- No DSH source change.
- No Cursor-style open-tab-set restore (page refresh already restores the last selected conversation).
- No resume because of an active Goal or a pending inbox alone.
- The Continue notice is plugin-sourced, so it does not rearm Goal.
- No resume of interruptions older than 24 hours, blanks, or completed turns.
- No automatic replay of non-idempotent tools.
- No extra modal.

## Settled decisions

- Qualify set: latest crash/reload-interrupted root turn only.
- Waiting on the user: still continue.
- Subagents: root only.
- Mode: default auto, settings can disable.
- Stale cutoff: 24 hours.
- Tool safety: existing DSH repair copy plus a Continue reminder.

## Acceptance

- Restart during a root turn: a 24h-interrupted conversation cold-resumes and a Continue turn appears.
- Settings off: those conversations stay cold; no model request from this plugin.
- Interrupted subagent: not started by this plugin.
- Interrupted more than 24h ago: not started.
- One Continue per session per boot. Host `session.list` at DSH HEAD does not schedule a Continue; still skip a leftover `dsh-host-apiproxy` notice in older logs.

## Seams

- Qualification is a pure fold over `{ header, events }` plus `now`.
- Resume uses `ctx.agents.resume` with unpublished setup that installs model selection (logged `requestHeader()`, skipping adapter-defaulted effort, else `agentDefaultModel`) and mounts the stored preset (local `resolveSessionPreset` over the log + `agentPresets.mount`).
- Wake uses `agent.followup(createUserMessage({ source: { kind: 'plugin', plugin: '@wuxie/dsh-restart-continue', form: 'notice' } }))`.
- Do not call `session.prompt` (that attests `kind: 'user'` and would let the model rearm Goal).
- Dedup: skip when the agent is already `running`; skip when a plugin Continue notice from this package, `restart-continue`, or leftover `dsh-host-apiproxy` already follows the interrupted turn. Host `session.list` no longer auto-continues.

## Constraints

- New repo under `~/CODE/dsh-plugins/restart-continue/`.
- Copy-deploy; never symlink.
- Package name identical in `package.json` `name`, `lib/client.js` module id, and `cordis.patch.yml` `name`.
- Host half needs a dsh web restart; browser half needs a refresh.
- `Config` is a schemastery schema.

## Assumptions

- Eligible roots resume in parallel, capped at 8.
- Projection-cache `interrupted` is a hint only; persistence `open`/`read` (or live `snapshotEvents()`) is authoritative for the 24h timestamp.
