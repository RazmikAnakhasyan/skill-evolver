#!/usr/bin/env node
'use strict';
// run.js: the analyzer pipeline. Claude does the thinking; this script does everything that must be exact.
//
//   prepare [--now] [--dry-run]   checks, pulls, opens branch evolve/<id>, snapshots locked files, writes signals digest
//   finish                        guard check, version bumps, changelog, commit, PR / merge, bookkeeping
//   abort                         throw away the active run
//   status                        last run, next due date, pending review, new signals
//   merge | discard               accept / reject a run that is waiting for local review (no GitHub remote)
//   rollback --run <id>           undo a whole run (e.g. 2026-12)
//   rollback --skill <name> --to <version>   restore one skill's content from an earlier version
//   list                          versions of every tracked skill and the run history
const fs = require('fs');
const path = require('path');
const L = require('./lib');
const guard = require('./guard');
const { collect } = require('./collect');
const { P } = L;

const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (f) => argv.includes(f);
const opt = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };

const loadState = () => L.readJSON(P.state, { lastRun: null, lastAttempt: null, runs: [] });
const saveState = (s) => L.writeJSON(P.state, s);
const tagFor = (id) => 'v' + id.replace('-', '.');
const branchOf = (cfg) => cfg.branch || 'main';
const hasRemote = () => L.git(['remote', 'get-url', 'origin']).ok;
const ghOk = () => !process.env.SKILL_EVOLVER_NO_GH && !!L.hasCmd('gh') && L.run('gh', ['auth', 'status']).ok;
const commitEnv = { SKILL_EVOLVER_FINISH: '1' };

function upsertRun(state, run) {
  const i = state.runs.findIndex((r) => r.id === run.id);
  if (i >= 0) state.runs[i] = { ...state.runs[i], ...run }; else state.runs.push(run);
}

function requireRepo() {
  if (!L.exists(path.join(P.skillsDir, '.git'))) L.fail(`${P.skillsDir} is not a git repo. Is skill-evolver installed?`);
}
function requireClean() {
  const s = L.gitOrThrow(['status', '--porcelain']);
  if (s) L.fail('Your skills folder has uncommitted changes. Commit them first (ask Claude: "commit my skill edits"), then run again.', { status: 'blocked', changes: s.split('\n') });
}

// ---- reconcile runs that were waiting for review ----
function reconcile(cfg, state) {
  let waiting = null;
  for (const r of state.runs.filter((x) => x.status === 'pr-open' || x.status === 'review-local')) {
    let result = 'open', mergeCommit = null;
    if (r.status === 'pr-open' && ghOk()) {
      const v = L.run('gh', ['pr', 'view', r.branch, '--json', 'state,mergeCommit']);
      if (v.ok) {
        const j = JSON.parse(v.out);
        if (j.state === 'MERGED') { result = 'merged'; mergeCommit = j.mergeCommit && j.mergeCommit.oid; }
        else if (j.state === 'CLOSED') result = 'rejected';
      }
    } else if (L.git(['rev-parse', '--verify', r.branch]).ok && L.git(['merge-base', '--is-ancestor', r.branch, branchOf(cfg)]).ok) {
      result = 'merged'; mergeCommit = L.gitOrThrow(['rev-parse', r.branch]);
    } else if (!L.git(['rev-parse', '--verify', r.branch]).ok && r.status === 'review-local') {
      result = 'rejected';
    }
    if (result === 'merged') {
      if (mergeCommit && L.git(['cat-file', '-e', mergeCommit]).ok && !L.git(['rev-parse', '--verify', `refs/tags/${r.tag}`]).ok) {
        L.git(['tag', '-a', r.tag, mergeCommit, '-m', `skill-evolver run ${r.id}`]);
        if (hasRemote()) L.git(['push', 'origin', r.tag]);
      }
      L.git(['branch', '-D', r.branch]);
      upsertRun(state, { id: r.id, status: 'done', outcome: 'merged' });
    } else if (result === 'rejected') {
      L.git(['branch', '-D', r.branch]);
      upsertRun(state, { id: r.id, status: 'done', outcome: 'rejected by user' });
    } else waiting = r;
  }
  saveState(state);
  return waiting;
}

