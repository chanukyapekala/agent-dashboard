# agent-dashboard-lite

An instructions-only version of [agent-dashboard](https://github.com/chanukyapekala/agent-dashboard): a skill and a command tell Claude to log each
Claude Code session, and every subagent it starts, to a live dashboard in your own Claude account (a Claude artifact).
Each row has the agent's id, task, status, project with a git link, branch, parent (drawn as a lineage tree),
model, tokens when known, start and end times, and a click-to-open activity log of short summary lines.

## Install

```
/plugin install agent-dashboard-lite --marketplace chanukyapekala/agent-dashboard
```

Connect the **Claude Artifacts** connector in `/mcp`, then run `/agent-dashboard-lite` to create your dashboard,
or `/agent-dashboard-lite connect <link>` to use one you have.

## Lite or full

This version contains no code: Claude writes the rows itself by following the skill, so a row appears only when
Claude follows it, and a main session's own token count is not recorded. The full
[agent-dashboard](https://github.com/chanukyapekala/agent-dashboard) plugin records everything automatically,
tokens included, but runs code inside Claude Code and is installed from GitHub.

## What it does

Claude calls only the Claude Artifacts connector, with your own sign-in: `create_from_type` and `db_write` once to
make the dashboard, `get_artifact` or `list_artifacts` to find it, and `db_get` and `db_write` to write rows. It may run
`git remote get-url origin` and `git rev-parse --abbrev-ref HEAD` to name the project and branch. It writes nothing to your
computer. Logging runs only in a session where you run `/agent-dashboard-lite`, and stops with `/agent-dashboard-lite off`.

## Privacy

See the [Privacy policy](https://github.com/chanukyapekala/agent-dashboard/blob/main/PRIVACY.md). The author receives no data; rows go only to your own Claude artifact.
