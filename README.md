# agent-dashboard

A live Claude artifact dashboard of everything your Claude Code sessions are running.

Each session and each subagent or fork it starts becomes a row with its id, kind, task, status, project
(git `owner/repo` with a link), branch, worktree, git state (commits ahead/behind, uncommitted files), parent (so the page draws the lineage tree and a
git-style worktree graph), model, tokens, tool
uses, start and end times, and a short summarized activity log you can open per agent like a tiny shell.

## Install

Two versions are in this repository:
- **agent-dashboard** (this folder): records everything automatically, tokens included. Runs code inside Claude Code.
- **[agent-dashboard-lite](lite/README.md)**: instructions only, no code. Claude logs rows itself.


```
/plugin install agent-dashboard --marketplace chanukyapekala/agent-dashboard
```

Answer `y` to add the marketplace, then pick a scope (user scope records every session).
From a shell: `claude plugin install agent-dashboard --marketplace chanukyapekala/agent-dashboard`.
In the desktop app: + next to the prompt box, Plugins, Add marketplace `chanukyapekala/agent-dashboard`, then Add plugin.

## Use

1. Connect the **Claude Artifacts** MCP server (`/mcp`).
2. Run `/agent-dashboard`. The first run creates a private dashboard artifact and prints its URL; the URL
   never changes. Every later session records itself automatically.

- `/agent-dashboard connect <link>`: use an existing dashboard (for example one shared by your other machine).
- `/agent-dashboard off`: stop recording in new sessions; the artifact is kept.

Tokens for the main session are summed from each API response; a subagent's come from the engine's per-agent
usage when it reports back. Activity lines are summaries (commands' descriptions, files edited, prompt
openings), never raw output. Rows are visible to anyone you share the artifact with.

## What it runs, sends and hooks

This plugin is a Claude Code mod (`hooks/register.ts`). It changes and blocks nothing: every hook passes its
event on unchanged with `next(e)`, and each is wrapped in `.catch` so a failure of the plugin never stops Claude Code.

**Programs it runs** (fixed commands, in the session's folder, at session start and on `/agent-dashboard`):
- `git remote get-url origin`: to name the project (`owner/repo`) and build its https link.
- `git rev-parse --abbrev-ref HEAD`: to show the branch.
- `git status --porcelain=v2 --branch --untracked-files=all`, `git diff --numstat HEAD`, `git log --format=%h%x09%s -8
  @{upstream}..HEAD` and `git rev-parse --show-toplevel --git-dir --git-common-dir`, in the session's and each
  subagent's own directory, every 5 seconds while it runs: branch, worktree, ahead/behind, the changed files with
  lines added and removed, and commits not yet pushed. All read-only; a row is written only when they change.

**What it sends, and where:** only to the user's own **Claude Artifacts** MCP server (the `claude-artifacts`
connector, with the user's own sign-in), never anywhere else. MCP tools it calls:
- `create_from_type`: once, on the first `/agent-dashboard`, to create the private dashboard artifact from the
  Data type; then `db_write` to store its page (`assets/page.json`) and dataset definition.
- `get_artifact`: to check a link given to `/agent-dashboard connect` and get its short URL.
- `db_get` and `db_write`: to read a row's version and write rows under `data/cc/agents/` in that artifact,
  batched every 15 seconds.

A row holds: session or agent id, kind, task description, status, project, repo link, branch, worktree path (only for a linked git worktree), ahead/behind counts, changed file paths with status and line counts (up to 40), unpushed commit hashes and subjects
(up to 8), up to 40 timestamped snapshots of the changed-file list (for replay), parent id,
model, token totals, tool-use count, cost estimate, start and end times, and up to 30 activity lines. Activity
lines are summaries: the first 90 characters of each prompt, a Bash call's description (or its command),
paths of files edited or written, and names of MCP tools called. No tool output is sent.

**Hooks and what each does with what it sees:**
- `session.start`: registers `/agent-dashboard`; if a dashboard is set, runs the two git commands and writes the session row.
- `command.run` (`/agent-dashboard` only): answers its own command: creates or connects the dashboard, or turns it off.
- `agent.spawn`: after the spawn, writes a row for the new subagent with its parent's id. The spawn is not changed.
- `agent.report`: after the report, records the status, token totals and cost from `$.agent.list()`. The report is not changed.
- `turn.step`: after each main-session response, adds its token usage to the session row.
- `prompt.submit`: after the prompt is submitted, logs its first 90 characters as an activity line.
- `tool.call`: after each tool call, counts it and logs the one-line summary described above.
- `session.end`: marks the session done with its totals.

It also uses `$.store` (dashboard slug and URL), `$.clock` (timestamps, the 15 s flush), `$.session`
(id, folder, usage) and `$.fs` (reads its own `assets/page.json`). It adds no tools or agents.

## Privacy

See the [Privacy policy](https://github.com/chanukyapekala/agent-dashboard/blob/main/PRIVACY.md). The author receives no data; rows go only to your own Claude artifact.
