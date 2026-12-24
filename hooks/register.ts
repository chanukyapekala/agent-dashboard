import type { Register } from 'claude-code'

import { PAGE } from './page'

// Writes every session and subagent of this Claude Code process to a Claude
// artifact dashboard (Data type) through the claude-artifacts MCP server.
// Rows live at data/cc/agents/<id>; the page builds lineage from `parent`.

const SERVER = 'claude-artifacts'
const DATA_TYPE = '7dfcf06e-b15d-4b48-aeaf-1d6edfc6d7a0'
const COLLECTION = 'data/cc/agents'
const FLUSH_MS = 15_000
const MAX_ACTIVITY = 30

type Row = Record<string, unknown> & { activity?: { at: string; text: string }[] }

// Module state: starts over on reload, which only costs a re-read of versions.
const versions = new Map<string, number>()
const pending = new Map<string, Row>()
const toolUses = new Map<string, number>()
let sessionRowId = ''
let sessionTokens = 0
let project: { project: string; repo_url: string; branch: string } | null = null
let chain: Promise<unknown> = Promise.resolve()
let timerStarted = false

const iso = (ms: number) => new Date(ms).toISOString()
const clip = (s: string, n = 90) => (s.length > n ? s.slice(0, n - 1) + '…' : s).replace(/\s+/g, ' ').trim()
const rowId = (agentId?: string) => (agentId ? `agent-${agentId}` : sessionRowId)

function text(res: any): string {
  return (res?.content ?? []).map((c: any) => (c?.type === 'text' ? c.text : '')).join('\n')
}

async function slug($: any): Promise<string | undefined> {
  const s = await $.store.get('slug')
  return typeof s === 'string' && s ? s : undefined
}

async function readVersion($: any, s: string, path: string): Promise<number | undefined> {
  const r = await $.mcp.call(SERVER, 'db_get', { slug: s, path })
  const t = text(r)
  if (/"exists"\s*:\s*false/.test(t)) return undefined
  const m = t.match(/"version"\s*:\s*(\d+)/)
  return m ? Number(m[1]) : undefined
}

// One merge write, retried once after re-reading the version on a conflict.
async function write($: any, id: string, data: Row): Promise<void> {
  const s = await slug($)
  if (!s) return
  const path = `${COLLECTION}/${id}`
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!versions.has(path)) {
      const v = await readVersion($, s, path)
      if (v !== undefined) versions.set(path, v)
    }
    const op: any = { op: 'merge', path, data }
    if (versions.has(path)) op.ifVersion = versions.get(path)
    const r = await $.mcp.call(SERVER, 'db_write', { slug: s, ops: [op] })
    const m = text(r).match(/"results"\s*:\s*\[\s*\{\s*"version"\s*:\s*(\d+)/)
    if (!r?.isError && m) { versions.set(path, Number(m[1])); return }
    versions.delete(path)
  }
}

// Queue a change; activity lines are appended, other fields overwrite.
function stage(id: string, fields: Row) {
  if (!id) return
  const cur = pending.get(id) ?? {}
  const { activity, ...rest } = fields
  const next: Row = { ...cur, ...rest }
  if (activity?.length) next.activity = [...(cur.activity ?? []), ...activity]
  pending.set(id, next)
}

// Activity is kept whole in the row, so merge new lines onto the stored list.
const stored = new Map<string, { at: string; text: string }[]>()

function flush($: any): Promise<unknown> {
  chain = chain.then(async () => {
    const batch = [...pending.entries()]
    pending.clear()
    for (const [id, fields] of batch) {
      if (fields.activity) {
        const all = [...(stored.get(id) ?? []), ...fields.activity].slice(-MAX_ACTIVITY)
        stored.set(id, all)
        fields.activity = all
      }
      try { await write($, id, fields) } catch { /* dashboard is best effort */ }
    }
  })
  return chain
}

function log(id: string, msg: string, now: number) {
  stage(id, { activity: [{ at: iso(now), text: clip(msg) }] })
}

