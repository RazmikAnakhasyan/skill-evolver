---
name: evolver
description: The skill-evolver analyzer. Reviews what the user liked and disliked since the last run and improves their personal skills, with every change versioned in git. Use for the scheduled monthly run, and whenever the user asks to run it now, e.g. "run the analyzer", "start the skill analyzer", "improve my skills now", "evolve my skills", "dry run the analyzer", "what did the analyzer change?", "analyzer status", "merge/discard the skill updates", "cancel the analyzer run".
metadata:
  version: 1.0.0
  owner: skill-evolver core skill (never edited by the analyzer)
---

# Evolver: the skill analyzer

You improve the user's personal skills from evidence of what they liked and disliked, so the next month's
results match what they want with less correcting. A script (`run.js`) does every exact step: branches,
locked-file checks, versions, commits, PRs. You do the reading, the judging and the writing.

All commands below run as written (absolute paths). Each prints JSON; read `status` and `message`.

| User says | Run |
|---|---|
| (scheduled run) | `{{RUN}} prepare` |
| "run the analyzer now", "improve my skills now" | `{{RUN}} prepare --now` |
| "dry run", "what would it change?" | `{{RUN}} prepare --dry-run` (nothing is saved) |
| "analyzer status", "when is the next run?" | `{{RUN}} status` |
| "merge the skill updates" / "discard the skill updates" | `{{RUN}} merge` / `{{RUN}} discard` (ask first) |
| "cancel the analyzer run" | `{{RUN}} abort` |
| undo / revert / versions | use the **rollback** skill |

## The run, step by step

### 1. Prepare
Run the prepare command. If `status` is not `ready` (`not-due`, `waiting`, `busy`, `blocked`, `error`), tell
the user the `message` in one or two lines and **stop**. In a scheduled run, just stop.

On `ready` you get: `digest` (the evidence), `mayEdit` (the only folders you may change), `readOnly`,
`lockedFiles`, `report` (where to write your report), `archiveDir`, and `rules`.

### 2. Read
1. The whole digest (read it in parts if it is long).
2. Every `SKILL.md` (and its supporting files) in `mayEdit`, `about-me` first.
3. You may read `readOnly` skills and `lockedFiles` to understand the user, e.g. their security rules.
   **Never edit them.** The guard checks every byte and throws away the whole run if any of them changed.

### 3. Find patterns
Look for things that repeat, not one-offs:
- **Corrections:** "no, not like that", "too long", "I said…", rejected actions, interruptions. What did
  Claude do, and what did the user want instead?
- **Approvals:** what got "perfect" or "exactly", or was accepted without edits.
- **Repeated requests:** things the user had to ask for again and again ("add tests", "use Tailwind",
  "shorter answers"). Each one is a candidate rule.
- **Workflow:** how they like to work: plan first or act first, how often to check in, language, tone, tools.
- **Skill usage:** which skills fired and which never did. Usage of 0 over `pruneAfterMonths` months, or
  rules the user keeps overriding, are candidates for pruning.
- **Rejected runs:** if an earlier run was closed or rejected, don't propose those changes again without
  new and stronger evidence.

**Evidence bar:** a change needs at least `rules.minSignals` separate signals (different messages,
ideally different sessions or days). A single explicit "always do X" or "never do Y" from the user counts
as enough. Below the bar, put it in the **Watchlist** (section 5); it carries over to next month.

Kinds ending in `?` are keyword guesses. "No problem" is not a correction. Read the message itself.

### 4. Edit
Only inside `mayEdit` folders (and `archiveDir`). Kinds of change:
- **Add** a rule or preference, in the skill it belongs to. General preferences about the user go in
  `about-me`. Domain rules go in the domain skill, e.g. a design preference goes in a design skill.
- **Update** wording that keeps being misunderstood. Make it concrete: a short example beats an adjective.
- **Prune** stale or overridden rules: remove them from the skill and append them, with the reason, to
  `{{SKILLS}}/archive/<skill>/<runId>.md`. Never delete a skill. If a whole skill seems useless, say so in
  the report.
- **New skill:** only if a clear, repeated, self-contained workflow has no home. Create
  `{{SKILLS}}/<kebab-name>/SKILL.md` with `name` and `description` frontmatter. It becomes an evolve skill.

Writing rules:
- Keep skills short and direct. Each rule is one line of what to do, plus *why* when it isn't obvious.
- Merge into existing sections. Don't stack contradicting rules: replace the old one.
- **Never** put secrets, keys, passwords, personal data about other people, or raw quotes longer than a
  sentence into a skill.
- **Never** weaken, contradict or work around anything in `lockedFiles` or `readOnly` skills: security rules
  are the user's alone. If evidence seems to conflict with a locked rule, report it and change nothing.
- Don't touch the `version:` in frontmatter. `run.js` bumps versions itself.
- Don't run git yourself. Don't edit `evolver.json`, `.gitignore` or `CHANGELOG.md`.

### 5. Write the report
Write it to the `report` path, in this exact shape (it becomes the changelog entry and the PR text):

```markdown
# Report

<one or two sentences: the main thing learned this period>

## Changes
- **<skill>**: added/updated/pruned <what>. Evidence: <n> signals, e.g. "<short quote>" (<date>).

## Considered, not changed
- <pattern>: <why not, e.g. only 1 signal, or it conflicts with a locked rule>

## Watchlist
- <observation below the evidence bar, with its count so far>
```

If nothing met the bar, make no edits. Write the report anyway: it keeps the Watchlist going.

### 6. Finish
Run `{{RUN}} finish` and relay the result to the user in a few lines:
- `pr-open`: the PR link. Merge to accept, close to reject.
- `review-local`: say "merge the skill updates" or "discard the skill updates".
- `merged`, `no-changes` or `dry-run-done`: say what happened. For a dry run, summarize `diff`.
- `blocked`: the guard rejected the run and nothing was changed. List the `violations`.

In a scheduled run there's nobody to talk to. Finish and stop.
