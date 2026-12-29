# Privacy

This applies to both **agent-dashboard** and **agent-dashboard-lite**.

**The author runs no service and receives no data.** Nothing is sent to the author or to any third party.

**What is recorded, and where.** Rows describing your Claude Code sessions and subagents are written to a Claude
artifact in **your own** Claude account, through the Claude Artifacts connector, with your own sign-in. A row
holds: session or agent id, kind, task description, status, project (`owner/repo`, which can include a GitHub
username), repository link, branch, worktree path (only when the agent runs in a linked git worktree), commits ahead/behind
upstream, the paths of up to 40 uncommitted files with their status and lines added/removed (not their contents), the
short hash and subject of up to 8 commits not yet on the upstream, up to 40 earlier snapshots of that same file list
(for replay), parent id, model, token and tool-use counts, a cost estimate (full version
only), start and end times, and up to 30 short activity summary lines (the full version includes the first 90
characters of each prompt). No tool output is recorded. The lite skill tells Claude not to include personal details.

**What stays on your computer.** The two `git` commands run locally. The dashboard's slug and URL are kept in
Claude Code's plugin store (full version only). The lite version writes nothing to your computer and logs only in a session where you run `/agent-dashboard-lite`.

**Who can see it.** The artifact is private to you until you share it from claude.ai; anyone you share it with can
read its rows. Anthropic stores the artifact under its own terms and privacy policy.

**Retention and deletion.** Rows stay until you delete them or the artifact. `/agent-dashboard off` (or
`/agent-dashboard-lite off`) stops recording; delete the artifact from claude.ai to remove everything.

Questions: open an issue at https://github.com/chanukyapekala/agent-dashboard/issues.
