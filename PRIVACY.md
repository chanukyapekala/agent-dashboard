# Privacy: Agent Dashboard Lite

**The author runs no service and receives no data.** Nothing is sent to the author or to any third party.

**What is recorded, and where.** Only in a session where you run `/agent-dashboard-lite`, Claude writes rows to a
Claude artifact in **your own** Claude account, through the Claude Artifacts connector, with your own sign-in. A
row holds: session or agent id, kind, task description, status, project name (which can include a GitHub
username), branch, parent id, model, token and tool-use counts when known, start and end times, and up to 30
short activity summary lines. Claude is told not to include tool output or personal details.

**On your computer.** Nothing is written or installed.

**Who can see it.** The artifact is private to you until you share it from claude.ai; anyone you share it with
can read its rows. Anthropic stores the artifact under its own terms and privacy policy.

**Retention and deletion.** Rows stay until you delete them or the artifact. Running the command with `off` stops
logging; delete the artifact from claude.ai to remove everything.

Questions: open an issue at https://github.com/chanukyapekala/agent-dashboard/issues.
