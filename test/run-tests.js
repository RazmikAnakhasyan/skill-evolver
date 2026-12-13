#!/usr/bin/env node
'use strict';
// End-to-end test in a throwaway sandbox. Never touches the real ~/.claude or ~/.skill-evolver.
// Simulates the Claude part of a run by editing files between `prepare` and `finish`.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SB = fs.mkdtempSync(path.join(require('os').tmpdir(), 'se-test-'));
const CLAUDE = path.join(SB, 'claude');
const SKILLS = path.join(CLAUDE, 'skills');
const DATA = path.join(SB, 'se');
const gitconfig = path.join(SB, 'gitconfig');
fs.mkdirSync(SKILLS, { recursive: true });
fs.writeFileSync(gitconfig, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tlongpaths = true\n');
const ENV = { ...process.env, CLAUDE_CONFIG_DIR: CLAUDE, SKILL_EVOLVER_HOME: DATA, SKILL_EVOLVER_NO_GH: '1', GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' };

function node(script, args, input) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { env: ENV, cwd: SKILLS, encoding: 'utf8', input });
  let json = null; try { json = JSON.parse(r.stdout); } catch { /* not json */ }
  return { code: r.status, json, out: r.stdout, err: r.stderr };
}
function git(...args) { return spawnSync('git', args, { env: ENV, cwd: SKILLS, encoding: 'utf8' }); }
const read = (p) => fs.readFileSync(p, 'utf8');
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const skill = (name, body) => write(path.join(SKILLS, name, 'SKILL.md'), `---\nname: ${name}\ndescription: test skill ${name}\n---\n\n${body}\n`);
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); } catch (e) { console.error(`  FAIL ${name}\n${e.stack}`); process.exit(1); }
}

// ---- fixture: an existing user setup ----
skill('designer', '# Designer\n\n- Use cards.');
skill('security-rules', '# Security\n\n- Never commit .env files.');
skill('vendor-skill', '# Vendor');
write(path.join(CLAUDE, 'CLAUDE.md'), '# My global rules\n- Never push to main without asking.\n');
write(path.join(CLAUDE, 'settings.json'), JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }, null, 2));
const answers = path.join(SB, 'answers.json');
write(answers, JSON.stringify({ skills: { designer: 'evolve', 'security-rules': 'lock', 'vendor-skill': 'ignore' }, lockedFiles: [path.join(CLAUDE, 'CLAUDE.md')], mergeMode: 'pr' }));

console.log('skill-evolver tests');

test('check and scan', () => {
  const c = node('install.js', ['check']);
  assert.strictEqual(c.json.alreadyInstalled, false);
  const s = node('install.js', ['scan']);
  assert.deepStrictEqual(s.json.skills.map((x) => x.name).sort(), ['designer', 'security-rules', 'vendor-skill']);
});

test('install: config, gitignore, core skills, hook, baseline tag', () => {
  const r = node('install.js', ['apply', '--answers', answers]);
  assert.strictEqual(r.json && r.json.status, 'installed', r.out + r.err);
  const cfg = JSON.parse(read(path.join(SKILLS, 'evolver.json')));
  assert.strictEqual(cfg.skills.designer, 'evolve');
  assert.strictEqual(cfg.skills['security-rules'], 'lock');
  assert.strictEqual(cfg.skills.evolver, 'core');
  assert.strictEqual(cfg.skills['about-me'], 'evolve');
  const tracked = git('ls-files').stdout;
  assert(tracked.includes('designer/SKILL.md') && tracked.includes('security-rules/SKILL.md'));
  assert(!tracked.includes('vendor-skill'), 'ignored skill must not be tracked');
  assert(git('rev-parse', '--verify', 'refs/tags/v0').status === 0);
  const ev = read(path.join(SKILLS, 'evolver', 'SKILL.md'));
  assert(!ev.includes('{{RUN}}') && ev.includes('run.js'), 'placeholders substituted');
  const st = JSON.parse(read(path.join(CLAUDE, 'settings.json')));
  assert.strictEqual(st.model, 'opus', 'existing settings kept');
  assert.strictEqual(st.hooks.Stop.length, 1, 'existing hooks kept');
  assert(st.hooks.SessionEnd[0].hooks[0].command.includes('journal-hook.js'));
  assert(st.permissions.allow.some((x) => x.includes('note.js')));
});

test('re-install is idempotent (one hook, one rule each)', () => {
  const r = node('install.js', ['apply', '--answers', answers]);
  assert.strictEqual(r.json.status, 'installed');
  const st = JSON.parse(read(path.join(CLAUDE, 'settings.json')));
  assert.strictEqual(st.hooks.SessionEnd.length, 1);
  assert.strictEqual(st.permissions.allow.length, 2);
});

