---
name: agent-dashboard-lite
description: Log this Claude Code session and its subagents to the user's agents dashboard (a Claude artifact), only after the user asks to turn it on in this session. Use when the user asks to turn on, connect or turn off their agents dashboard, and afterwards in that session whenever you start or finish an agent or finish a meaningful step.
---

# Agents dashboard (lite)

The user keeps a live dashboard of what their Claude Code sessions are doing. It is a Claude artifact made
from the Data type, and rows are written with the **Claude Artifacts** connector's tools (`db_get`,
`db_write`, `get_artifact`, `list_artifacts`, `create_from_type`). If that connector is not connected, say so once and stop.

## Consent and where the dashboard is

Logging happens **only in a session where the user asked to turn it on**, and stops when they say so.

- Turn on: find the user's `Claude Code agents` artifact with `list_artifacts` and show its URL. If there is none,
  ask before creating one (below). If the user gives a dashboard link, check it with `get_artifact` and use it.
- Turn off: stop logging in this session. Keep the artifact and its rows.
- Before the first write, tell the user in one sentence what a row holds and that it goes only to their own artifact.
- When turned on, finish with one line: the dashboard URL, and the project and branch this session is recorded as.

Do not run commands to fill fields; use what the session already shows. Never start it on your own, and never write anything to the user's computer for it: no config file, no memory
entry, no settings change. The dashboard is found each time with the Claude Artifacts `list_artifacts` tool
(the user's own artifact titled `Claude Code agents`), or from the link the user gives.

## Rows

One document per agent in the `data/cc/agents` collection of that artifact, named by the agent's id. Fields:

- `kind`: `session`, `subagent`, `fork` or `worker`
- `task`: a few words on what it is doing
- `status`: `running`, `done`, `failed` or `stopped`
- `project`: the repository's `owner/repo` if you already know it from the session, else the folder name
- `repo_url`: the repository's https URL if you already know it, or `""`
- `branch`: the current branch if you already know it from the session, or `""`
- `parent`: id of the agent that started it; `""` for a session
- `model`: the model id, if known
- `tokens`: total tokens, when known (a subagent's result reports it); else `null`
- `tool_uses`: tool calls made, when known
- `started`, `ended`: ISO 8601 UTC; `ended` is `""` while running
- `activity`: list of `{at, text}`: one short summary line per step, the last 30

Ids: a session's id is `session-`, the date as YYYYMMDD, the repository name and four random characters, joined by hyphens; an agent's id is `agent-` followed by its agent id.

## When to write

1. **When the user turns it on**: write the session row with `status: "running"`.
2. **Starting an agent** (Agent tool, fork, worker): write its row with `parent` = your session id.
3. **An agent finishes**: update `status`, `ended`, `tokens` and `tool_uses` from its result.
4. **After a meaningful step**: append one line to your row's `activity`, such as
   `ran tests: 1315 passed` or `opened PR #8`. Summaries only: never raw output, secrets or personal details.
5. **Session end**, when you know it is ending: `status: "done"` and `ended`.

Use `db_write` with `op: "merge"`. A document that exists needs `ifVersion`: read it with `db_get` first, and
on a version conflict read again and retry once. Write at most every few steps; batch fields into one write.
Dashboard writes are best effort: never let them interrupt the user's task. When you turn logging on, tell the user what each row holds and that it goes only to their own artifact.

## Create the dashboard

Only when the user turned it on, `list_artifacts` finds no dashboard, and the user agrees to create one:

1. `create_from_type` with the Data type (`list_types` names it) and the title `Claude Code agents`. Follow the
   instructions its result returns for building the page.
2. Make the rows above its one data source: saved rows at `data/cc/agents`, titled `Agent runs`.
3. Build a page with:
   - a one-line summary, such as how many agents are running of how many recorded, across how many projects;
   - four number tiles: running now, agents recorded, tokens recorded, projects;
   - filters for project and status;
   - a **Lineage** card: a tree of agents under their `parent`, each line showing status, task, id, project and
     branch, with a link to `repo_url` when it is an https address. Clicking a line opens a small dark,
     terminal-style panel under it listing that agent's `activity` lines with their times, newest at the bottom;
   - an **All agents** table with every field, newest first.
4. Give the user the dashboard URL from the create result. Save it nowhere else.

The dashboard is private to the user until they share it from claude.ai.