async function detectProject($: any, cwd: string) {
  const git = async (...a: string[]) => {
    try {
      const r = await $.process.run(['git', ...a], { cwd, timeoutMs: 5000 })
      return r.exitCode === 0 ? r.stdout.trim() : ''
    } catch { return '' }
  }
  const remote = await git('remote', 'get-url', 'origin')
  const branch = await git('rev-parse', '--abbrev-ref', 'HEAD')
  const m = remote.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/)
  const host = remote.match(/^(?:https?:\/\/|git@)([^/:]+)/)?.[1] ?? 'github.com'
  const name = m?.[1] ?? cwd.split('/').filter(Boolean).pop() ?? cwd
  project = { project: name, repo_url: m ? `https://${host}/${m[1]}` : '', branch }
}

async function startSession($: any, cwd: string) {
  const id = await $.session.id()
  sessionRowId = `session-${id}`
  sessionTokens = 0
  stored.delete(sessionRowId)
  await detectProject($, cwd)
  const now = await $.clock.now()
  stage(sessionRowId, {
    kind: 'session', task: `Claude Code in ${project?.project}`, status: 'running', parent: '',
    ...project, model: '', tokens: null, tool_uses: 0, started: iso(now), ended: '',
  })
  log(sessionRowId, 'session started', now)
  await flush($)
}

const DASH_FIELDS = (title: string) => ({
  meta: { title },
  dataset: {
    title: 'Agent runs',
    description: 'One row per Claude Code session, subagent or worker, written by the agent-dashboard plugin.',
    source: { kind: 'store', path: COLLECTION },
  },
})

async function createDashboard($: any): Promise<string> {
  const r = await $.mcp.call(SERVER, 'create_from_type', { slug: DATA_TYPE, title: 'Claude Code agents' })
  const t = text(r)
  const s = t.match(/"slug"\s*:\s*"([0-9a-f-]{36})"/)?.[1]
  if (r?.isError || !s) throw new Error(clip(t || 'create_from_type failed', 200))
  const f = DASH_FIELDS('Claude Code agents')
  const w = await $.mcp.call(SERVER, 'db_write', {
    slug: s,
    ops: [
      { op: 'set', path: 'dash/meta', data: f.meta },
      { op: 'set', path: 'dash/params', data: { project: '' } },
      { op: 'set', path: 'datasets/agents', data: f.dataset },
      { op: 'set', path: 'files/index.html', data: { text: PAGE } },
    ],
  })
  if (w?.isError) throw new Error(clip(text(w), 200))
  return s
}

