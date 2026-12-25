---
description: Create or connect your agents dashboard (Claude artifact) and start logging this session
argument-hint: "connect, then a dashboard link; or off"
---

Set up the agents dashboard, following the `agent-dashboard-lite` skill.

Read what the user typed after the command:

- No arguments: find the user's `Claude Code agents` artifact with `list_artifacts`. If there is one, show its URL
  and turn logging on for this session. If there is none, ask the user before creating one as the skill's
  "Create the dashboard" section says.
- connect, followed by a dashboard link: check the link with the Claude Artifacts `get_artifact` tool and turn logging on for this session with it.
- off: stop logging in this session. Keep the artifact and its rows.

Before the first write, tell the user in one sentence what a row holds and that it goes only to their own artifact.
Write nothing to the user's computer.

Finish with one line: the dashboard URL, and the project and branch this session is recorded as.
