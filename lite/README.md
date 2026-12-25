# Agent Dashboard Lite

Keep a live dashboard, in your own Claude account, of what your Claude Code session and its subagents are doing.
A skill and the `/agent-dashboard-lite` command tell Claude to write one row per session or subagent to a Claude
artifact: its id, task, status, project, branch, parent (drawn as a lineage tree), model, tokens when a subagent
reports them, start and end times, and a click-to-open activity log of short summary lines.

## Use

1. Connect the **Claude Artifacts** connector in `/mcp`.
2. Run `/agent-dashboard-lite` in a session. Claude finds your `Claude Code agents` dashboard, or asks before
   creating one, tells you what each row holds, and logs that session.
- `/agent-dashboard-lite connect <claude.ai artifact link>`: use a dashboard you already have.
- `/agent-dashboard-lite off`: stop logging in this session.

## What it does

The plugin contains instructions only: no code, no scripts, nothing installed. Claude acts only in a session
where you run `/agent-dashboard-lite`, and calls only the Claude Artifacts connector, with your own sign-in:
`list_artifacts` or `get_artifact` to find the dashboard, `create_from_type` and `db_write` once to create it if
you agree, and `db_get` and `db_write` to write rows. It writes nothing to your computer and sends nothing
anywhere else. Rows record summaries only, never tool output; Claude may leave a main session's own token count
blank, because it cannot read it.

## Privacy

See [PRIVACY.md](PRIVACY.md). The author receives no data; rows go only to your own Claude artifact.