function newRunId(state, dry) {
  if (dry) return 'dry-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const base = L.monthId();
  const used = new Set(state.runs.map((r) => r.id));
  if (!used.has(base) && !L.git(['rev-parse', '--verify', `refs/tags/${tagFor(base)}`]).ok) return base;
  for (const s of 'bcdefghijk') if (!used.has(`${base}-${s}`)) return `${base}-${s}`;
  return `${base}-${Date.now()}`;
}

// ---------- prepare ----------
function prepare() {
  const now = flag('--now'), dry = flag('--dry-run');
  requireRepo();
  const cfg = L.loadConfig();
  const state = loadState();
  const active = L.readJSON(P.active, null);
  if (active) {
    if (L.daysSince(active.startedAt) < 1) return L.out({ status: 'busy', message: `Run ${active.id} is already in progress. Finish it, or cancel it with: run.js abort`, active });
    abortActive(active, 'stale run cleaned up');
  }
  const main = branchOf(cfg);
  if (L.gitOrThrow(['rev-parse', '--abbrev-ref', 'HEAD']) !== main) L.gitOrThrow(['checkout', main]);
  requireClean();
  if (hasRemote()) {
    L.git(['fetch', 'origin', '--tags', '--prune']);
    const p = L.git(['pull', '--ff-only', 'origin', main]);
    if (!p.ok && !/couldn't find remote ref/i.test(p.err)) L.fail('Could not update from GitHub: ' + p.err, { status: 'blocked' });
  }
  const waiting = reconcile(cfg, state);
  if (waiting && !dry) {
    return L.out({ status: 'waiting', message: `Last run (${waiting.id}) is still waiting for your review${waiting.pr ? ': ' + waiting.pr : ''}. Merge or close it first.`, run: waiting });
  }
  const interval = cfg.intervalDays || 30;
  if (!now && !dry) {
    if (!L.isDue(state.lastRun, interval)) {
      const next = new Date(new Date(state.lastRun).getTime() + interval * 86400000).toISOString().slice(0, 10);
      return L.out({ status: 'not-due', lastRun: state.lastRun, nextDue: next, message: `Next run is due by ${next}. Say "run the analyzer now" to run it anyway.` });
    }
    if (L.daysSince(state.lastAttempt) < 3) return L.out({ status: 'not-due', message: 'A run failed less than 3 days ago; waiting before retrying.' });
  }

  const id = newRunId(state, dry);
  const branch = `evolve/${id}`;
  const runDir = path.join(P.runs, id);
  L.mkdirp(runDir);
  L.gitOrThrow(['checkout', '-b', branch]);
  const snap = guard.snapshot(cfg, runDir);
  L.writeJSON(path.join(runDir, 'snapshot.json'), snap);
  const since = state.lastRun || null;
  const stats = collect(cfg, since, runDir);
  const activeRun = { id, dryRun: dry, branch, runDir, startedAt: new Date().toISOString(), since };
  L.writeJSON(P.active, activeRun);
  if (!dry) { state.lastAttempt = activeRun.startedAt; upsertRun(state, { id, status: 'running', branch, tag: tagFor(id), startedAt: activeRun.startedAt }); saveState(state); }

  const evolve = L.skillsByMode(cfg, 'evolve');
  L.out({
    status: 'ready',
    runId: id,
    dryRun: dry,
    skillsDir: L.fwd(P.skillsDir),
    digest: L.fwd(stats.file),
    report: L.fwd(path.join(runDir, 'report.md')),
    archiveDir: L.fwd(path.join(P.skillsDir, 'archive')),
    stats: { sessions: stats.sessions, messages: stats.messages, likelyFeedback: stats.strong, journalNotes: stats.notes },
    mayEdit: evolve.map((s) => L.fwd(path.join(P.skillsDir, s)) + '/'),
    readOnly: [...L.skillsByMode(cfg, 'lock'), ...L.skillsByMode(cfg, 'core')],
    lockedFiles: cfg.lockedFiles || [],
    rules: { minSignals: cfg.minSignals || 3, pruneAfterMonths: cfg.pruneAfterMonths || 3 },
    next: 'Read the digest and the evolve skills, make the edits, write the report, then run: run.js finish',
  });
}

// ---------- finish ----------
function cleanupBranch(active, snap, cfg) {
  L.git(['checkout', '-f', active.branch]);
  L.git(['reset', '--hard', snap.baseCommit]);
  L.git(['checkout', branchOf(cfg)]);
  L.git(['branch', '-D', active.branch]);
  // Remove skill folders created during this run (they are not part of any commit)
  for (const d of guard.listSkillDirs()) {
    if (!snap.dirs.includes(d) && !L.isLink(path.join(P.skillsDir, d))) fs.rmSync(path.join(P.skillsDir, d), { recursive: true, force: true });
  }
}

function abortActive(active, why) {
  const cfg = L.loadConfig();
  const snap = L.readJSON(path.join(active.runDir, 'snapshot.json'), null);
  if (snap) {
    // restore locked external files too
    guard.verify(cfg, snap, active.runDir);
    cleanupBranch(active, snap, cfg);
  } else {
    L.git(['checkout', '-f', branchOf(cfg)]);
    L.git(['branch', '-D', active.branch]);
  }
  fs.rmSync(P.active, { force: true });
  const state = loadState();
  if (!active.dryRun) { upsertRun(state, { id: active.id, status: 'done', outcome: why }); saveState(state); }
}

function splitWatchlist(report) {
  const m = report.match(/^##\s*Watchlist[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m);
  if (!m) return { body: report.trim(), watch: null };
  return { body: report.replace(m[0], '').trim(), watch: m[1].trim() };
}

function finish() {
  const active = L.readJSON(P.active, null);
  if (!active) L.fail('No analyzer run is active. Start one with: run.js prepare --now');
  const cfg = L.loadConfig();
  const snap = L.readJSON(path.join(active.runDir, 'snapshot.json'), null);
  const state = loadState();
  const violations = [];
  if (L.gitOrThrow(['rev-parse', '--abbrev-ref', 'HEAD']) !== active.branch) violations.push(`branch was switched away from ${active.branch}`);
  if (L.hashFile(P.config) !== snap.configHash) violations.push('evolver.json was edited (only the installer and the user may change it)');
  if (L.hashFile(path.join(P.skillsDir, '.gitignore')) !== snap.gitignoreHash) violations.push('.gitignore was edited');
  if (L.gitOrThrow(['rev-parse', 'HEAD']) !== snap.baseCommit) violations.push('commits were made during the run (only run.js commits)');

  // New skills created by the analyzer become "evolve" skills
  const newSkills = [];
  if (!violations.length) {
    for (const d of guard.listSkillDirs()) {
      if (snap.dirs.includes(d) || L.isLink(path.join(P.skillsDir, d))) continue;
      if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(d) || !L.exists(path.join(P.skillsDir, d, 'SKILL.md'))) { violations.push(`invalid new skill folder: ${d}`); continue; }
      cfg.skills[d] = 'evolve';
      newSkills.push(d);
    }
    if (newSkills.length) {
      L.writeJSON(P.config, cfg);
      fs.writeFileSync(path.join(P.skillsDir, '.gitignore'), L.gitignoreFor(cfg));
    }
  }
  let changed = [];
  if (!violations.length) {
    L.gitOrThrow(['add', '-A']);
    const v = guard.verify(cfg, snap, active.runDir);
    violations.push(...v.violations);
    changed = v.changed;
  } else guard.verify(cfg, snap, active.runDir); // still restores locked external files

  if (violations.length) {
    cleanupBranch(active, snap, cfg);
    fs.rmSync(P.active, { force: true });
    fs.writeFileSync(path.join(active.runDir, 'violations.txt'), violations.join('\n') + '\n');
    if (!active.dryRun) { upsertRun(state, { id: active.id, status: 'done', outcome: 'blocked by guard', violations }); saveState(state); }
    return L.out({ status: 'blocked', message: 'The guard rejected this run. Nothing was changed; locked files were restored.', violations });
  }

  const touched = [...new Set(changed.map((c) => c.file.split('/')[0]).filter((t) => cfg.skills[t] === 'evolve'))];
  if (!touched.length) {
    cleanupBranch(active, snap, cfg);
    fs.rmSync(P.active, { force: true });
    if (!active.dryRun) { state.lastRun = new Date().toISOString(); upsertRun(state, { id: active.id, status: 'done', outcome: 'no changes needed' }); saveState(state); }
    const report = L.exists(path.join(active.runDir, 'report.md')) ? fs.readFileSync(path.join(active.runDir, 'report.md'), 'utf8') : '';
    if (!active.dryRun && report) { const { watch } = splitWatchlist(report); if (watch !== null) fs.writeFileSync(P.watchlist, watch + '\n'); }
    return L.out({ status: 'no-changes', message: 'Nothing met the evidence bar this time. No new version was made.', report: L.fwd(path.join(active.runDir, 'report.md')) });
  }

  // Version bumps (the analyzer never edits versions itself)
  const versions = [];
  for (const s of touched) {
    const f = path.join(P.skillsDir, s, 'SKILL.md');
    if (!L.exists(f)) continue;
    const before = L.git(['show', `${snap.baseCommit}:${s}/SKILL.md`]);
    const oldV = before.ok ? L.getVersion(before.out) : null;
    const md = fs.readFileSync(f, 'utf8');
    const curV = L.getVersion(md);
    const isNew = newSkills.includes(s);
    let newV = curV;
    if (isNew) newV = curV || '1.0.0';
    else if (!curV || curV === oldV) newV = L.bumpMinor(oldV || '1.0.0');
    if (newV !== curV) fs.writeFileSync(f, L.setVersion(md, newV));
    versions.push({ skill: s, from: isNew ? null : (oldV || '1.0.0'), to: newV });
  }

  // Report → changelog, watchlist → carried to next run
  const reportFile = path.join(active.runDir, 'report.md');
  const rawReport = L.exists(reportFile) ? fs.readFileSync(reportFile, 'utf8') : '_The analyzer did not write a report._';
  const { body, watch } = splitWatchlist(rawReport.replace(/^#\s[^\n]*\n/, ''));
  const tag = tagFor(active.id);
  const verLines = versions.map((v) => `- \`${v.skill}\` ${v.from ? v.from + ' → ' : 'new · '}${v.to}`).join('\n');
  const entry = `## ${tag} · ${L.today()}\n\n${body}\n\n**Versions**\n${verLines}\n`;
  const prev = L.exists(P.changelog) ? fs.readFileSync(P.changelog, 'utf8') : '# Skill changelog\n';
  const [head, ...rest] = prev.split(/\n(?=## )/);
  fs.writeFileSync(P.changelog, [head.trimEnd() + '\n', entry, ...rest].join('\n'));
  fs.writeFileSync(path.join(active.runDir, 'pr-body.md'), `${body}\n\n**Versions**\n${verLines}\n\n---\nMade by skill-evolver. Merge to accept, close to reject (the next run learns from a rejection). Undo later with: "undo the ${active.id} skill changes".\n`);

  L.gitOrThrow(['add', '-A']);
  L.gitOrThrow(['commit', '-q', '-m', `skill-evolver ${active.id}: update ${touched.join(', ')}`], { env: commitEnv });
  fs.writeFileSync(path.join(active.runDir, 'changes.diff'), L.gitOrThrow(['diff', snap.baseCommit, 'HEAD']) + '\n');
  fs.rmSync(P.active, { force: true });

  if (active.dryRun) {
    cleanupBranch(active, snap, cfg);
    return L.out({ status: 'dry-run-done', message: 'Dry run: nothing was saved. This is what a real run would change.', versions, diff: L.fwd(path.join(active.runDir, 'changes.diff')), report: L.fwd(reportFile) });
  }
  if (watch !== null) fs.writeFileSync(P.watchlist, watch + '\n');
  state.lastRun = new Date().toISOString();
  const summary = body.split('\n').find((l) => l.trim() && !l.startsWith('#')) || '';
  const main = branchOf(cfg);
  const remote = hasRemote();
  let result;

  if (cfg.mergeMode === 'auto') {
    L.gitOrThrow(['checkout', main]);
    L.gitOrThrow(['merge', '--ff-only', active.branch]);
    L.gitOrThrow(['tag', '-a', tag, '-m', `skill-evolver run ${active.id}`]);
    L.git(['branch', '-D', active.branch]);
    if (remote) { L.git(['push', 'origin', main]); L.git(['push', 'origin', tag]); }
    upsertRun(state, { id: active.id, status: 'done', outcome: 'merged (auto)', summary, versions });
    result = { status: 'merged', message: `Applied and tagged ${tag}.`, versions };
  } else if (remote && ghOk()) {
    const push = L.git(['push', '-u', 'origin', active.branch]);
    const pr = push.ok ? L.run('gh', ['pr', 'create', '--base', main, '--head', active.branch, '--title', `Skill updates ${active.id}`, '--body-file', path.join(active.runDir, 'pr-body.md')]) : push;
    L.git(['checkout', main]);
    if (pr.ok) {
      const url = pr.out.split('\n').pop();
      upsertRun(state, { id: active.id, status: 'pr-open', pr: url, summary, versions });
      result = { status: 'pr-open', message: `Opened a pull request for review: ${url}`, pr: url, versions };
    } else {
      upsertRun(state, { id: active.id, status: 'review-local', summary, versions });
      result = { status: 'review-local', message: `Could not open a PR (${pr.err}). The changes are on branch ${active.branch}: say "merge the skill updates" or "discard the skill updates".`, versions };
    }
  } else {
    L.git(['checkout', main]);
    upsertRun(state, { id: active.id, status: 'review-local', summary, versions });
    result = { status: 'review-local', message: `Changes are ready on branch ${active.branch}. Review them, then say "merge the skill updates" or "discard the skill updates".`, versions };
  }
  saveState(state);
  L.mkdirp(path.join(P.dataDir, 'reports'));
  fs.copyFileSync(path.join(active.runDir, 'pr-body.md'), path.join(P.dataDir, 'reports', `${active.id}.md`));
  L.out({ ...result, report: L.fwd(path.join(P.dataDir, 'reports', `${active.id}.md`)) });
}

// ---------- local review ----------
function pendingLocal(state) {
  const r = state.runs.filter((x) => x.status === 'review-local' || x.status === 'pr-open').pop();
  if (!r) L.fail('No run is waiting for review.');
  return r;
}
function merge() {
  requireRepo(); requireClean();
  const cfg = L.loadConfig(), state = loadState(), r = pendingLocal(state);
  if (r.status === 'pr-open') L.fail(`This run is a GitHub pull request; merge it there: ${r.pr}`);
  L.gitOrThrow(['checkout', branchOf(cfg)]);
  L.gitOrThrow(['merge', '--no-ff', '-m', `Merge skill updates ${r.id}`, r.branch], { env: commitEnv });
  L.gitOrThrow(['tag', '-a', r.tag, '-m', `skill-evolver run ${r.id}`]);
  L.git(['branch', '-D', r.branch]);
  if (hasRemote()) { L.git(['push', 'origin', branchOf(cfg)]); L.git(['push', 'origin', r.tag]); }
  upsertRun(state, { id: r.id, status: 'done', outcome: 'merged' }); saveState(state);
  L.out({ status: 'merged', tag: r.tag });
}
function discard() {
  const cfg = L.loadConfig(), state = loadState(), r = pendingLocal(state);
  if (r.status === 'pr-open') L.fail(`This run is a GitHub pull request; close it there: ${r.pr}`);
  L.git(['checkout', branchOf(cfg)]);
  L.git(['branch', '-D', r.branch]);
  upsertRun(state, { id: r.id, status: 'done', outcome: 'rejected by user' }); saveState(state);
  L.out({ status: 'discarded', id: r.id, message: 'Discarded. The next run will know you rejected these changes.' });
}

// ---------- rollback ----------
function appendChangelog(line) {
  const prev = L.exists(P.changelog) ? fs.readFileSync(P.changelog, 'utf8') : '# Skill changelog\n';
  const [head, ...rest] = prev.split(/\n(?=## )/);
  fs.writeFileSync(P.changelog, [head.trimEnd() + '\n', `## rollback · ${L.today()}\n\n${line}\n`, ...rest].join('\n'));
}
function rollback() {
  requireRepo(); requireClean();
  const cfg = L.loadConfig();
  if (L.exists(P.active)) L.fail('An analyzer run is active. Abort it first: run.js abort');
  L.gitOrThrow(['checkout', branchOf(cfg)]);
  const runId = opt('--run'), skill = opt('--skill'), to = opt('--to');
  if (runId) {
    const tag = tagFor(runId);
    const sha = L.git(['rev-list', '-n', '1', tag]);
    if (!sha.ok) L.fail(`No run tagged ${tag}. See: run.js list`);
    const parents = L.gitOrThrow(['rev-list', '--parents', '-n', '1', sha.out]).split(' ').length - 1;
    const r = L.git(parents > 1 ? ['revert', '--no-commit', '-m', '1', sha.out] : ['revert', '--no-commit', sha.out]);
    if (!r.ok) {
      // Later runs always add to the top of CHANGELOG.md: keep the current changelog, the undo is recorded below.
      const conflicts = L.git(['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean);
      if (conflicts.length && conflicts.every((f) => f === 'CHANGELOG.md')) {
        L.gitOrThrow(['checkout', 'HEAD', '--', 'CHANGELOG.md']);
      } else {
        L.git(['revert', '--abort']);
        L.git(['reset', '--hard', 'HEAD']);
        L.fail(`Could not undo ${runId} automatically: later changes touched the same skills (${conflicts.join(', ') || r.err}). Roll back those skills one by one instead (rollback --skill).`, { status: 'conflict', conflicts });
      }
    }
    // Restored content gets a NEW version number so versions never repeat
    const touched = L.gitOrThrow(['diff', '--cached', '--name-only', 'HEAD']).split('\n').map((f) => f.split('/')[0]);
    const notes = [];
    for (const s of [...new Set(touched)]) {
      const f = path.join(P.skillsDir, s, 'SKILL.md');
      if (!L.exists(f)) { if (s && s !== 'CHANGELOG.md' && s !== 'archive' && !s.includes('.')) notes.push(`- \`${s}\` removed (it was created by that run)`); continue; }
      if (cfg.skills[s] !== 'evolve') continue;
      const md = fs.readFileSync(f, 'utf8');
      const restored = L.getVersion(md) || '1.0.0';
      const prevHead = L.git(['show', `HEAD:${s}/SKILL.md`]);
      const nv = L.bumpMinor(prevHead.ok ? (L.getVersion(prevHead.out) || '1.0.0') : restored);
      fs.writeFileSync(f, L.setVersion(md, nv));
      notes.push(`- \`${s}\` ${nv} (same content as ${restored})`);
    }
    appendChangelog(`Undid run ${runId} (${tag}).\n${notes.join('\n')}`);
    L.gitOrThrow(['add', '-A']);
    L.gitOrThrow(['commit', '-q', '-m', `rollback: undo run ${runId}`], { env: commitEnv });
    return L.out({ status: 'rolled-back', run: runId, notes, pushed: pushIf() });
  }
  if (skill && to) {
    if (cfg.skills[skill] !== 'evolve') L.fail(`${skill} is not an evolve skill.`);
    const shas = L.gitOrThrow(['log', '--format=%H', '--', `${skill}/SKILL.md`]).split('\n').filter(Boolean);
    const want = to.replace(/^v/, '');
    const hit = shas.find((h) => { const s = L.git(['show', `${h}:${skill}/SKILL.md`]); return s.ok && (L.getVersion(s.out) || '1.0.0') === want; });
    if (!hit) L.fail(`${skill} never had version ${want}. See: run.js list`);
    const cur = L.getVersion(fs.readFileSync(path.join(P.skillsDir, skill, 'SKILL.md'), 'utf8')) || '1.0.0';
    L.gitOrThrow(['rm', '-r', '-q', '--ignore-unmatch', skill]);
    L.gitOrThrow(['checkout', hit, '--', skill]);
    const f = path.join(P.skillsDir, skill, 'SKILL.md');
    const nv = L.bumpMinor(cur);
    fs.writeFileSync(f, L.setVersion(fs.readFileSync(f, 'utf8'), nv));
    appendChangelog(`- \`${skill}\` ${cur} → ${nv}: restored the content of ${want}.`);
    L.gitOrThrow(['add', '-A']);
    L.gitOrThrow(['commit', '-q', '-m', `rollback ${skill} to content of ${want} (now ${nv})`], { env: commitEnv });
    return L.out({ status: 'rolled-back', skill, restoredContentOf: want, newVersion: nv, pushed: pushIf() });
  }
  L.fail('usage: rollback --run <id>  |  rollback --skill <name> --to <version>');
}
function pushIf() {
  if (!flag('--push') || !hasRemote()) return false;
  return L.git(['push', 'origin', 'HEAD']).ok;
}

// ---------- status / list ----------
function status() {
  const cfg = L.loadConfig(), state = loadState();
  const interval = cfg.intervalDays || 30;
  const next = state.lastRun ? new Date(new Date(state.lastRun).getTime() + interval * 86400000).toISOString().slice(0, 10) : 'now (never ran)';
  let newSignals = 0;
  if (L.exists(P.signals)) {
    const since = state.lastRun ? new Date(state.lastRun).getTime() : 0;
    for (const l of fs.readFileSync(P.signals, 'utf8').split('\n')) { try { if (l && new Date(JSON.parse(l).ts).getTime() >= since) newSignals++; } catch { /* skip */ } }
  }
  L.out({
    lastRun: state.lastRun, nextDue: next, activeRun: L.readJSON(P.active, null),
    waitingForReview: state.runs.filter((r) => r.status === 'pr-open' || r.status === 'review-local'),
    newMessagesSinceLastRun: newSignals,
    skills: cfg.skills, mergeMode: cfg.mergeMode, recentRuns: state.runs.slice(-5),
  });
}
function list() {
  const cfg = L.loadConfig(), state = loadState();
  const skills = {};
  for (const s of L.trackedSkills(cfg)) {
    const f = path.join(P.skillsDir, s, 'SKILL.md');
    const shas = L.git(['log', '--format=%H %cs', '--', `${s}/SKILL.md`]).out.split('\n').filter(Boolean);
    const history = [];
    for (const line of shas) {
      const [h, d] = line.split(' ');
      const c = L.git(['show', `${h}:${s}/SKILL.md`]);
      const v = c.ok ? L.getVersion(c.out) || '1.0.0' : null;
      if (v && !history.some((x) => x.version === v)) history.push({ version: v, date: d });
    }
    skills[s] = { mode: cfg.skills[s], current: L.exists(f) ? L.getVersion(fs.readFileSync(f, 'utf8')) || '1.0.0' : null, history };
  }
  const tags = L.git(['tag', '--list', 'v*', '--sort=-creatordate']).out.split('\n').filter(Boolean);
  L.out({ skills, tags, runs: state.runs });
}

try {
  switch (cmd) {
    case 'prepare': prepare(); break;
    case 'finish': finish(); break;
    case 'abort': {
      const a = L.readJSON(P.active, null);
      if (!a) L.out({ status: 'idle', message: 'No run is active.' });
      else { abortActive(a, 'cancelled by user'); L.out({ status: 'aborted', id: a.id }); }
      break;
    }
    case 'status': status(); break;
    case 'merge': merge(); break;
    case 'discard': discard(); break;
    case 'rollback': rollback(); break;
    case 'list': list(); break;
    default: console.error('usage: run.js prepare [--now] [--dry-run] | finish | abort | status | merge | discard | rollback | list'); process.exit(2);
  }
} catch (e) {
  L.fail(e.message);
}
