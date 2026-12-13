# Update guide (for Claude)

The user pulled a newer version of this repo and asked to update. `<repo>` is the absolute path of this clone.

1. Run `git -C <repo> pull` if they haven't pulled yet.
2. Tell the user the installed version and the new version (`version` in `<repo>/package.json`), and what
   changed (the newest entries in `<repo>/UPDATES.md`). Ask: "Update now?"
3. Run:
   ```
   node <repo>/scripts/install.js update
   ```
   This replaces the engine and the three core skills (`evolver`, `journal`, `rollback`), refreshes the hook
   and the schedule, and commits the change in their skills repo. Their own skills, modes, locked files,
   journal and history are untouched.
4. If it says a run is active, ask whether to cancel it (`node ~/.skill-evolver/engine/scripts/run.js abort`), then retry.
5. Tell them to start a new Claude session so the updated skills load.
