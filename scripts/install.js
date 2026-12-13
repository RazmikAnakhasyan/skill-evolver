#!/usr/bin/env node
'use strict';
// install.js: the deterministic half of INSTALL.md / UPDATE.md / UNINSTALL.md. Claude asks the questions, this does the work.
//
//   check                         prerequisites and current install state
//   scan                          existing skills in ~/.claude/skills
//   apply --answers <file.json>   install (or re-apply settings): see INSTALL.md for the answers format
//   github --name <repo>          create the private GitHub repo and push
//   schedule --mode os|app        set up the monthly run
//   update                        update an existing install from this clone
//   uninstall [--purge]           remove hooks, schedule and core skills (keeps your skills and their history)
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('./lib');
const { P } = L;

const REPO_ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (f) => argv.includes(f);
const pkg = L.readJSON(path.join(REPO_ROOT, 'package.json'), { version: '0.0.0' });
const settingsFile = path.join(P.claudeDir, 'settings.json');
const script = (name) => path.join(P.engineDir, 'scripts', name);
const MARK = 'skill-evolver';

// ---------- check / scan ----------
function check() {
  const gitV = L.run('git', ['--version'], { cwd: os.homedir() });
  const gh = L.hasCmd('gh');
  const ghAuth = gh ? L.run('gh', ['auth', 'status'], { cwd: os.homedir() }) : null;
  const claude = L.hasCmd('claude');
  const email = L.run('git', ['config', '--global', 'user.email'], { cwd: os.homedir() });
  L.out({
    node: { version: process.versions.node, ok: Number(process.versions.node.split('.')[0]) >= 18 },
    git: { ok: gitV.ok, version: gitV.out, identity: email.ok && !!email.out },
    gh: { installed: !!gh, loggedIn: !!(ghAuth && ghAuth.ok) },
    claudeCli: { installed: !!claude, path: claude },
    paths: { skillsDir: L.fwd(P.skillsDir), dataDir: L.fwd(P.dataDir), settings: L.fwd(settingsFile) },
    alreadyInstalled: L.exists(P.config),
    skillsDirIsGitRepo: L.exists(path.join(P.skillsDir, '.git')),
    platform: process.platform,
  });
}

