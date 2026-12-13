# Uninstall guide (for Claude)

1. Explain what uninstalling does:
   - Removes the journal hook and permission rules from `~/.claude/settings.json` (a backup is kept).
   - Removes the monthly schedule.
   - Removes the core skills `evolver`, `journal` and `rollback`.
   - **Keeps** their skills, the git history and the GitHub repo. Nothing they own is deleted.
   - Optionally deletes the local journal folder `~/.skill-evolver` (`--purge`). Ask about this separately:
     it can't be undone.
2. Get a clear yes, then run (with `--purge` only if they said yes to deleting the journal):
   ```
   node ~/.skill-evolver/engine/scripts/install.js uninstall
   ```
   If `~/.skill-evolver` is already gone, use `<repo>/scripts/install.js uninstall` from the clone instead.
3. If the output has `appTask`, delete that scheduled task in the Claude app (with your scheduled-task tool
   if you have one, otherwise tell them where).
4. The private GitHub repo stays. To delete it, they can do that on GitHub themselves.