// Resolve a claude.ai artifact link (or slug) to its slug and canonical short URL.
async function resolve($: any, ref: string): Promise<{ slug: string; url: string }> {
  const r = await $.mcp.call(SERVER, 'get_artifact', { slug: ref })
  const t = text(r)
  const slug = t.match(/"slug"\s*:\s*"([0-9a-f-]{36})"/i)?.[1]
  const url = t.match(/"url"\s*:\s*"(https:\/\/claude\.ai\/artifact\/[^"]+)"/)?.[1]
  if (r?.isError || !slug) throw new Error(clip(t || 'artifact not found', 200))
  return { slug, url: url ?? `https://claude.ai/artifact/${slug}` }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'agent-dashboard',
      description: 'Live dashboard of sessions and subagents: /agent-dashboard [connect <link>|off]',
    })
    const res = await next(e)
    if (await slug($)) {
      void startSession($, e.cwd)
      if (!timerStarted) { timerStarted = true; $.clock.every(FLUSH_MS, () => { void flush($) }) }
    }
    return res
  })

  on('command.run', { command: 'agent-dashboard' }, async ($, e) => {
    const args = (e.args ?? '').trim()
    try {
      if (args === 'off') {
        await $.store.delete('slug')
        return { text: 'Agent dashboard off for new sessions. The artifact and its rows are kept.' }
      }
      if (args.startsWith('connect')) {
        const ref = args.slice('connect'.length).trim()
        if (!ref) return { text: 'Give the dashboard link: /agent-dashboard connect https://claude.ai/artifact/…' }
        const got = await resolve($, ref)
        await $.store.set('slug', got.slug)
        await $.store.set('url', got.url)
      } else if (!(await slug($))) {
        const got = await resolve($, await createDashboard($))
        await $.store.set('slug', got.slug)
        await $.store.set('url', got.url)
      }
      const s = (await slug($))!
      let url = await $.store.get('url')
      if (typeof url !== 'string') { url = (await resolve($, s)).url; await $.store.set('url', url) }
      if (!sessionRowId) await startSession($, await $.session.cwd())
      if (!timerStarted) { timerStarted = true; $.clock.every(FLUSH_MS, () => { void flush($) }) }
      await flush($)
      return { text: `Agent dashboard: ${url}\nThis session is recorded as ${project?.project ?? ''}${project?.branch ? ' @ ' + project.branch : ''}. Subagents, tokens and activity are recorded automatically.` }
    } catch (err) {
      return { text: `Agent dashboard: could not reach the ${SERVER} MCP server (${clip(String(err), 160)}). Check the link, and that Claude Artifacts is connected in /mcp.` }
    }
  })

  on('agent.spawn', async ($, e, next) => {
    const r: any = await next(e)
    if (!r?.agentId || !(await slug($))) return r
    const info = (await $.agent.list()).find((a: any) => a.id === r.agentId)
    const now = await $.clock.now()
    const id = rowId(r.agentId)
    stage(id, {
      kind: e.subagentType === 'fork' ? 'fork' : 'subagent', task: clip(e.description, 120),
      status: 'running', parent: rowId(info?.parentId), ...project, model: r.model ?? '',
      tokens: null, tool_uses: 0, started: iso(now), ended: '',
    })
    log(id, `spawned as ${e.subagentType}`, now)
    log(rowId(info?.parentId), `started ${e.subagentType}: ${e.description}`, now)
    void flush($)
    return r
  })

  on('agent.report', async ($, e, next) => {
    const r = await next(e)
    if (!(await slug($))) return r
    const info: any = (await $.agent.list()).find((a: any) => a.id === e.agentId)
    const tokens = (info?.usage ?? []).reduce((n: number, u: any) =>
      n + (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), 0)
    const now = await $.clock.now()
    const id = rowId(e.agentId)
    const status = e.status === 'completed' ? 'done' : e.status
    stage(id, { status, ended: iso(now), tokens: tokens || null, tool_uses: toolUses.get(id) ?? 0, cost_usd: info?.cost?.usd ?? null })
    log(id, `${status}: ${e.text.split('\n').find(l => l.trim()) ?? ''}`, now)
    void flush($)
    return r
  })

  on('turn.step', async function* ($, e, next) {
    const r: any = yield* next(e)
    if (!(e as any).agentId && r?.usage && sessionRowId) {
      const u = r.usage
      sessionTokens += (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
      stage(sessionRowId, { tokens: sessionTokens, model: u.model ?? '' })
    }
    return r
  })

  on('prompt.submit', async ($, e, next) => {
    if (sessionRowId) log(sessionRowId, `prompt: ${(e as any).text ?? ''}`, await $.clock.now())
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const ran: any = await next(e)
    if (!sessionRowId) return ran
    const a: any = e
    const id = rowId(a.agentId)
    toolUses.set(id, (toolUses.get(id) ?? 0) + 1)
    const failed = ran?.deny !== undefined || ran?.isError === true
    let line = ''
    switch (a.tool) {
      case 'Bash': line = `$ ${a.description || a.command}`; break
      case 'Edit': case 'Write': case 'NotebookEdit': line = `${a.tool.toLowerCase()} ${a.file_path ?? a.notebook_path ?? ''}`; break
      case 'Agent': case 'Read': case 'Grep': case 'Glob': case 'ToolSearch': line = ''; break
      default: line = a.tool.startsWith('mcp__') ? `mcp ${a.tool.split('__').slice(1).join('/')}` : a.tool
    }
    if (line && !line.includes(`/${COLLECTION}`) && !line.includes('db_write') && !line.includes('db_get')) {
      log(id, failed ? `✗ ${line}` : line, await $.clock.now())
    }
    stage(id, { tool_uses: toolUses.get(id) })
    return ran
  })

  on('session.end', async ($, e, next) => {
    if (sessionRowId && (await slug($))) {
      const now = await $.clock.now()
      const cost = (await $.session.usage())?.cost?.usd
      stage(sessionRowId, { status: 'done', ended: iso(now), tokens: sessionTokens || null, cost_usd: cost ?? null })
      log(sessionRowId, 'session ended', now)
      await flush($)
    }
    return next(e)
  })
}
