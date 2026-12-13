# Project Updates

## 2026-12-13

### First real install: fixes found with real data
- **Monthly cadence:** a 30-day minimum skipped February with a "1st of the month" schedule. A run is now
  due once a new calendar month has started (at least 20 days since the last run) or after 30 days (`L.isDue`).
- **Journal hook, against real transcripts:**
  - Captures messages sent mid-task (`queued_command` attachments).
  - Captures answers to Claude's multiple-choice questions (`answer` kind).
  - `invokedSkill` is an object (fixed the `[object Object]` usage).
  - A skill call is no longer counted twice.
  - Rejection and answer detection is anchored to the start of the tool result, so tool output that only
    mentions those words no longer matches.
- Scheduler: when the `claude` CLI is not on PATH, install uses a Claude app scheduled task (`--mode app`).

### Initial build of skill-evolver (engine v0.1.0)
- **What:** Self-improving, versioned skill system for Claude Code. Install = clone + "install this"
  (INSTALL.md is a checklist Claude follows; `scripts/install.js` does the exact work).
- **Pieces:** core skills `evolver` (analyzer, also on demand via "run the analyzer now"), `journal`
  (in-session notes), `rollback`; scripts `run.js` (prepare/finish/merge/discard/rollback/list/status),
  `guard.js` (locked-file enforcement), `journal-hook.js` (SessionEnd hook), `collect.js` (digest),
  `note.js`, `scheduled.js` (daily check, monthly run), `install.js`.
- **Decisions:**
  - Two repos: public engine, private per-user skills repo (`~/.claude/skills` becomes it, with an
    allowlist `.gitignore` so only evolve/lock/core skills are tracked).
  - Locks are enforced by code (hash snapshot before, diff/hash check after, whole run discarded on any
    violation, pre-commit hook during runs), not by prompt.
  - The journal hook copies scrubbed user messages to `~/.skill-evolver`, so analysis doesn't depend on
    Claude Code's transcript retention.
  - `run.js` owns versions and commits. Claude only edits files and writes the report.
  - Restored or rolled-back content gets a new version number so versions never repeat.
  - Scheduler: OS task/cron checking daily (catches up after downtime). Falls back to a Claude app
    scheduled task when the `claude` CLI isn't on PATH.
- **Tests:** `npm test`, 20 end-to-end tests in a temp sandbox, all passing.
- **Not yet verified for real:** `gh pr create` path, Windows Task Scheduler registration, a real
  headless `claude -p` analyzer run, cron on macOS/Linux.
