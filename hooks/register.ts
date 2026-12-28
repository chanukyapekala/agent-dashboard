import type { Register } from 'claude-code'

// agent-dashboard: records this Claude Code session and every subagent it
// starts as rows in the user's own Claude artifact dashboard, through the
// claude-artifacts MCP server. Every hook only observes: each passes its event
// on unchanged with next(e) and never blocks or rewrites anything.
//
// Every engine call is made plainly inside a hook. Helpers below are pure and
// get what they need (an MCP caller, the time) as ordinary values.

const SERVER = 'claude-artifacts'
const DATA_TYPE = '7dfcf06e-b15d-4b48-aeaf-1d6edfc6d7a0'
const COLLECTION = 'data/cc/agents'
const FLUSH_MS = 15_000
const MAX_ACTIVITY = 30

type Line = { at: string; text: string }
type Row = Record<string, unknown> & { activity?: Line[] }
type Call = (tool: string, args: Record<string, unknown>) => Promise<unknown>

// Module state: starts over on reload, which only costs a re-read of versions.
const versions = new Map<string, number>()
const pending = new Map<string, Row>()
const stored = new Map<string, Line[]>()
const toolUses = new Map<string, number>()
let dashSlug = ''
let sessionRowId = ''
let sessionTokens = 0
let project = { project: '', repo_url: '', branch: '' }
let caller: Call | null = null
let chain: Promise<unknown> = Promise.resolve()
let timerStarted = false
// Directory each running row works in, so its git state can be refreshed.
const cwds = new Map<string, string>()
type Run = (argv: string[], cwd: string) => Promise<{ exitCode: number; stdout: string }>

const iso = (ms: number) => new Date(ms).toISOString()
const clip = (s: string, n = 90) => (s.length > n ? s.slice(0, n - 1) + '…' : s).replace(/\s+/g, ' ').trim()
const rowId = (agentId?: string) => (agentId ? `agent-${agentId}` : sessionRowId)
const tokensOf = (u: any) =>
  (u?.input_tokens ?? 0) + (u?.output_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0)

function text(res: any): string {
  return (res?.content ?? []).map((c: any) => (c?.type === 'text' ? c.text : '')).join('\n')
}

function parseProject(cwd: string, remote: string, branch: string) {
  const m = remote.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/)
  const host = remote.match(/^(?:https?:\/\/|git@)([^/:]+)/)?.[1] ?? 'github.com'
  return {
    project: m?.[1] ?? cwd.split('/').filter(Boolean).pop() ?? cwd,
    repo_url: m ? `https://${host}/${m[1]}` : '',
    branch,
  }
}

// Git state of one working directory: branch, worktree, ahead/behind, dirty files.
// Two read-only git calls; any failure leaves the fields blank.
async function gitState(run: Run, cwd: string): Promise<Row> {
  const st = await run(['git', 'status', '--porcelain=v2', '--branch'], cwd)
  if (st.exitCode !== 0) return {}
  let branch = '', ahead: number | null = null, behind: number | null = null, dirty = 0
  for (const l of st.stdout.split('\n')) {
    if (l.startsWith('# branch.head ')) branch = l.slice(14).trim()
    else if (l.startsWith('# branch.ab ')) {
      const m = l.match(/\+(\d+) -(\d+)/)
      if (m) { ahead = Number(m[1]); behind = Number(m[2]) }
    } else if (l && !l.startsWith('#')) dirty++
  }
  const rp = await run(['git', 'rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'], cwd)
  const [top = '', gitDir = '', common = ''] = rp.exitCode === 0 ? rp.stdout.trim().split('\n') : []
  const worktree = gitDir && common && gitDir !== common ? top : ''
  return { branch: branch === '(detached)' ? 'detached' : branch, worktree, ahead, behind, dirty }
}

async function readVersion(call: Call, path: string): Promise<number | undefined> {
  const t = text(await call('db_get', { slug: dashSlug, path }))
  if (/"exists"\s*:\s*false/.test(t)) return undefined
  const m = t.match(/"version"\s*:\s*(\d+)/)
  return m ? Number(m[1]) : undefined
}

