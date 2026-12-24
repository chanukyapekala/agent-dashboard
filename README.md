# agent-dashboard

A live Claude artifact dashboard of everything your Claude Code sessions are running.

Each session and each subagent or fork it starts becomes a row with its id, kind, task, status, project
(git `owner/repo` with a link), branch, parent (so the page draws the lineage tree), model, tokens, tool
uses, start and end times, and a short summarized activity log you can open per agent like a tiny shell.

## Install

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
