---
description: Create or connect your agents dashboard (Claude artifact) and start logging this session
argument-hint: "[connect <claude.ai artifact link> | off]"
---

Set up the agents dashboard, following the `agent-dashboard-lite` skill.

Arguments: $ARGUMENTS

- No arguments: if `~/.claude/agent-dashboard.json` names a dashboard, show its URL and log this session.
  Otherwise create a new dashboard as the skill's "Create the dashboard" section says, save it, and log this session.
- `connect <link>`: check the link with the Claude Artifacts `get_artifact` tool, save its slug and URL, and log this session.
- `off`: delete `~/.claude/agent-dashboard.json`. Keep the artifact and its rows.

Finish with one line: the dashboard URL, and the project and branch this session is recorded as.