// One merge write, retried once after re-reading the version on a conflict.
async function write(call: Call, id: string, data: Row): Promise<void> {
  const path = `${COLLECTION}/${id}`
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!versions.has(path)) {
      const v = await readVersion(call, path)
      if (v !== undefined) versions.set(path, v)
    }
    const op: Record<string, unknown> = { op: 'merge', path, data }
    if (versions.has(path)) op.ifVersion = versions.get(path)
    const r: any = await call('db_write', { slug: dashSlug, ops: [op] })
    const m = text(r).match(/"results"\s*:\s*\[\s*\{\s*"version"\s*:\s*(\d+)/)
    if (!r?.isError && m) { versions.set(path, Number(m[1])); return }
    versions.delete(path)
  }
}

// Queue a change; activity lines are appended, other fields overwrite.
function stage(id: string, fields: Row) {
  if (!id || !dashSlug) return
  const cur = pending.get(id) ?? {}
  const { activity, ...rest } = fields
  const next: Row = { ...cur, ...rest }
  if (activity?.length) next.activity = [...(cur.activity ?? []), ...activity]
  pending.set(id, next)
}

function log(id: string, msg: string, now: number) {
  stage(id, { activity: [{ at: iso(now), text: clip(msg) }] })
}

function flush(): Promise<unknown> {
  const call = caller
  if (!call || !dashSlug) return chain
  chain = chain.then(async () => {
    const batch = [...pending.entries()]
    pending.clear()
    for (const [id, fields] of batch) {
      if (fields.activity) {
        const all = [...(stored.get(id) ?? []), ...fields.activity].slice(-MAX_ACTIVITY)
        stored.set(id, all)
        fields.activity = all
      }
      try { await write(call, id, fields) } catch { /* the dashboard is best effort */ }
    }
  })
  return chain
}

function beginSession(id: string, now: number) {
  sessionRowId = `session-${id}`
  sessionTokens = 0
  stored.delete(sessionRowId)
  stage(sessionRowId, {
    kind: 'session', task: `Claude Code in ${project.project}`, status: 'running', parent: '',
    ...project, model: '', tokens: null, tool_uses: 0, started: iso(now), ended: '',
  })
  log(sessionRowId, 'session started', now)
}

async function resolve(call: Call, ref: string): Promise<{ slug: string; url: string }> {
  const r: any = await call('get_artifact', { slug: ref })
  const t = text(r)
  const slug = t.match(/"slug"\s*:\s*"([0-9a-f-]{36})"/i)?.[1]
  const url = t.match(/"url"\s*:\s*"(https:\/\/claude\.ai\/artifact\/[^"]+)"/)?.[1]
  if (r?.isError || !slug) throw new Error(clip(t || 'artifact not found', 200))
  return { slug, url: url ?? `https://claude.ai/artifact/${slug}` }
}

async function createDashboard(call: Call, page: string): Promise<string> {
  const r: any = await call('create_from_type', { slug: DATA_TYPE, title: 'Claude Code agents' })
  const t = text(r)
  const s = t.match(/"slug"\s*:\s*"([0-9a-f-]{36})"/)?.[1]
  if (r?.isError || !s) throw new Error(clip(t || 'create_from_type failed', 200))
  const w: any = await call('db_write', {
    slug: s,
    ops: [
      { op: 'set', path: 'dash/meta', data: { title: 'Claude Code agents' } },
      { op: 'set', path: 'dash/params', data: { project: '' } },
      {
        op: 'set', path: 'datasets/agents', data: {
          title: 'Agent runs',
          description: 'One row per Claude Code session, subagent or fork, written by the agent-dashboard plugin.',
          source: { kind: 'store', path: COLLECTION },
        },
      },
      { op: 'set', path: 'files/index.html', data: { text: page } },
    ],
  })
  if (w?.isError) throw new Error(clip(text(w), 200))
  return s
}