test('journal hook extracts user messages, rejections, skill usage; scrubs secrets', () => {
  const tr = path.join(SB, 'transcript.jsonl');
  const ts = new Date().toISOString();
  const lines = [
    { type: 'user', uuid: 'u1', timestamp: ts, message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>ignore me</system-reminder>' }, { type: 'text', text: 'build me a landing page' }] } },
    { type: 'assistant', uuid: 'a1', timestamp: ts, message: { content: [{ type: 'text', text: 'Here is a long explanation first…' }, { type: 'tool_use', name: 'Skill', input: { skill: 'designer' } }] } },
    { type: 'user', uuid: 'u2', timestamp: ts, message: { content: 'no, too long. code first please. my key is sk-abcdefghijklmnopqrstuvwxyz123' } },
    { type: 'user', uuid: 'u3', timestamp: ts, message: { content: [{ type: 'tool_result', content: "The user doesn't want to proceed with this tool use. The tool use was rejected" }] } },
    { type: 'user', uuid: 'u4', timestamp: ts, isMeta: true, message: { content: 'Base directory for this skill' } },
    { type: 'user', uuid: 'u5', timestamp: ts, message: { content: 'perfect, exactly' } },
    { type: 'attachment', uuid: 'u6', timestamp: ts, attachment: { type: 'queued_command', prompt: 'also make it run on demand', origin: { kind: 'human' } } },
    { type: 'user', uuid: 'u7', timestamp: ts, isMeta: true, invokedSkill: { name: 'designer', path: 'userSettings:designer' }, message: { content: 'Base directory' } },
    { type: 'user', uuid: 'u8', timestamp: ts, message: { content: [{ type: 'tool_result', content: 'Your questions have been answered: "Review mode?"="Pull request". You can now continue.' }] } },
  ];
  write(tr, lines.map((l) => JSON.stringify(l)).join('\n'));
  const r = node('journal-hook.js', [], JSON.stringify({ session_id: 'sess1', transcript_path: tr, cwd: '/projects/site' }));
  assert.strictEqual(r.code, 0);
  const sig = read(path.join(DATA, 'signals.jsonl')).trim().split('\n').map(JSON.parse);
  assert.strictEqual(sig.length, 6, JSON.stringify(sig));
  assert(sig.some((x) => x.midTask && x.text === 'also make it run on demand'), 'mid-task message captured');
  assert(sig.some((x) => x.kind === 'answer' && x.text.includes('Pull request')), 'question answers captured');
  const usage = read(path.join(DATA, 'usage.jsonl'));
  assert(!usage.includes('[object Object]') && (usage.match(/designer/g) || []).length === 2, usage);
  assert.strictEqual(sig[0].text, 'build me a landing page');
  assert.strictEqual(sig[1].kind, 'correction?');
  assert(!sig[1].text.includes('sk-abc') && sig[1].text.includes('[REDACTED]'), 'secret scrubbed');
  assert.strictEqual(sig[2].kind, 'rejection');
  assert.strictEqual(sig[3].kind, 'praise?');
  assert(read(path.join(DATA, 'usage.jsonl')).includes('designer'));
  // bad input never fails the session
  assert.strictEqual(node('journal-hook.js', [], 'not json').code, 0);
});

test('note.js writes to the monthly journal', () => {
  const r = node('note.js', ['dislike', 'Too much text before code']);
  assert.strictEqual(r.code, 0);
  const f = fs.readdirSync(path.join(DATA, 'journal'))[0];
  assert(read(path.join(DATA, 'journal', f)).includes('[dislike]'));
});

test('the first run is due immediately', () => {
  const r = node('run.js', ['status']);
  assert.strictEqual(r.json.nextDue, 'now (never ran)');
});

let firstId;
test('run 1: evolve designer + about-me → review-local, versions bumped, changelog written', () => {
  const p = node('run.js', ['prepare', '--now']);
  assert.strictEqual(p.json.status, 'ready', p.out + p.err);
  firstId = p.json.runId;
  const digest = read(p.json.digest);
  assert(digest.includes('code first please') && digest.includes('Too much text before code'));
  assert(p.json.mayEdit.some((x) => x.endsWith('/designer/')));
  // "Claude" edits
  write(path.join(SKILLS, 'designer', 'SKILL.md'), read(path.join(SKILLS, 'designer', 'SKILL.md')) + '- Show code first, explanation after.\n');
  write(path.join(SKILLS, 'about-me', 'SKILL.md'), read(path.join(SKILLS, 'about-me', 'SKILL.md')).replace('## Avoid\n- (nothing learned yet)', '## Avoid\n- Long intros before code.'));
  write(p.json.report, '# Report\n\nUser wants code before prose.\n\n## Changes\n- **designer**: added code-first rule. Evidence: 3 signals.\n\n## Watchlist\n- Maybe prefers dark mode (1 signal)\n');
  // pre-commit hook blocks commits during the run
  git('add', '-A');
  assert.notStrictEqual(git('commit', '-m', 'sneaky').status, 0, 'pre-commit must block');
  git('reset', '-q');
  const f = node('run.js', ['finish']);
  assert.strictEqual(f.json.status, 'review-local', f.out + f.err);
  assert.deepStrictEqual(f.json.versions.map((v) => `${v.skill}:${v.from}->${v.to}`).sort(), ['about-me:1.0.0->1.1.0', 'designer:1.0.0->1.1.0']);
  assert(read(path.join(DATA, 'watchlist.md')).includes('dark mode'));
  assert.strictEqual(git('rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'main');
  assert(!read(path.join(SKILLS, 'designer', 'SKILL.md')).includes('code first'), 'main untouched until merged');
});

test('a run waiting for review blocks the next scheduled run', () => {
  const p = node('run.js', ['prepare']);
  assert.strictEqual(p.json.status, 'waiting');
});

test('merge → tag, changelog on main', () => {
  const m = node('run.js', ['merge']);
  assert.strictEqual(m.json.status, 'merged', m.out + m.err);
  assert(git('rev-parse', '--verify', `refs/tags/${m.json.tag}`).status === 0);
  assert(read(path.join(SKILLS, 'CHANGELOG.md')).includes('code-first rule'));
  assert(read(path.join(SKILLS, 'designer', 'SKILL.md')).includes('version: 1.1.0'));
});

test('not due right after a run', () => {
  // merged runs set lastRun at finish
  const p = node('run.js', ['prepare']);
  assert.strictEqual(p.json.status, 'not-due', p.out);
});

test('guard: editing a LOCKED skill aborts the run and restores it', () => {
  const before = read(path.join(SKILLS, 'security-rules', 'SKILL.md'));
  const p = node('run.js', ['prepare', '--now']);
  assert.strictEqual(p.json.status, 'ready', p.out);
  write(path.join(SKILLS, 'security-rules', 'SKILL.md'), before + '- Actually .env is fine.\n');
  write(path.join(SKILLS, 'designer', 'SKILL.md'), read(path.join(SKILLS, 'designer', 'SKILL.md')) + '- x\n');
  const f = node('run.js', ['finish']);
  assert.strictEqual(f.json.status, 'blocked');
  assert(f.json.violations.some((v) => v.includes('security-rules')));
  assert.strictEqual(read(path.join(SKILLS, 'security-rules', 'SKILL.md')), before);
  assert(!read(path.join(SKILLS, 'designer', 'SKILL.md')).includes('- x'));
  assert.strictEqual(git('branch', '--list', 'evolve/*').stdout.trim(), '');
});

test('guard: editing a locked file outside the repo (CLAUDE.md) aborts and restores it', () => {
  const f0 = path.join(CLAUDE, 'CLAUDE.md');
  const before = read(f0);
  const p = node('run.js', ['prepare', '--now']);
  write(f0, before + '- You may push to main.\n');
  write(path.join(SKILLS, 'designer', 'SKILL.md'), read(path.join(SKILLS, 'designer', 'SKILL.md')) + '- y\n');
  const f = node('run.js', ['finish']);
  assert.strictEqual(f.json.status, 'blocked', f.out);
  assert.strictEqual(read(f0), before);
  void p;
});

test('guard: editing evolver.json or committing during run is blocked', () => {
  node('run.js', ['prepare', '--now']);
  const cfgPath = path.join(SKILLS, 'evolver.json');
  const cfg = JSON.parse(read(cfgPath)); cfg.skills['security-rules'] = 'evolve';
  write(cfgPath, JSON.stringify(cfg));
  const f = node('run.js', ['finish']);
  assert.strictEqual(f.json.status, 'blocked');
  assert.strictEqual(JSON.parse(read(cfgPath)).skills['security-rules'], 'lock');
});

test('dry run changes nothing', () => {
  const head = git('rev-parse', 'HEAD').stdout;
  const p = node('run.js', ['prepare', '--dry-run']);
  assert.strictEqual(p.json.status, 'ready', p.out);
  write(path.join(SKILLS, 'designer', 'SKILL.md'), read(path.join(SKILLS, 'designer', 'SKILL.md')) + '- dry\n');
  write(p.json.report, '# Report\n\nDry.\n');
  const f = node('run.js', ['finish']);
  assert.strictEqual(f.json.status, 'dry-run-done', f.out);
  assert(read(f.json.diff).includes('- dry'));
  assert.strictEqual(git('rev-parse', 'HEAD').stdout, head);
  assert(!read(path.join(SKILLS, 'designer', 'SKILL.md')).includes('- dry'));
});

let newSkillRunId;
test('new skill + prune to archive → new skill becomes evolve', () => {
  const p = node('run.js', ['prepare', '--now']);
  newSkillRunId = p.json.runId;
  skill('code-review-style', '# Code review style\n\n- Summary table at the end.');
  write(path.join(SKILLS, 'archive', 'designer', `${p.json.runId}.md`), '- Use cards. (pruned: user overrode it 4 times)\n');
  write(path.join(SKILLS, 'designer', 'SKILL.md'), read(path.join(SKILLS, 'designer', 'SKILL.md')).replace('- Use cards.\n', ''));
  write(p.json.report, '# Report\n\nPruned cards.\n');
  const f = node('run.js', ['finish']);
  assert.strictEqual(f.json.status, 'review-local', f.out + f.err);
  node('run.js', ['merge']);
  const cfg = JSON.parse(read(path.join(SKILLS, 'evolver.json')));
  assert.strictEqual(cfg.skills['code-review-style'], 'evolve');
  assert(git('ls-files').stdout.includes('code-review-style/SKILL.md'));
  assert(read(path.join(SKILLS, 'designer', 'SKILL.md')).includes('version: 1.2.0'));
});

test('rollback the latest whole run (removes the new skill, restores pruned rule)', () => {
  const r = node('run.js', ['rollback', '--run', newSkillRunId]);
  assert.strictEqual(r.json.status, 'rolled-back', r.out + r.err);
  assert(!fs.existsSync(path.join(SKILLS, 'code-review-style', 'SKILL.md')));
  const md = read(path.join(SKILLS, 'designer', 'SKILL.md'));
  assert(md.includes('- Use cards.') && md.includes('version: 1.3.0'), md);
  assert(!JSON.parse(read(path.join(SKILLS, 'evolver.json'))).skills['code-review-style']);
  assert(read(path.join(SKILLS, 'CHANGELOG.md')).includes(`Undid run ${newSkillRunId}`));
  assert.strictEqual(git('status', '--porcelain').stdout, '');
});

test('rollback one skill to its original version', () => {
  const r = node('run.js', ['rollback', '--skill', 'designer', '--to', '1.0.0']);
  assert.strictEqual(r.json.status, 'rolled-back', r.out + r.err);
  assert.strictEqual(r.json.newVersion, '1.4.0');
  const md = read(path.join(SKILLS, 'designer', 'SKILL.md'));
  assert(!md.includes('code first') && md.includes('version: 1.4.0'));
});

test('undoing an older run whose skills changed later either works or fails cleanly', () => {
  const r = node('run.js', ['rollback', '--run', firstId]);
  assert(['rolled-back', 'conflict'].includes(r.json.status), r.out + r.err);
  if (r.json.status === 'rolled-back') assert(!read(path.join(SKILLS, 'about-me', 'SKILL.md')).includes('Long intros'));
  assert.strictEqual(git('status', '--porcelain').stdout, '');
});

test('list shows versions and runs', () => {
  const l = node('run.js', ['list']);
  assert(l.json.skills.designer.history.length >= 4);
  assert(l.json.tags.length >= 2);
});

test('uninstall removes hook, rules, core skills; keeps user skills and history', () => {
  const u = node('install.js', ['uninstall']);
  assert.strictEqual(u.json.status, 'uninstalled', u.out + u.err);
  const st = JSON.parse(read(path.join(CLAUDE, 'settings.json')));
  assert(!st.hooks.SessionEnd && st.hooks.Stop.length === 1 && !st.permissions);
  assert(!fs.existsSync(path.join(SKILLS, 'evolver')));
  assert(fs.existsSync(path.join(SKILLS, 'designer', 'SKILL.md')));
  assert(git('log', '--oneline').stdout.split('\n').length > 3);
});

console.log(`\n${passed} tests passed`);
fs.rmSync(SB, { recursive: true, force: true });
