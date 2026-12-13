# Install guide (for Claude)

The user cloned this repo and asked you to install it. Follow these steps in order. Every script prints
JSON. Read it and act on `status` and `message`. Talk to the user in plain, short sentences, and never
paste raw JSON at them. In the commands, `<repo>` is the absolute path of this cloned repo.

## 0. Explain first, then get a yes
Tell the user, in about six lines:
- **What it does:** once a month, Claude reviews what they liked and disliked in their sessions and
  improves the skills they choose. Every change is a versioned commit in **their own private** GitHub
  repo, sent as a pull request for them to approve. Any change can be undone.
- **What it reads:** their own messages from Claude Code sessions, saved locally with secrets scrubbed,
  plus notes Claude makes. This data never leaves their computer. Only the resulting skill changes go to
  their private repo.
- **What it never touches:** skills they mark *lock* or *ignore*, and the files they mark as locked
  (security policies). This is enforced by a script, not just by instructions.
- **What it changes on this computer:** `~/.claude/skills` becomes a git repo, a hook is added to
  `~/.claude/settings.json` (a backup is kept), a folder `~/.skill-evolver` is created, and a monthly
  schedule is set up.

Ask: "Install it?" Continue only on a clear yes.

## 1. Check prerequisites
```
node <repo>/scripts/install.js check
```
- `node.ok` false: ask them to install Node 18+ from nodejs.org, then stop.
- `git.ok` false: ask them to install git, then stop. `git.identity` false: ask for their name and the
  email they use for git, then run `git config --global user.name "…"` and `git config --global user.email "…"`.
- `gh.installed` false or `gh.loggedIn` false: fine for now, it's handled in step 4.
- `alreadyInstalled` true: this is a re-install. Say so. Steps 2 to 3 will update settings and keep history.

## 2. Choose a mode for each existing skill
```
node <repo>/scripts/install.js scan
```
Show the skills as a short list (name plus a few words of description) and ask how each should be
treated. Use your question tool if you have one. The modes:

| Mode | Meaning |
|---|---|
| **evolve** | The analyzer may improve it monthly (versioned, reviewable, undoable) |
| **lock** | Versioned in git, but the analyzer never changes it. Use for security policies and rules you want exactly as written |
| **ignore** | Not touched and not tracked. **The default.** Skills installed by other tools (symlinks) are always ignored |

Recommend **evolve** for the user's own style and workflow skills, **lock** for anything about security,
credentials or compliance, and **ignore** for third-party skills they update elsewhere (e.g. from `npx skills`).
`about-me` (created by the installer) is where general preferences go. It's always evolve unless they say otherwise.

Then ask: **"Are there any other files the analyzer must never change, such as `~/.claude/CLAUDE.md` or a security policy file?"**
Suggest `~/.claude/CLAUDE.md` if it exists. These go in `lockedFiles`.

Then ask, giving the defaults:
- **Review mode:** every month's changes come as a pull request they approve (`pr`, the default), or are
  applied automatically (`auto`). Either way they're versioned and undoable.

## 3. Install
Write their answers to a temporary file, for example `<scratch>/answers.json`:
```json
{
  "skills": { "designer": "evolve", "security-rules": "lock", "vercel-optimize": "ignore" },
  "lockedFiles": ["~/.claude/CLAUDE.md"],
  "mergeMode": "pr"
}
```
Optional: `"intervalDays": 30`, `"minSignals": 3`, and `"adoptExistingRepo": true`, which is only for when
the scan or apply says `~/.claude/skills` is already their own git repo and they agree to let skill-evolver use it.

```
node <repo>/scripts/install.js apply --answers <scratch>/answers.json
```
On `needs-decision` or `needs-git-identity`, ask the user, then run it again.

## 4. Private GitHub repo
Ask what to call it (default `my-claude-skills`). It will be **private**.
```
node <repo>/scripts/install.js github --name my-claude-skills
```
- `needs-login` or gh missing: ask the user to run `gh auth login` **themselves** in a terminal (you never
  handle their GitHub credentials), or to install gh from https://cli.github.com. Then run it again.
- If they don't want GitHub: skip this step. Versions still work locally, and each run waits for them to
  say "merge the skill updates".

## 5. Monthly schedule
If `check` showed `claudeCli.installed`:
```
node <repo>/scripts/install.js schedule --mode os
```
This sets up a daily check (Windows Task Scheduler, or cron) that starts Claude only when a run is due, and
catches up if the computer was off.

Otherwise (e.g. they only use the Claude desktop app):
```
node <repo>/scripts/install.js schedule --mode app
```
It prints a task spec (name, monthly cron, folder, prompt). If you have a scheduled-task tool, create the
task with those values. If not, tell the user how to create it in the app with those values. Note that the
app must be open at that time.

## 6. Dry run
Tell the user you'll do a practice run now (nothing is saved). Then follow the **evolver** skill with
`prepare --dry-run`. (It is now installed in `~/.claude/skills/evolver`. If it isn't loaded in this session
yet, read that SKILL.md file directly.) Right after install there's little data, so say that: the first
real run gets better as sessions accumulate.

## 7. Wrap up
Tell the user, briefly:
- Their skills, their modes, and their locked files.
- The first real run date: about 30 days from now. They can say **"run the analyzer now"** at any time.
- Useful phrases: "analyzer status", "dry run the analyzer", "undo last month's skill changes",
  "revert <skill> to <version>", "update skill-evolver", "uninstall skill-evolver".
- Where things live: skills in `~/.claude/skills` (private repo), notes in `~/.skill-evolver`.
- **Restart Claude Code** (or start a new session) so the hook and new skills load.
