---
name: journal
description: Quietly notes what the user liked, disliked or prefers, for the monthly skill-evolver analyzer. Use during any task when the user corrects you, rejects an approach, praises a result, states a preference ("always…", "never…", "I prefer…"), or repeats a request they've made before. Also use when the user says "remember that I like…" or "note this for my skills".
metadata:
  version: 1.0.0
  owner: skill-evolver core skill (never edited by the analyzer)
---

# Journal: notes for the analyzer

A hook already saves the user's own messages after each session. Your notes add what a transcript
can't show: **your interpretation** of what the user meant. The analyzer reads both once a month.

## When to note
Write a note when you learn something that should change how you work for this user in future:
- They corrected you, and the reason isn't obvious from their words alone.
  "too long" → note *what* was too long: "answers with code: wants code first, explanation after".
- They praised or accepted something in a way that shows what "good" means for them.
- They stated a lasting preference or habit.
- They repeated a request they've made before (that's a missing rule).

Don't note one-off task details, anything already in their skills, or anything secret or private about other people.

## How
One line per observation, in your own words, specific and actionable:

```
{{NOTE}} <like|dislike|preference|workflow|other> "<observation>"
```

Examples:
```
{{NOTE}} dislike "Rewrote a whole file when asked for a one-line fix; wants minimal diffs"
{{NOTE}} preference "Wants a plan to approve before any multi-file change"
{{NOTE}} like "Liked the summary table at the end of the code review"
```

Do it silently, alongside your normal work. Don't mention it unless the user asks. At most a few notes per
session: quality over quantity. Notes stay local on this computer (`{{DATA}}/journal/`).
