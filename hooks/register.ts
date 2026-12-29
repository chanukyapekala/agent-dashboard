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
const FLUSH_MS = 5_000
const MAX_FILES = 40
const MAX_COMMITS = 8
const MAX_TIMELINE = 40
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

// Git state of one working directory: branch, worktree, ahead/behind, the
// changed files with line counts, and the commits not yet on its upstream.
// Read-only git calls; any failure leaves the fields blank.
const STATUS: Record<string, string> = { A: 'A', M: 'M', D: 'D', R: 'R', C: 'A', T: 'M', U: 'M' }
async function gitState(run: Run, cwd: string): Promise<Row> {
  const st = await run(['git', 'status', '--porcelain=v2', '--branch', '--untracked-files=all'], cwd)
  if (st.exitCode !== 0) return {}
  let branch = '', upstream = '', ahead: number | null = null, behind: number | null = null
  const files: { p: string; s: string; a: number | null; d: number | null }[] = []
  for (const l of st.stdout.split('\n')) {
    if (l.startsWith('# branch.head ')) branch = l.slice(14).trim()
    else if (l.startsWith('# branch.upstream ')) upstream = l.slice(18).trim()
    else if (l.startsWith('# branch.ab ')) {
      const m = l.match(/\+(\d+) -(\d+)/)
      if (m) { ahead = Number(m[1]); behind = Number(m[2]) }
    } else if (l.startsWith('1 ') || l.startsWith('2 ')) {
      const parts = l.split(' ')
      const xy = parts[1] ?? '..'
      const code = (xy[1] !== '.' ? xy[1] : xy[0]) ?? 'M'
      const path = l.startsWith('2 ') ? (parts.slice(9).join(' ').split('\t')[0] ?? '') : parts.slice(8).join(' ')
      files.push({ p: path, s: STATUS[code] ?? 'M', a: null, d: null })
    } else if (l.startsWith('u ')) files.push({ p: l.split(' ').slice(10).join(' '), s: 'M', a: null, d: null })
    else if (l.startsWith('? ')) files.push({ p: l.slice(2), s: '?', a: null, d: null })
  }
  const dirty = files.length
  if (files.length) {
    const ns = await run(['git', 'diff', '--numstat', 'HEAD'], cwd)
    if (ns.exitCode === 0) {
      const counts = new Map<string, [number, number]>()
      for (const l of ns.stdout.split('\n')) {
        const [a, d, ...p] = l.split('\t')
        if (p.length) counts.set(p.join('\t').replace(/^.*=> /, '').replace(/[{}]/g, ''), [Number(a) || 0, Number(d) || 0])
      }
      for (const f of files) { const c = counts.get(f.p); if (c) { f.a = c[0]; f.d = c[1] } }
    }
  }
  const range = upstream ? '@{upstream}..HEAD' : 'origin/HEAD..HEAD'
  const lg = await run(['git', 'log', '--format=%h%x09%s', `-${MAX_COMMITS}`, range], cwd)
  const commits = lg.exitCode === 0
    ? lg.stdout.split('\n').filter(Boolean).map(l => { const [h = '', ...m] = l.split('\t'); return { h, m: clip(m.join('\t'), 80) } })
    : []
  const rp = await run(['git', 'rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'], cwd)
  const [top = '', gitDir = '', common = ''] = rp.exitCode === 0 ? rp.stdout.trim().split('\n') : []
  const worktree = gitDir && common && gitDir !== common ? top : ''
  return {
    branch: branch === '(detached)' ? 'detached' : branch, worktree, base: upstream || (lg.exitCode === 0 ? 'origin/HEAD' : ''),
    ahead, behind, dirty, files: files.slice(0, MAX_FILES), commits,
  }
}

// Stage git state only when it changed, and log files that newly changed.
const lastGit = new Map<string, string>()
const lastFiles = new Map<string, Set<string>>()
// Recent snapshots of each row's changed files, for the page's replay slider.
// Each file is packed as "status|added|deleted|path" to keep rows small.
const timelines = new Map<string, { at: string; f: string[]; c: number }[]>()
function stageGit(id: string, g: Row, now: number) {
  const key = JSON.stringify(g)
  if (lastGit.get(id) === key) return
  lastGit.set(id, key)
  const files = (g.files as { p: string; s: string }[] | undefined) ?? []
  const before = lastFiles.get(id)
  const seen = new Set(files.map(f => `${f.s} ${f.p}`))
  if (before) for (const f of seen) if (!before.has(f)) log(id, `${({ A: 'added', D: 'deleted', R: 'renamed', '?': 'new' } as Record<string, string>)[f.charAt(0)] ?? 'changed'} ${f.slice(2)}`, now)
  lastFiles.set(id, seen)
  const fs = (g.files as { p: string; s: string; a: number | null; d: number | null }[] | undefined) ?? []
  const snap = { at: iso(now), f: fs.map(f => `${f.s}|${f.a ?? ''}|${f.d ?? ''}|${f.p}`), c: ((g.commits as unknown[] | undefined) ?? []).length }
  const timeline = [...(timelines.get(id) ?? []), snap].slice(-MAX_TIMELINE)
  timelines.set(id, timeline)
  stage(id, { ...g, git_at: snap.at, timeline })
}

async function readVersion(call: Call, path: string): Promise<number | undefined> {
  const t = text(await call('db_get', { slug: dashSlug, path }))
  if (/"exists"\s*:\s*false/.test(t)) return undefined
  const m = t.match(/"version"\s*:\s*(\d+)/)
  return m ? Number(m[1]) : undefined
}

// One merge write, retried once after re-reading the version on a conflict.
async function write(call: Call, id: string, data: Row): Promise<boolean> {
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
    if (!r?.isError && m) { versions.set(path, Number(m[1])); return true }
    versions.delete(path)
  }
  return false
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
      let ok = false
      try { ok = await write(call, id, fields) } catch { /* retried on the next flush */ }
      // A failed write (often the connector still starting) is queued again, so a
      // row never loses its first fields. Newer staged values win; an empty
      // activity list makes the next flush resend the stored lines.
      if (!ok) {
        const { activity, ...rest } = fields
        const cur = pending.get(id) ?? {}
        pending.set(id, { ...rest, ...cur, activity: activity ? [...(cur.activity ?? [])] : cur.activity })
      }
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
    for (const [id, cwd] of cwds) { try { stageGit(id, await gitState(run, cwd), await $.clock.now()) } catch { /* best effort */ } }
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
    stageGit(sessionRowId, await gitState(run, e.cwd), await $.clock.now())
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
      if (sc) stageGit(sessionRowId, await gitState(run, sc), await $.clock.now())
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
      stageGit(id, await gitState((argv, cwd) => $.process.run(argv, { cwd, timeoutMs: 5000 }), info.cwd), now)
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
    if (cwd) { try { stageGit(id, await gitState((argv, c) => $.process.run(argv, { cwd: c, timeoutMs: 5000 }), cwd), now) } catch { /* best effort */ } }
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
