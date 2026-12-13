# skill-evolver

**Claude skills that improve themselves every month, from your own feedback, with every change versioned and undoable.**

Once a month, Claude reviews what you liked and didn't like in your sessions. It then improves the skills
you choose: it adds what it learned, rewrites rules that kept being misunderstood, and archives ones you
stopped using. Each month's changes arrive as a pull request in **your own private GitHub repo**. You
accept them, reject them, or undo them later. Security policies and anything else you lock are never
changed.

## Install

```powershell
git clone https://github.com/RazmikAnakhasyan/skill-evolver
```

Open the `skill-evolver` folder in Claude Code and say:

> **install this**

Claude explains what will happen, asks you a few questions (which skills may evolve, which files are off
limits, the name of your private repo), and sets everything up. It takes a few minutes. You'll need
Node 18+, git and, for GitHub, the [GitHub CLI](https://cli.github.com) (`gh auth login`).

## What you can say to Claude

| You say | What happens |
|---|---|
| "run the analyzer now" | Runs the analysis right away, without waiting for the monthly date |
| "dry run the analyzer" | Shows what it would change, and saves nothing |
| "analyzer status" | Last run, next run, anything waiting for your review |
| "undo last month's skill changes" | Reverts a whole run |
| "revert designer to 1.2.0" | Restores one skill's earlier version |
| "what versions of my skills exist?" | History of every skill and run |
| "merge / discard the skill updates" | Accept or reject a run (when you don't use GitHub PRs) |
| "update skill-evolver" / "uninstall skill-evolver" | Exactly that |

## What runs every month, and what it can touch

1. **During normal work:** after each Claude Code session, a hook saves *your own messages* (secrets
   scrubbed), rejected actions and which skills were used, to `~/.skill-evolver` on your computer.
   Claude also writes short notes when it notices a preference (the `journal` skill). **None of this is
   uploaded anywhere.**
2. **Monthly:** the analyzer (the `evolver` skill) reads that evidence and edits the skills you set to
   **evolve**. A change needs at least 3 separate signals, or one explicit "always/never…" from you.
   Weaker hints go on a watchlist for next month.
3. **Review:** the changes come as a pull request with the evidence for each one. Merge it to accept.
   Close it to reject, and the next run learns from the rejection.

Every skill has a mode, which you choose at install:

| Mode | Analyzer can change it? | Versioned in your repo? |
|---|---|---|
| **evolve** | yes | yes |
| **lock** (e.g. security policies) | **never** | yes |
| **ignore** (default, e.g. third-party skills) | **never** | no |

**Locked means locked, by code and not by prompt.** Before each run a script hashes every locked file
(including files outside the repo, such as `~/.claude/CLAUDE.md`). Afterwards it rejects the *entire*
run, and restores the files, if even one byte of a locked file changed, or if anything outside the evolve
skills was touched. A git hook blocks any commit during a run except the script's own. You can add
GitHub branch protection too.

## Versions and undo

- Every run is one commit, tagged `v2026.12`, `v2027.01` and so on. Your install starts at `v0`.
- Every changed skill gets a version bump in its frontmatter (`metadata.version`).
- `CHANGELOG.md` in your repo explains every change and the evidence behind it.
- Pruned rules are moved to `archive/`, never deleted. Skills are never deleted by the analyzer.
- An undo is a new commit, so it can be undone too.

## Where things live

| Path | What | Shared? |
|---|---|---|
| `~/.claude/skills/` | Your skills: a git repo pushed to your **private** GitHub repo | Only with you |
| `~/.claude/skills/evolver.json` | Modes, locked files, settings | Only with you |
| `~/.skill-evolver/` | Journal, signals, run reports, logs, installed engine | Never leaves your computer |

## How it works

```
session ends ──► journal-hook.js ──► ~/.skill-evolver/signals.jsonl
Claude notices a preference ──► note.js ──► ~/.skill-evolver/journal/YYYY-MM.md

monthly (or "run the analyzer now"):
  run.js prepare   pull, branch evolve/<id>, hash locked files, build signals digest
  Claude (evolver) read evidence + skills, edit evolve skills, write report
  run.js finish    guard check ─fail─► discard everything, restore locked files
                   bump versions, CHANGELOG, commit, push, open PR
```

The scheduler (Windows Task Scheduler or cron) checks daily and starts Claude only when a run is due,
and catches up if your computer was off. If you only use the Claude desktop app, the run is a scheduled
task in the app instead.

## Uninstall

Say "uninstall skill-evolver". This removes the hook, the schedule and the three core skills. Your skills,
their history and your GitHub repo stay.

## Contributing

`npm test` runs the full end-to-end test in a throwaway sandbox. It never touches your real `~/.claude`.
Scripts are plain Node with no dependencies.
