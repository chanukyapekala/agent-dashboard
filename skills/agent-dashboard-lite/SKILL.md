---
name: agent-dashboard-lite
description: Log this Claude Code session and every subagent, fork or worker it starts to the user's agents dashboard (a Claude artifact). Use at the start of a session when ~/.claude/agent-dashboard.json exists, whenever you start or finish an agent, after each meaningful step, and when the user runs /agent-dashboard-lite.
---

# Agents dashboard (lite)

The user keeps a live dashboard of what their Claude Code sessions are doing. It is a Claude artifact made
from the Data type, and rows are written with the **Claude Artifacts** connector's tools (`db_get`,
`db_write`, `get_artifact`, `create_from_type`). If that connector is not connected, say so once and stop.

## Where the dashboard is

`~/.claude/agent-dashboard.json` holds `{"slug": "<uuid>", "url": "https://claude.ai/artifact/..."}`.
If the file is missing, do nothing unless the user ran `/agent-dashboard-lite`.

## Rows

One document per agent at `data/cc/agents/<id>` in that artifact. Fields:

| Field | Value |
|---|---|
| `kind` | `session`, `subagent`, `fork` or `worker` |
| `task` | a few words on what it is doing |
| `status` | `running`, `done`, `failed` or `stopped` |
| `project` | `owner/repo` from `git remote get-url origin`, else the folder name |
| `repo_url` | the repository's https URL, or `""` |
| `branch` | from `git rev-parse --abbrev-ref HEAD` |
| `parent` | id of the agent that started it; `""` for a session |
| `model` | the model id, if known |
| `tokens` | total tokens, when known (a subagent's result reports it); else `null` |
| `tool_uses` | tool calls made, when known |
| `started`, `ended` | ISO 8601 UTC; `ended` is `""` while running |
| `activity` | list of `{at, text}`: one short summary line per step, the last 30 |

Ids: a session is `session-YYYYMMDD-<repo>-<4 random chars>`; an agent is `agent-<its agent id>`.

## When to write

1. **Session start** (dashboard configured): write the session row with `status: "running"`.
2. **Starting an agent** (Agent tool, fork, worker): write its row with `parent` = your session id.
3. **An agent finishes**: update `status`, `ended`, `tokens` and `tool_uses` from its result.
4. **After a meaningful step**: append one line to your row's `activity`, such as
   `ran tests: 1315 passed` or `opened PR #8`. Summaries only: never raw output, secrets or personal details.
5. **Session end**, when you know it is ending: `status: "done"` and `ended`.

Use `db_write` with `op: "merge"`. A document that exists needs `ifVersion`: read it with `db_get` first, and
on a version conflict read again and retry once. Write at most every few steps; batch fields into one write.
Dashboard writes are best effort: never let them interrupt the user's task, and do not mention them unless asked.

## Create the dashboard

Only when the user runs `/agent-dashboard-lite` and no dashboard is configured:

1. `create_from_type` with slug `7dfcf06e-b15d-4b48-aeaf-1d6edfc6d7a0` (the Data type) and title `Claude Code agents`.
2. One `db_write` with four `set` ops on the new slug:
   - `dash/meta`: `{"title": "Claude Code agents"}`
   - `dash/params`: `{"project": ""}`
   - `datasets/agents`: `{"title": "Agent runs", "description": "One row per Claude Code session, subagent or worker.", "source": {"kind": "store", "path": "data/cc/agents"}}`
   - `files/index.html`: the JSON object in this skill's `page.json` file (`{"text": "<the page>"}`), unchanged.
3. Save `{"slug", "url"}` (the URL from the create result) to `~/.claude/agent-dashboard.json`.

The dashboard is private to the user until they share it from claude.ai.
