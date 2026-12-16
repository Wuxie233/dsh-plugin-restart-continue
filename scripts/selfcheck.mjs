#!/usr/bin/env node
/**
 * Offline qualification self-check for restart-continue.
 *
 * Reads the persisted session logs under $DSH_HOME/sessions and prints what the
 * next boot sweep would decide, without touching the running host:
 *
 *   DSH_HOME=/root/.dsh-official-base node scripts/selfcheck.mjs
 *   DSH_HOME=... node scripts/selfcheck.mjs --json
 *
 * Nothing here resumes or writes; it only folds stored events through the same
 * pure policy the host uses.
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as zlib from 'node:zlib'
import { qualifySession, foldLoggedRoute } from '../lib/logic.js'

const home = process.env.DSH_HOME ?? join(process.env.HOME ?? '/root', '.dsh')
const sessionsRoot = join(home, 'sessions')
const workspaceFile = join(home, 'storages', 'workspace.json')
const asJson = process.argv.includes('--json')

function readZstd(path) {
  if (typeof zlib.zstdDecompressSync === 'function') return zlib.zstdDecompressSync(readFileSync(path))
  return execFileSync('zstd', ['-dc', path])
}

function* sessionLogs(root) {
  let projects
  try {
    projects = readdirSync(root)
  } catch {
    return
  }
  for (const project of projects) {
    const projectPath = join(root, project)
    let entries
    try {
      if (!statSync(projectPath).isDirectory()) continue
      entries = readdirSync(projectPath)
    } catch {
      continue
    }
    for (const entry of entries) {
      const log = join(projectPath, entry, 'session.v4.jsonl.zstd')
      try {
        if (!statSync(log).isFile()) continue
      } catch {
        continue
      }
      yield log
    }
  }
}

function archivedSessionIds() {
  try {
    const doc = JSON.parse(readFileSync(workspaceFile, 'utf8'))
    return new Set(doc?.global?.archivedSessionIds ?? [])
  } catch {
    return new Set()
  }
}

const archived = archivedSessionIds()
const now = Date.now()
const rows = []
for (const path of sessionLogs(sessionsRoot)) {
  let header
  const events = []
  try {
    for (const line of readZstd(path).toString('utf8').split('\n')) {
      if (line === '') continue
      const event = JSON.parse(line)
      if (header === undefined && event.type === 'session') header = event
      else events.push(event)
    }
  } catch (error) {
    rows.push({ id: path, verdict: { ok: false, reason: `unreadable: ${String(error)}` } })
    continue
  }
  if (header === undefined) continue
  const skipRoot = header.origin === 'subagent' || header.origin === 'automation'
  if (skipRoot || !header.cwd) continue
  const verdict = qualifySession({ header, events, archived: archived.has(header.id) }, { now })
  rows.push({
    id: header.id,
    cwd: header.cwd,
    archived: archived.has(header.id),
    events: events.length,
    route: foldLoggedRoute(events) ?? null,
    verdict,
    at: verdict.ok ? new Date(verdict.at).toISOString() : undefined,
  })
}

const qualifying = rows.filter(row => row.verdict.ok)
if (asJson) {
  console.log(JSON.stringify({ home, now: new Date(now).toISOString(), qualifying, rows }, null, 1))
} else {
  console.log(`DSH_HOME=${home}`)
  console.log(`root sessions scanned: ${rows.length}`)
  for (const row of rows.sort((left, right) => (right.verdict.ok ? 1 : 0) - (left.verdict.ok ? 1 : 0) || left.id.localeCompare(right.id))) {
    const mark = row.verdict.ok ? 'RESUME' : '      '
    console.log(`${mark} ${row.id}  ${row.verdict.reason ?? 'ok'}  ${row.cwd}${row.at === undefined ? '' : `  interrupted=${row.at}`}`)
  }
  console.log(qualifying.length === 0
    ? 'next boot would resume nothing'
    : `next boot would resume ${qualifying.length} conversation(s)`)
}