function toolLine(a: any): string {
  switch (a.tool) {
    case 'Bash': return `$ ${a.description || a.command || ''}`
    case 'Edit': case 'Write': case 'NotebookEdit': return `${String(a.tool).toLowerCase()} ${a.file_path ?? a.notebook_path ?? ''}`
    case 'Agent': case 'Read': case 'Grep': case 'Glob': case 'ToolSearch': return ''
    default: return String(a.tool).startsWith('mcp__') ? `mcp ${String(a.tool).split('__').slice(1).join('/')}` : String(a.tool)
  }
}

// One timer per process: refresh git state of running rows, then flush.
function startTimer($: any, run: Run) {
  if (timerStarted) return
  timerStarted = true
  $.clock.every(FLUSH_MS, async () => {
    for (const [id, cwd] of cwds) { try { stage(id, await gitState(run, cwd)) } catch { /* best effort */ } }
    void flush()
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'agent-dashboard',
      description: 'Live dashboard of sessions and subagents: /agent-dashboard [connect <link>|off]',
    })
    const res = await next(e)
    const saved = await $.store.get('slug')
    dashSlug = typeof saved === 'string' ? saved : ''
    if (!dashSlug) return res
    caller = (tool, args) => $.mcp.call(SERVER, tool, args)
    const remote = await $.process.run(['git', 'remote', 'get-url', 'origin'], { cwd: e.cwd, timeoutMs: 5000 })
    const branch = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: e.cwd, timeoutMs: 5000 })
    project = parseProject(e.cwd, remote.exitCode === 0 ? remote.stdout.trim() : '', branch.exitCode === 0 ? branch.stdout.trim() : '')
    beginSession(await $.session.id(), await $.clock.now())
    const run: Run = (argv, cwd) => $.process.run(argv, { cwd, timeoutMs: 5000 })
    cwds.set(sessionRowId, e.cwd)
    stage(sessionRowId, await gitState(run, e.cwd))
    startTimer($, run)
    void flush()
    return res
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'agent-dashboard' }, async ($, e) => {
    const args = (e.args ?? '').trim()
    const call: Call = (tool, a) => $.mcp.call(SERVER, tool, a)
    try {
      if (args === 'off') {
        await $.store.delete('slug')
        await $.store.delete('url')
        dashSlug = ''
        return { text: 'Agent dashboard off for new sessions. The artifact and its rows are kept.' }
      }
      let got: { slug: string; url: string } | null = null
      if (args.startsWith('connect')) {
        const ref = args.slice('connect'.length).trim()
        if (!ref) return { text: 'Give the dashboard link: /agent-dashboard connect https://claude.ai/artifact/…' }
        got = await resolve(call, ref)
      } else if (!dashSlug) {
        const saved = await $.store.get('slug')
        if (typeof saved === 'string' && saved) {
          got = await resolve(call, saved)
        } else {
          const page = JSON.parse(await $.fs.read(`${$.plugin.root}/assets/page.json`)).text as string
          got = await resolve(call, await createDashboard(call, page))
        }
      }
      if (got) {
        await $.store.set('slug', got.slug)
        await $.store.set('url', got.url)
        dashSlug = got.slug
      }
      caller = call
      if (!sessionRowId) {
        const cwd = await $.session.cwd()
        const remote = await $.process.run(['git', 'remote', 'get-url', 'origin'], { cwd, timeoutMs: 5000 })
        const branch = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeoutMs: 5000 })
        project = parseProject(cwd, remote.exitCode === 0 ? remote.stdout.trim() : '', branch.exitCode === 0 ? branch.stdout.trim() : '')
        beginSession(await $.session.id(), await $.clock.now())
        cwds.set(sessionRowId, cwd)
      }
      const run: Run = (argv, c) => $.process.run(argv, { cwd: c, timeoutMs: 5000 })
      const sc = cwds.get(sessionRowId)
      if (sc) stage(sessionRowId, await gitState(run, sc))
      startTimer($, run)
      await flush()
      const url = await $.store.get('url')
      const where = project.branch ? `${project.project} @ ${project.branch}` : project.project
      return { text: `Agent dashboard: ${String(url)}\nThis session is recorded as ${where}. Subagents, tokens and activity are recorded automatically.` }
    } catch (err) {
      return { text: `Agent dashboard: could not reach the ${SERVER} MCP server (${clip(String(err), 160)}). Check the link, and that Claude Artifacts is connected in /mcp.` }
    }
  })

  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    if (!dashSlug || r.deny !== undefined || !r.agentId) return r
    const agents = await $.agent.list()
    const now = await $.clock.now()
    const info = agents.find(a => a.id === r.agentId)
    const id = rowId(r.agentId)
    stage(id, {
      kind: e.subagentType === 'fork' ? 'fork' : 'subagent', task: clip(e.description, 120),
      status: 'running', parent: rowId(info?.parentId), ...project, model: r.model ?? '',
      tokens: null, tool_uses: 0, started: iso(now), ended: '',
    })
    if (info?.cwd) {
      cwds.set(id, info.cwd)
      stage(id, await gitState((argv, cwd) => $.process.run(argv, { cwd, timeoutMs: 5000 }), info.cwd))
    }
    log(id, `spawned as ${e.subagentType}`, now)
    log(rowId(info?.parentId), `started ${e.subagentType}: ${e.description}`, now)
    void flush()
    return r
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    const r = await next(e)
    if (!dashSlug) return r
    const agents = await $.agent.list()
    const now = await $.clock.now()
    const info = agents.find(a => a.id === e.agentId)
    const tokens = (info?.usage ?? []).reduce((n, u) => n + tokensOf(u), 0)
    const id = rowId(e.agentId)
    const status = e.status === 'completed' ? 'done' : e.status
    const cwd = cwds.get(id)
    cwds.delete(id)
    if (cwd) { try { stage(id, await gitState((argv, c) => $.process.run(argv, { cwd: c, timeoutMs: 5000 }), cwd)) } catch { /* best effort */ } }
    stage(id, { status, ended: iso(now), tokens: tokens || null, tool_uses: toolUses.get(id) ?? 0, cost_usd: info?.cost?.usd ?? null })
    log(id, `${status}: ${e.text.split('\n').find(l => l.trim()) ?? ''}`, now)
    void flush()
    return r
  }).catch(($, e, next) => next(e))

  on('turn.step', async function* ($, e, next) {
    const r = yield* next(e)
    const u: any = (r as any)?.usage
    if (dashSlug && sessionRowId && !(e as any).agentId && u) {
      sessionTokens += tokensOf(u)
      stage(sessionRowId, { tokens: sessionTokens, model: u.model ?? '' })
    }
    return r
  })

  on('prompt.submit', async ($, e, next) => {
    const r = await next(e)
    if (dashSlug && sessionRowId) log(sessionRowId, `prompt: ${String((e as any).text ?? '')}`, await $.clock.now())
    return r
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const ran: any = await next(e)
    if (!dashSlug || !sessionRowId) return ran
    const a: any = e
    const id = rowId(a.agentId)
    toolUses.set(id, (toolUses.get(id) ?? 0) + 1)
    const line = toolLine(a)
    const failed = ran?.deny !== undefined || ran?.isError === true
    if (line) log(id, failed ? `✗ ${line}` : line, await $.clock.now())
    stage(id, { tool_uses: toolUses.get(id) })
    return ran
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    if (dashSlug && sessionRowId) {
      const now = await $.clock.now()
      const usage = await $.session.usage()
      stage(sessionRowId, { status: 'done', ended: iso(now), tokens: sessionTokens || null, cost_usd: usage.cost?.usd ?? null })
      cwds.delete(sessionRowId)
      log(sessionRowId, 'session ended', now)
      await flush()
    }
    return next(e)
  }).catch(($, e, next) => next(e))
}
