#!/usr/bin/env node
'use strict';
// scheduled.js: started daily by Windows Task Scheduler / cron. Costs nothing on days the run isn't due:
// it only starts Claude (headless, with a narrow tool allowlist) when a run is due.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const L = require('./lib');
const { P } = L;

function log(msg) {
  L.mkdirp(P.logs);
  fs.appendFileSync(path.join(P.logs, 'scheduler.log'), `${new Date().toISOString()} ${msg}\n`);
}

function due() {
  const cfg = L.readJSON(P.config, null);
  if (!cfg) return 'not installed';
  const st = L.readJSON(P.state, { runs: [] });
  if (L.exists(P.active)) return 'a run is active';
  if (!L.isDue(st.lastRun, cfg.intervalDays || 30)) return 'not due';
  if (L.daysSince(st.lastAttempt) < 3) return 'retry backoff';
  // While last month's PR waits for review, only check back every 3 days
  if ((st.runs || []).some((r) => r.status === 'pr-open' || r.status === 'review-local')) {
    if (L.daysSince(st.lastWaitCheck) < 3) return 'waiting for review of the last run';
    st.lastWaitCheck = new Date().toISOString();
    L.writeJSON(P.state, st);
  }
  return null;
}

const why = due();
if (why) { log(`skip: ${why}`); process.exit(0); }

const machine = L.readJSON(P.machine, {});
const claude = machine.claude || L.hasCmd('claude');
if (!claude) { log('error: claude CLI not found'); process.exit(1); }

const runJs = L.shellPath(path.join(P.engineDir, 'scripts', 'run.js'));
const noteJs = L.shellPath(path.join(P.engineDir, 'scripts', 'note.js'));
const args = [
  '-p', 'Use the evolver skill to do the scheduled skill-evolver run (this is the automatic run, not --now). Work only inside the skills folder and the paths run.js gives you.',
  '--permission-mode', 'acceptEdits',
  '--add-dir', P.dataDir,
  '--allowedTools', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Skill', `Bash(node ${runJs}:*)`, `Bash(node ${noteJs}:*)`,
];
log('starting analyzer run');
const r = spawnSync(claude, args, { cwd: P.skillsDir, encoding: 'utf8', timeout: 2 * 3600 * 1000, shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(claude) });
const logFile = path.join(P.logs, `run-${L.today()}.log`);
fs.writeFileSync(logFile, `exit ${r.status}\n\n${r.stdout || ''}\n\n${r.stderr || ''}${r.error ? '\n' + r.error.message : ''}\n`);
log(`finished with exit ${r.status}; output in ${logFile}`);
// If Claude crashed mid-run, don't leave a half-done branch behind.
if (L.exists(P.active)) {
  spawnSync(process.execPath, [path.join(__dirname, 'run.js'), 'abort'], { cwd: P.skillsDir });
  log('cleaned up an unfinished run');
}
