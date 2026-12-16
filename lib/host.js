import {
  CONTINUE_TEXT,
  DEFAULT_ENABLED,
  DEFAULT_MAX_AGE_MS,
  DEFAULT_MAX_PARALLEL,
  ENABLED_FIELD,
  PACKAGE_NAME,
  PLUGIN_ID,
  SETTINGS_NAMESPACE,
  normalizeEnabled,
  pickResumeSet,
  foldLoggedRoute,
  messageIsResumeNotice,
  qualifySession,
  resolveSessionPreset,
} from './logic.js'
export {
  CONTINUE_TEXT,
  DEFAULT_ENABLED,
  DEFAULT_MAX_AGE_MS,
  DEFAULT_MAX_PARALLEL,
  ENABLED_FIELD,
  PACKAGE_NAME,
  PLUGIN_ID,
  SETTINGS_NAMESPACE,
  normalizeEnabled,
  foldLoggedRoute,
  messageIsResumeNotice,
  pickResumeSet,
  qualifySession,
}

/** Factory receives the versioned StarPivot host API after admission. */
export default function createHost(api) {
  const { snapshotSessionEvents, readPersistedSession, installModelSelection, settingsNamespace, createUserMessage, z } = api


const name = PLUGIN_ID

const inject = ['agents', 'sessionPersistence']


/** Durable schema; also the wire envelope the browser scope validates against. */
const RestartContinueSchema = z.object({
  [ENABLED_FIELD]: z.boolean().default(DEFAULT_ENABLED),
})


const Config = z.object({
  /**
   * Boot auto-continue switch. DSH 0.2.1 no longer exposes `settings.register`,
   * so the durable switch is this entry's own config (profile `componentConfigs`)
   * instead of a plugin-owned settings namespace.
   */
  enabled: z.boolean().default(DEFAULT_ENABLED),
  /** Milliseconds after an interruption during which a root may auto-continue. */
  maxAgeMs: z.number().default(DEFAULT_MAX_AGE_MS),
  /** Maximum concurrent cold resumes on one boot. */
  maxParallel: z.number().default(DEFAULT_MAX_PARALLEL),
})


/**
 * Read the live on/off preference, defaulting to on.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @returns {boolean}
 */
function readEnabled(ctx, config) {
  // Config wins: it is the only durable switch the current Host still offers.
  if (typeof config?.enabled === 'boolean') return normalizeEnabled(config.enabled)
  // Older compositions stored the switch in a plugin settings namespace. Read it
  // only when that API still exists; a missing or turned-off section means on.
  const settings = ctx.get('settings')
  if (settings === undefined || typeof settings.get !== 'function') return DEFAULT_ENABLED
  try {
    const section = settings.get(settingsNamespace(SETTINGS_NAMESPACE))
    return normalizeEnabled(section?.[ENABLED_FIELD])
  } catch {
    // namespace not registered yet, or a thin composition without settings
    return DEFAULT_ENABLED
  }
}


/**
 * Collect archived session ids when the workspace registry is mounted.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @returns {Set<string>}
 */
function archivedIds(ctx) {
  const registry = ctx.get('workspaceRegistry')
  const ids = registry?.archivedSessionIds
  return new Set(Array.isArray(ids) ? ids : [])
}


/**
 * Join the stored preset and install model selection so the first Continue
 * request uses the logged route (else the Host default) and the same tools.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{header: object, events: readonly object[]}} inspected
 * The unpublished agent arrives as AgentSetup's second argument; reading
 * `agentCtx.agent` throws on current Cordis ("cannot get property without inject").
 * @returns {(agentCtx: import('@deepseek-ai/cordis').Context, agent?: object) => Promise<void>}
 */
function resumeSetup(ctx, inspected) {
  return async (agentCtx, setupAgent) => {
    const agent = setupAgent
    if (agent !== undefined) {
      const defaults = ctx.get('agentDefaultModel')
      let picked
      installModelSelection(agentCtx, {
        get current() {
          if (picked !== undefined) return picked
          const loggedHeader = agent.session.requestHeader?.()
          const logged = loggedHeader?.config
          if (logged !== undefined) {
            return {
              provider: logged.provider,
              model: logged.model,
              // An effort the adapter defaulted is not a conversation choice.
              ...logged.reasoningEffort === undefined
                || loggedHeader.adapterDefaults?.reasoningEffort === true
                ? {}
                : { reasoningEffort: logged.reasoningEffort },
            }
          }
          return defaults?.currentSelection?.()
        },
        set current(next) {
          picked = next
        },
        assembled: undefined,
      })
    }
    const presets = ctx.get('agentPresets')
    if (presets === undefined) return
    const presetId = resolveSessionPreset({
      header: inspected.header ?? inspected.meta ?? {},
      events: inspected.events ?? [],
    })
    await presets.mount(agentCtx, presetId)
  }
}


/**
 * Whether the Agent already has a restart Continue notice queued.
 * @param {import('@deepseek-ai/dsh-agent').Agent} agent
 * @returns {boolean}
 */
function queuedResume(agent) {
  const pending = [...(agent.inbox?.nextTurn ?? []), ...(agent.inbox?.nextStep ?? [])]
  return pending.some(message => messageIsResumeNotice(message))
}


/**
 * Send the Continue notice. Skip a live running agent or a queued notice.
 * @param {import('@deepseek-ai/dsh-agent').Agent} agent
 * @returns {boolean}
 */
function wake(agent) {
  if (agent.status === 'running') return false
  if (queuedResume(agent)) return false
  agent.followup(createUserMessage({
    content: [{ type: 'text', text: CONTINUE_TEXT }],
    source: {
      kind: 'plugin',
      plugin: PACKAGE_NAME,
      form: 'notice',
      summary: 'Resumed after restart',
    },
  }))
  return true
}


/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{maxAgeMs?: number, maxParallel?: number}} config
 */
