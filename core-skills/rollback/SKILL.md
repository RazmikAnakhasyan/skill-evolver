---
name: rollback
description: Undo or inspect skill-evolver changes to the user's skills. Use when the user asks to undo, revert or roll back the analyzer's changes ("undo last month's skill changes", "revert designer to 1.2.0", "the analyzer made X worse"), or asks about skill versions and history ("what versions of my skills exist?", "what changed in my skills?").
metadata:
  version: 1.0.0
  owner: skill-evolver core skill (never edited by the analyzer)
---

# Rollback: undo analyzer changes

Every analyzer run is one commit in the user's skills repo (`{{SKILLS}}`), tagged like `v2026.12`.
Every changed skill gets a new version in its frontmatter. Nothing is ever lost, and a rollback is itself
a new commit, so it can be undone too.

## 1. Look first
```
{{RUN}} list
```
Shows each skill's current version and history, plus all runs and their outcomes. For details of one run,
read `{{SKILLS}}/CHANGELOG.md`.

## 2. Pick the right undo
| The user wants | Command |
|---|---|
| Undo a whole run ("undo last month") | `{{RUN}} rollback --run 2026-12` |
| One skill back to an earlier version | `{{RUN}} rollback --skill designer --to 1.2.0` |
| Remove just one rule | Edit the skill by hand with the user, then commit it (`git -C {{SKILLS}} commit -am "…"`) |

Before running, tell the user exactly what will change: which run or skill, which versions, and what
the CHANGELOG says that run changed. Then ask for a yes.

Notes:
- A restored skill gets a **new** version number, e.g. 1.5.0 containing the content of 1.2.0, so
  version numbers never repeat. The CHANGELOG records which content it holds.
- If undoing a whole run fails because later changes overlap, roll back the affected skills one by one.
- Add `--push` to also push to GitHub, but only when the user has agreed to push.

## 3. Teach the analyzer
After a rollback, note why, so the next run doesn't make the same change again:
```
{{NOTE}} dislike "Rolled back <what>: <the user's reason>"
```