function describe(dir) {
  const f = path.join(dir, 'SKILL.md');
  if (!L.exists(f)) return null;
  const fm = L.readFrontmatter(fs.readFileSync(f, 'utf8')) || '';
  const d = fm.match(/^description:\s*(.*)$/m);
  return d ? d[1].replace(/^["']|["']$/g, '').slice(0, 160) : '';
}
function scan() {
  const cfg = L.readJSON(P.config, { skills: {} });
  const skills = [];
  if (L.exists(P.skillsDir)) {
    for (const e of fs.readdirSync(P.skillsDir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'archive') continue;
      const full = path.join(P.skillsDir, e.name);
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const link = L.isLink(full);
      skills.push({
        name: e.name, description: describe(full), symlink: link,
        currentMode: cfg.skills[e.name] || null,
        note: link ? 'installed by another tool (symlink): can only be ignored' : (L.CORE_SKILLS.includes(e.name) ? 'skill-evolver core skill' : undefined),
      });
    }
  }
  L.out({ skillsDir: L.fwd(P.skillsDir), skills });
}

// ---------- helpers ----------
const substitute = (text) => text
  .replace(/\{\{RUN\}\}/g, `node ${L.shellPath(script('run.js'))}`)
  .replace(/\{\{NOTE\}\}/g, `node ${L.shellPath(script('note.js'))}`)
  .replace(/\{\{INSTALL\}\}/g, `node ${L.shellPath(script('install.js'))}`)
  .replace(/\{\{SKILLS\}\}/g, L.fwd(P.skillsDir))
  .replace(/\{\{DATA\}\}/g, L.fwd(P.dataDir));

function copyEngine() {
  if (path.resolve(REPO_ROOT) === path.resolve(P.engineDir)) return;
  fs.rmSync(P.engineDir, { recursive: true, force: true });
  L.mkdirp(P.engineDir);
  for (const item of ['scripts', 'core-skills', 'templates', 'package.json', 'README.md', 'INSTALL.md', 'UPDATE.md', 'UNINSTALL.md']) {
    const s = path.join(REPO_ROOT, item);
    if (!L.exists(s)) continue;
    if (fs.statSync(s).isDirectory()) L.copyDir(s, path.join(P.engineDir, item)); else fs.copyFileSync(s, path.join(P.engineDir, item));
  }
}

function installCoreSkills() {
  for (const s of L.CORE_SKILLS) {
    const dst = path.join(P.skillsDir, s);
    const f = path.join(dst, 'SKILL.md');
    if (L.exists(f) && !fs.readFileSync(f, 'utf8').includes(MARK)) throw new Error(`A different skill named "${s}" already exists in ${P.skillsDir}. Rename it, then install again.`);
    fs.rmSync(dst, { recursive: true, force: true });
    L.copyDir(path.join(REPO_ROOT, 'core-skills', s), dst, substitute);
  }
}

function patchClaudeSettings(remove = false) {
  const s = L.readJSON(settingsFile, {});
  if (L.exists(settingsFile)) {
    L.mkdirp(P.backups);
    fs.copyFileSync(settingsFile, path.join(P.backups, `settings-${Date.now()}.json`));
  }
  s.hooks = s.hooks || {};
  const without = (arr) => (arr || []).filter((g) => !(g.hooks || []).some((h) => /journal-hook\.js/.test(String(h.command || ''))));
  s.hooks.SessionEnd = without(s.hooks.SessionEnd);
  s.permissions = s.permissions || {};
  s.permissions.allow = (s.permissions.allow || []).filter((r) => !r.includes(`${MARK}/engine/scripts`) && !r.includes(L.fwd(P.engineDir)));
  if (!remove) {
    s.hooks.SessionEnd.push({ hooks: [{ type: 'command', command: `node ${L.shellPath(script('journal-hook.js'))}`, timeout: 30 }] });
    s.permissions.allow.push(`Bash(node ${L.shellPath(script('note.js'))}:*)`, `Bash(node ${L.shellPath(script('run.js'))}:*)`);
  }
  if (!s.hooks.SessionEnd.length) delete s.hooks.SessionEnd;
  if (!Object.keys(s.hooks).length) delete s.hooks;
  if (!s.permissions.allow.length) delete s.permissions.allow;
  if (!Object.keys(s.permissions).length) delete s.permissions;
  L.writeJSON(settingsFile, s);
}

function writePrecommit() {
  const hook = path.join(P.skillsDir, '.git', 'hooks', 'pre-commit');
  L.mkdirp(path.dirname(hook));
  fs.writeFileSync(hook, `#!/bin/sh\n# ${MARK}: during an analyzer run only run.js may commit\nexec node ${L.shellPath(script('guard.js'))} precommit\n`);
  try { fs.chmodSync(hook, 0o755); } catch { /* windows */ }
}

function commitAll(msg) {
  L.gitOrThrow(['add', '-A']);
  if (!L.gitOrThrow(['status', '--porcelain'])) return false;
  L.gitOrThrow(['commit', '-q', '-m', msg], { env: { SKILL_EVOLVER_FINISH: '1' } });
  return true;
}

// ---------- apply ----------
function apply() {
  const file = opt('--answers');
  if (!file) L.fail('apply needs --answers <file.json>');
  const a = L.readJSON(file, null);
  if (!a) L.fail(`Could not read answers file ${file}`);
  L.mkdirp(P.skillsDir);
  const isRepo = L.exists(path.join(P.skillsDir, '.git'));
  const existing = L.readJSON(P.config, null);
  if (isRepo && !existing && !a.adoptExistingRepo) {
    L.fail(`${P.skillsDir} is already a git repo you manage yourself. Set "adoptExistingRepo": true to let skill-evolver use it.`, { status: 'needs-decision' });
  }
  const email = L.run('git', ['config', 'user.email'], { cwd: isRepo ? P.skillsDir : os.homedir() });
  if (!email.ok || !email.out) L.fail('git has no user identity. Run: git config --global user.name "Your Name" and git config --global user.email "you@example.com"', { status: 'needs-git-identity' });

  copyEngine();
  installCoreSkills();
  if (!L.exists(path.join(P.skillsDir, 'about-me'))) L.copyDir(path.join(REPO_ROOT, 'templates', 'about-me'), path.join(P.skillsDir, 'about-me'));

  // skills map: answers win; core forced; symlinks ignored; unknown → ignore
  const skills = {};
  for (const e of fs.readdirSync(P.skillsDir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'archive' || (!e.isDirectory() && !e.isSymbolicLink())) continue;
    const full = path.join(P.skillsDir, e.name);
    let mode = (a.skills && a.skills[e.name]) || (existing && existing.skills[e.name]) || 'ignore';
    if (!L.MODES.includes(mode)) L.fail(`Unknown mode "${mode}" for ${e.name}. Use: evolve, lock, ignore.`);
    if (L.CORE_SKILLS.includes(e.name)) mode = 'core';
    else if (mode === 'core') mode = 'lock';
    if (L.isLink(full)) mode = 'ignore';
    if (e.name === 'about-me' && !(a.skills && a.skills['about-me'])) mode = (existing && existing.skills['about-me']) || 'evolve';
    skills[e.name] = mode;
  }
  const lockedFiles = (a.lockedFiles || (existing && existing.lockedFiles) || []).map((f) => L.fwd(f));
  const cfg = {
    schemaVersion: 1,
    engineVersion: pkg.version,
    branch: (existing && existing.branch) || 'main',
    mergeMode: a.mergeMode || (existing && existing.mergeMode) || 'pr',
    intervalDays: a.intervalDays || (existing && existing.intervalDays) || 30,
    minSignals: a.minSignals || (existing && existing.minSignals) || 3,
    pruneAfterMonths: a.pruneAfterMonths || (existing && existing.pruneAfterMonths) || 3,
    lockedFiles,
    skills,
  };
  L.writeJSON(P.config, cfg);
  fs.writeFileSync(path.join(P.skillsDir, '.gitignore'), L.gitignoreFor(cfg));
  if (!L.exists(P.changelog)) fs.writeFileSync(P.changelog, '# Skill changelog\n\nNewest first. Every analyzer run adds an entry with what changed, why, and the evidence.\n');

  if (!isRepo) L.gitOrThrow(['init', '-q', '-b', cfg.branch]);
  writePrecommit();
  const committed = commitAll(existing ? 'skill-evolver: update settings' : 'skill-evolver: baseline (v0)');
  if (!L.git(['rev-parse', '--verify', 'refs/tags/v0']).ok) L.gitOrThrow(['tag', '-a', 'v0', '-m', 'skill-evolver baseline']);

  for (const d of [P.journal, P.runs, P.logs, P.backups]) L.mkdirp(d);
  const machine = L.readJSON(P.machine, {});
  L.writeJSON(P.machine, { ...machine, installedAt: machine.installedAt || new Date().toISOString(), engineVersion: pkg.version, node: process.execPath, claude: L.hasCmd('claude') || machine.claude || null });
  if (!L.exists(P.state)) L.writeJSON(P.state, { lastRun: null, lastAttempt: null, runs: [] });
  patchClaudeSettings();

  const missingLocked = lockedFiles.filter((f) => !L.exists(L.expandHome(f)));
  L.out({
    status: 'installed', engineVersion: pkg.version, committed,
    skills: Object.fromEntries(L.MODES.map((m) => [m, L.skillsByMode(cfg, m)])),
    lockedFiles, missingLockedFiles: missingLocked,
    hook: 'SessionEnd journal hook added to ' + L.fwd(settingsFile),
    next: ['github', 'schedule', 'dry run'],
  });
}

// ---------- github ----------
function github() {
  const name = opt('--name') || 'my-claude-skills';
  if (!L.hasCmd('gh')) L.fail('GitHub CLI (gh) is not installed. Install it from https://cli.github.com, then run `gh auth login`.');
  if (!L.run('gh', ['auth', 'status']).ok) L.fail('Not logged in to GitHub. Run `gh auth login` yourself in a terminal, then try again.', { status: 'needs-login' });
  if (L.git(['remote', 'get-url', 'origin']).ok) {
    const p = L.git(['push', '-u', 'origin', 'HEAD', '--tags']);
    return L.out({ status: p.ok ? 'pushed' : 'error', remote: L.git(['remote', 'get-url', 'origin']).out, error: p.ok ? undefined : p.err });
  }
  const r = L.run('gh', ['repo', 'create', name, '--private', '--source', '.', '--remote', 'origin', '--push', '--description', 'My Claude skills, improved monthly by skill-evolver']);
  if (!r.ok) L.fail(`Could not create the repo: ${r.err}`);
  L.git(['push', 'origin', '--tags']);
  const url = L.run('gh', ['repo', 'view', name, '--json', 'url', '-q', '.url']).out;
  L.out({ status: 'created', private: true, url });
}

// ---------- schedule ----------
const APP_PROMPT = 'Use the evolver skill to do the scheduled skill-evolver run (this is the automatic run, not --now).';
function scheduleOs() {
  const node = process.execPath;
  const job = script('scheduled.js');
  if (process.platform === 'win32') {
    const ps = [
      `$a = New-ScheduledTaskAction -Execute '${node}' -Argument '"${job}"' -WorkingDirectory '${P.skillsDir}'`,
      `$t = New-ScheduledTaskTrigger -Daily -At 10am`,
      `$s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2)`,
      `Register-ScheduledTask -TaskName '${MARK}' -Action $a -Trigger $t -Settings $s -Description 'skill-evolver: checks daily, runs the skill analyzer when it is due (monthly)' -Force | Out-Null`,
    ].join('; ');
    const r = L.run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { cwd: os.homedir() });
    if (!r.ok) L.fail('Could not create the Windows scheduled task: ' + r.err);
    return { scheduler: 'windows-task-scheduler', task: MARK, check: 'daily 10:00 (catches up if the PC was off)' };
  }
  const cur = L.run('crontab', ['-l'], { cwd: os.homedir() });
  const lines = (cur.ok ? cur.out.split('\n') : []).filter((l) => l && !l.includes(MARK));
  lines.push(`0 10 * * * "${node}" "${job}" # ${MARK}`);
  const tmp = path.join(os.tmpdir(), `${MARK}-cron.txt`);
  fs.writeFileSync(tmp, lines.join('\n') + '\n');
  const r = L.run('crontab', [tmp], { cwd: os.homedir() });
  fs.rmSync(tmp, { force: true });
  if (!r.ok) L.fail('Could not install the cron job: ' + r.err);
  return { scheduler: 'cron', check: 'daily 10:00' };
}
function unscheduleOs() {
  if (process.platform === 'win32') {
    L.run('powershell', ['-NoProfile', '-NonInteractive', '-Command', `Unregister-ScheduledTask -TaskName '${MARK}' -Confirm:$false -ErrorAction SilentlyContinue`], { cwd: os.homedir() });
  } else {
    const cur = L.run('crontab', ['-l'], { cwd: os.homedir() });
    if (cur.ok && cur.out.includes(MARK)) {
      const tmp = path.join(os.tmpdir(), `${MARK}-cron.txt`);
      fs.writeFileSync(tmp, cur.out.split('\n').filter((l) => !l.includes(MARK)).join('\n') + '\n');
      L.run('crontab', [tmp], { cwd: os.homedir() });
      fs.rmSync(tmp, { force: true });
    }
  }
}
function schedule() {
  const mode = opt('--mode');
  const machine = L.readJSON(P.machine, {});
  if (mode === 'os') {
    if (!machine.claude && !L.hasCmd('claude')) L.fail('The Claude Code CLI (`claude`) is not on PATH, so the OS scheduler cannot start it. Use --mode app, or install the CLI first.');
    const r = scheduleOs();
    L.writeJSON(P.machine, { ...machine, scheduler: 'os', claude: machine.claude || L.hasCmd('claude') });
    return L.out({ status: 'scheduled', ...r });
  }
  if (mode === 'app') {
    L.writeJSON(P.machine, { ...machine, scheduler: 'app' });
    return L.out({
      status: 'create-app-task',
      message: 'Create a scheduled task in the Claude app with these values (use your scheduled-task tool if you have one).',
      task: { name: 'skill-evolver monthly run', cron: '0 10 1 * *', schedule: 'monthly, the 1st at 10:00', folder: L.fwd(P.skillsDir), prompt: APP_PROMPT },
    });
  }
  L.fail('usage: schedule --mode os|app');
}

// ---------- update / uninstall ----------
function update() {
  const cfg = L.loadConfig();
  const from = cfg.engineVersion;
  copyEngine();
  installCoreSkills();
  writePrecommit();
  cfg.engineVersion = pkg.version;
  L.writeJSON(P.config, cfg);
  fs.writeFileSync(path.join(P.skillsDir, '.gitignore'), L.gitignoreFor(cfg));
  patchClaudeSettings();
  const committed = commitAll(`skill-evolver: engine ${from} → ${pkg.version}`);
  const machine = L.readJSON(P.machine, {});
  if (machine.scheduler === 'os') scheduleOs();
  L.writeJSON(P.machine, { ...machine, engineVersion: pkg.version });
  L.out({ status: 'updated', from, to: pkg.version, committed });
}

function uninstall() {
  const machine = L.readJSON(P.machine, {});
  if (L.exists(P.active)) L.fail('An analyzer run is active. Abort it first: run.js abort');
  patchClaudeSettings(true);
  unscheduleOs();
  const removed = [];
  for (const s of L.CORE_SKILLS) {
    const d = path.join(P.skillsDir, s);
    if (L.exists(path.join(d, 'SKILL.md')) && fs.readFileSync(path.join(d, 'SKILL.md'), 'utf8').includes(MARK)) { fs.rmSync(d, { recursive: true, force: true }); removed.push(s); }
  }
  const cfg = L.readJSON(P.config, null);
  if (cfg && L.exists(path.join(P.skillsDir, '.git'))) {
    for (const s of removed) delete cfg.skills[s];
    L.writeJSON(P.config, cfg);
    fs.writeFileSync(path.join(P.skillsDir, '.gitignore'), L.gitignoreFor(cfg));
    commitAll('skill-evolver: uninstalled');
  }
  fs.rmSync(path.join(P.skillsDir, '.git', 'hooks', 'pre-commit'), { force: true });
  if (flag('--purge')) fs.rmSync(P.dataDir, { recursive: true, force: true });
  L.out({
    status: 'uninstalled', removedCoreSkills: removed, purgedData: flag('--purge'),
    kept: [`${L.fwd(P.skillsDir)} (your skills and their git history)`, flag('--purge') ? null : `${L.fwd(P.dataDir)} (journal; delete it with --purge)`].filter(Boolean),
    appTask: machine.scheduler === 'app' ? 'Delete the "skill-evolver monthly run" scheduled task in the Claude app.' : undefined,
  });
}

try {
  switch (cmd) {
    case 'check': check(); break;
    case 'scan': scan(); break;
    case 'apply': apply(); break;
    case 'github': github(); break;
    case 'schedule': schedule(); break;
    case 'update': update(); break;
    case 'uninstall': uninstall(); break;
    default: console.error('usage: install.js check | scan | apply --answers <file> | github [--name <repo>] | schedule --mode os|app | update | uninstall [--purge]'); process.exit(2);
  }
} catch (e) { L.fail(e.message); }