function apply(ctx, config) {
  const maxAgeMs = Number(config?.maxAgeMs) > 0 ? Number(config.maxAgeMs) : DEFAULT_MAX_AGE_MS
  const maxParallel = Number(config?.maxParallel) > 0 ? Number(config.maxParallel) : DEFAULT_MAX_PARALLEL

  console.log(`[restart-continue] apply: mounted (maxAgeMs=${maxAgeMs} maxParallel=${maxParallel})`)

  // Hosts before 0.2.1 exposed a plugin settings namespace; current Hosts derive
  // settings from the entry Config instead. Register only when that API is real.
  ctx.inject(['settings'], (settingsCtx) => {
    const settings = settingsCtx.settings
    if (typeof settings?.register !== 'function') {
      console.log('[restart-continue] settings namespace API absent; the switch lives in componentConfigs.enabled')
      return
    }
    try {
      settings.register(settingsNamespace(SETTINGS_NAMESPACE), RestartContinueSchema)
      console.log(`[restart-continue] settings namespace "${SETTINGS_NAMESPACE}" registered`)
    } catch (error) {
      // A refused registration must not take the boot sweep down with it.
      console.warn(`[restart-continue] WARN settings namespace registration failed: ${String(error)}`)
    }
  })

  ctx.inject(['agents', 'sessionPersistence'], (ready) => {
    // ctx.logger has no console exporter in product profiles; mirror every line to
    // stdout so `pm2 logs dsh-web` shows the boot decision instead of losing it.
    const logger = ctx.logger
    const log = {
      info: (message) => {
        console.log(`[restart-continue] ${message}`)
        try { logger?.info?.(message) } catch { /* a logger sink cannot fail policy */ }
      },
      warn: (message) => {
        console.warn(`[restart-continue] WARN ${message}`)
        try { logger?.warn?.(message) } catch { /* a logger sink cannot fail policy */ }
      },
    }
    const scheduled = new Set()
    let swept = false

    /**
     * Run `fn` after the settings namespace exists (so a stored off is
     * honored) and workspaceRegistry has had a chance to mount. A
     * composition without those services still continues after the timeout.
     * @param {() => void} fn
     */
    const afterOptionalServices = (fn) => {
      let done = false
      const once = () => {
        if (done) return
        done = true
        fn()
      }
      const namespaceReady = () => {
        const settings = ctx.get('settings')
        if (settings === undefined) return false
        try {
          return settings.describe().some(row => row.ns === settingsNamespace(SETTINGS_NAMESPACE))
        } catch {
          return false
        }
      }
      const registryReady = () => ctx.get('workspaceRegistry') !== undefined
      if (namespaceReady() && registryReady()) {
        queueMicrotask(once)
        return
      }
      const missing = ['settings', 'workspaceRegistry'].filter(name => ctx.get(name) === undefined)
      if (missing.length > 0) {
        ctx.inject(missing, () => {
          if (namespaceReady() && registryReady()) once()
        })
      }
      let polls = 0
      const settle = setInterval(() => {
        polls += 1
        if (namespaceReady() && registryReady()) {
          clearInterval(settle)
          once()
          return
        }
        if (polls >= 20) {
          clearInterval(settle)
          once()
        }
      }, 250)
      settle.unref?.()
      ctx.effect(() => () => { clearInterval(settle) }, 'restart-continue: optional-service wait')
    }

    /**
     * Live Session dropped the `events` getter.
     * @param {{snapshotEvents?: () => readonly object[], events?: readonly object[]}} session
     * @returns {readonly object[]}
     */
    const sessionLog = (session) => {
      return snapshotSessionEvents(session)
    }

    /**
     * Persistence dropped `inspect()`; `list()` now returns snapshots.
     * @param {string} id
     */
    const readPersisted = async (id) => {
      return await readPersistedSession(ready.sessionPersistence, id)
    }

    /**
     * Read one persisted id, or reuse a live session's events.
     * @param {string} id
     */
    const loadSession = async (id) => {
      const live = ctx.get('sessions')?.get?.(id)
      if (live !== undefined) {
        return { header: live.header, events: sessionLog(live), live }
      }
      const persisted = await readPersisted(id)
      return { header: persisted.header, events: persisted.events, live: undefined }
    }

    /**
     * Resume one qualified id once.
     * @param {string} id
     */
    const resumeOne = async (id) => {
      if (scheduled.has(id)) return
      scheduled.add(id)
      try {
        const loaded = await loadSession(id)
        const verdict = qualifySession({
          header: loaded.header,
          events: loaded.events,
          archived: archivedIds(ctx).has(id),
        }, { now: Date.now(), maxAgeMs })
        if (!verdict.ok) {
          log.info(`restart-continue: skip ${id} (${verdict.reason})`)
          return
        }
        const existing = ready.agents.get(id)
        if (existing !== undefined) {
          if (wake(existing)) log.info(`restart-continue: woke live ${id}`)
          return
        }
        const logged = foldLoggedRoute(loaded.events)
        const defaults = ctx.get('agentDefaultModel')?.currentSelection?.()
        const route = logged ?? (defaults?.provider && defaults?.model
          ? { provider: defaults.provider, model: defaults.model, ...defaults.reasoningEffort === undefined ? {} : { reasoningEffort: defaults.reasoningEffort } }
          : undefined)
        const handle = await ready.agents.resume({
          resumeSessionId: id,
          ...route === undefined ? {} : { agentOptions: route },
          setup: resumeSetup(ctx, loaded),
        })
        if (wake(handle.agent)) log.info(`restart-continue: resumed ${id} on ${route?.provider ?? '?'}/${route?.model ?? '?'}`)
      } catch (error) {
        scheduled.delete(id)
        log.warn(`restart-continue: resume "${id}" failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
      }
    }

    const sweep = async () => {
      if (swept) return
      swept = true
      log.info(`restart-continue: boot sweep start (enabled=${readEnabled(ctx, config)})`)
      if (!readEnabled(ctx, config)) {
        log.info('restart-continue: disabled; skipping boot sweep')
        return
      }
      const archived = archivedIds(ctx)
      const snapshots = await ready.sessionPersistence.list()
      const liveSessions = ctx.get('sessions')
      const candidates = []
      const reasons = new Map()
      for (const snapshot of snapshots) {
        const header = snapshot.header
        if (header === undefined) continue
        if (archived.has(header.id)) continue
        if (!header.cwd) continue
        if (header.origin === 'subagent' || header.origin === 'automation') continue
        let verdict
        try {
          let events
          const live = liveSessions?.get?.(header.id)
          events = live !== undefined ? sessionLog(live) : (await readPersisted(header.id)).events
          verdict = qualifySession({
            header,
            events,
            archived: archived.has(header.id),
          }, { now: Date.now(), maxAgeMs })
        } catch (error) {
          log.warn(`restart-continue: qualify "${header.id}" failed: ${String(error)}`)
          reasons.set('qualify-error', (reasons.get('qualify-error') ?? 0) + 1)
          continue
        }
        reasons.set(verdict.reason ?? 'ok', (reasons.get(verdict.reason ?? 'ok') ?? 0) + 1)
        if (!verdict.ok) continue
        log.info(`restart-continue: qualified ${header.id} (interrupted ${new Date(verdict.at).toISOString()})`)
        candidates.push({ id: header.id, at: verdict.at })
      }
      log.info(`restart-continue: scanned ${snapshots.length} session(s); verdicts ${JSON.stringify(Object.fromEntries(reasons))}`)
      const picked = pickResumeSet(candidates, maxParallel)
      if (picked.length === 0) {
        log.info('restart-continue: no interrupted roots to resume')
        return
      }
      log.info(`restart-continue: resuming ${picked.length} interrupted root(s)`)
      await Promise.all(picked.map(item => resumeOne(item.id)))
    }

    // The harness is fail-loud on unhandled plugin rejections (installFailLoud
    // is never uninstalled), so any throw escaping sweep() would boot-loop the
    // whole host — as the 2026-09-10 foldInterruption loop proved. Degrade to
    // a warning: a failed sweep costs one boot's auto-resume, nothing more.
    afterOptionalServices(() => {
      void sweep().catch(error => {
        log.warn(`restart-continue: boot sweep failed: ${String(error)}`)
      })
    })
  })
}
  return { name, inject, RestartContinueSchema, Config, apply }
}
