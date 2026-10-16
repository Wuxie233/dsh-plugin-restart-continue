import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import createHost from '../lib/host.js'
import { DEFAULT_MAX_AGE_MS, PACKAGE_NAME } from '../lib/logic.js'

// Exercise the public host factory and observe resume/followup, without a
// profile, model request, network listener, or running DSH process.
async function boot(rows, { enabled = true } = {}) {
  const resumed = [], notices = [], warnings = []
  const schema = { default() { return this } }
  const api = {
    z: { object: () => schema, boolean: () => schema, number: () => schema },
    settingsNamespace: name => name,
    snapshotSessionEvents: session => session.snapshotEvents(),
    readPersistedSession: async (_persistence, id) => rows.find(row => row.header.id === id),
    installModelSelection() {},
    createUserMessage: message => message,
  }
  const services = {
    settings: {
      register() {},
      describe: () => [{ ns: 'restart-continue' }],
      get: () => ({ enabled }),
    },
    workspaceRegistry: { archivedSessionIds: [] },
    sessionPersistence: { list: async () => rows.map(({ header }) => ({ header })) },
    agents: {
      get() {},
      async resume(options) {
        resumed.push(options.resumeSessionId)
        return { agent: {
          status: 'idle',
          followup: message => notices.push({ id: options.resumeSessionId, message }),
        } }
      },
    },
  }
  const ctx = {
    ...services,
    get: name => services[name],
    inject: (_names, callback) => callback(ctx),
    effect() { throw new Error('Ready services must not start a polling timer') },
    logger: { info() {}, warn: message => warnings.push(message) },
  }
  createHost(api).apply(ctx, {})
  await setImmediate()
  assert.deepEqual(warnings, [])
  return { resumed, notices }
}

const now = Date.now()
function row(id, { age = 1000, origin, source = 'user', open = false } = {}) {
  const at = now - age
  return {
    header: { id, cwd: '/fixture/project', ...(origin ? { origin } : {}) },
    events: [
      { type: 'turn/start', time: at - 1, data: { turn: 1 } },
      { type: 'user/message', time: at, data: { source: { kind: source } } },
      ...open ? [] : [{ type: 'turn/end', time: at, data: { reason: { kind: 'interrupted' } } }],
    ],
  }
}

test('boot resumes recent user roots once, excludes stale, child and automatic work', async () => {
  const result = await boot([
    row('recent'), row('open-tail', { open: true }),
    row('stale', { age: DEFAULT_MAX_AGE_MS + 1000 }),
    row('child', { origin: 'subagent' }),
    row('automation', { origin: 'automation' }),
    row('scheduled-root', { source: 'schedule' }),
    row('automatic-root', { source: 'automation' }),
  ])
  assert.deepEqual(result.resumed.sort(), ['open-tail', 'recent'])
  assert.equal(result.notices.length, 2)
  for (const { message } of result.notices) {
    assert.equal(message.source.kind, 'plugin')
    assert.equal(message.source.plugin, PACKAGE_NAME)
    assert.match(message.content[0].text, /Continue/)
  }
})

test('disabled setting prevents all resumes and notices', async () => {
  assert.deepEqual(await boot([row('recent')], { enabled: false }), { resumed: [], notices: [] })
})

test('a later user turn is eligible after scheduled work', async () => {
  const session = row('user-again')
  session.events.unshift(...row('ignored', { source: 'schedule' }).events)
  assert.deepEqual((await boot([session])).resumed, ['user-again'])
})

test('plugin notices do not turn scheduled work into user work', async () => {
  const session = row('scheduled', { source: 'schedule', open: true })
  session.events.push({ type: 'user/message', time: now, data: { source: { kind: 'plugin', plugin: PACKAGE_NAME } } })
  assert.deepEqual((await boot([session])).resumed, [])
})
