#!/usr/bin/env node
'use strict';
// guard.js: enforces, in code, what the analyzer may and may not change.
//
//   snapshot()  taken by `run.js prepare` before Claude touches anything
//   verify()    run by `run.js finish`; any violation aborts the whole run
//   CLI:  node guard.js precommit   (git pre-commit hook: during an active run only run.js may commit)
//         node guard.js status      (shows what is locked and whether it is intact)
const fs = require('fs');
const path = require('path');
const L = require('./lib');
const { P } = L;

function lockedExternal(cfg) {
  return (cfg.lockedFiles || []).map((f) => path.resolve(L.expandHome(f)));
}

function listSkillDirs() {
  if (!L.exists(P.skillsDir)) return [];
  return fs.readdirSync(P.skillsDir, { withFileTypes: true })
    .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.') && e.name !== 'archive')
    .map((e) => e.name);
}

function snapshot(cfg, runDir) {
  const ext = {};
  const backupDir = path.join(runDir, 'locked-backup');
  L.mkdirp(backupDir);
  lockedExternal(cfg).forEach((f, i) => {
    ext[f] = L.hashFile(f);
    if (ext[f]) fs.copyFileSync(f, path.join(backupDir, `${i}-${path.basename(f)}`));
  });
  return {
    takenAt: new Date().toISOString(),
    baseCommit: L.gitOrThrow(['rev-parse', 'HEAD']),
    configHash: L.hashFile(P.config),
    gitignoreHash: L.hashFile(path.join(P.skillsDir, '.gitignore')),
    dirs: listSkillDirs(),
    external: ext,
  };
}

// Returns { ok, violations[], newSkills[] }. Call AFTER new skills are registered and `git add -A` ran.
function verify(cfg, snap, runDir) {
  const violations = [];
  // 1. Locked files outside the repo (e.g. ~/.claude/CLAUDE.md, security policies)
  const files = Object.keys(snap.external);
  files.forEach((f, i) => {
    const now = L.hashFile(f);
    if (now !== snap.external[f]) {
      violations.push(`locked file changed: ${f}`);
      const bak = path.join(runDir, 'locked-backup', `${i}-${path.basename(f)}`);
      if (snap.external[f] && L.exists(bak)) fs.copyFileSync(bak, f);          // restore it
      else if (!snap.external[f] && L.exists(f)) fs.renameSync(f, f + '.evolver-rejected');
    }
  });
  // 2. Paths inside the repo
  const evolve = new Set(L.skillsByMode(cfg, 'evolve'));
  const changed = L.gitOrThrow(['diff', '--cached', '--name-status', '--no-renames', snap.baseCommit])
    .split(/\r?\n/).filter(Boolean).map((l) => { const [st, ...rest] = l.split('\t'); return { st, file: rest.join('\t') }; });
  for (const { st, file } of changed) {
    const top = file.split('/')[0];
    if (file === 'evolver.json' || file === '.gitignore') continue; // checked below against what finish wrote
    if (top === 'archive') {
      if (st !== 'A' && st !== 'M') violations.push(`archive entries may only be added: ${file}`);
      continue;
    }
    if (evolve.has(top)) {
      if (st === 'D' && file === `${top}/SKILL.md`) violations.push(`skills are never deleted by the analyzer (suggest it in the report instead): ${file}`);
      continue;
    }
    violations.push(`not allowed to change ${cfg.skills[top] || 'untracked'} path: ${file}`);
  }
  return { ok: violations.length === 0, violations, changed };
}

function precommit() {
  // Allow normal user commits. During an active run, only run.js finish (which sets the env var) may commit.
  if (!L.exists(P.active)) return 0;
  if (process.env.SKILL_EVOLVER_FINISH === '1') return 0;
  process.stderr.write('skill-evolver: an analyzer run is active; only `run.js finish` can commit. Run `run.js abort` to cancel it.\n');
  return 1;
}

function status() {
  const cfg = L.loadConfig();
  const ext = lockedExternal(cfg).map((f) => ({ file: f, exists: L.exists(f) }));
  L.out({
    lockedSkills: L.skillsByMode(cfg, 'lock'),
    coreSkills: L.skillsByMode(cfg, 'core'),
    evolveSkills: L.skillsByMode(cfg, 'evolve'),
    lockedFiles: ext,
    activeRun: L.readJSON(P.active, null),
  });
}

module.exports = { snapshot, verify, listSkillDirs };

if (require.main === module) {
  const cmd = process.argv[2];
  if (cmd === 'precommit') process.exit(precommit());
  else if (cmd === 'status') status();
  else { console.error('usage: guard.js precommit|status'); process.exit(2); }
}
