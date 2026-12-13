#!/usr/bin/env node
'use strict';
// collect.js: builds the analyzer's input digest (signals.md) for one run from:
//   signals.jsonl (journal hook), usage.jsonl (skill usage), journal/*.md (Claude's notes),
//   watchlist.md (observations carried over from earlier runs), and past runs' outcomes.
const fs = require('fs');
const path = require('path');
const L = require('./lib');
const { P } = L;

const MAX_DIGEST = 250 * 1024;

function readJsonl(file, sinceMs) {
  if (!L.exists(file)) return [];
  const seen = new Set();
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (new Date(o.ts).getTime() < sinceMs) continue;
    const key = o.uuid ? o.uuid + o.kind : JSON.stringify(o);
    if (seen.has(key)) continue;           // resumed sessions are logged twice
    seen.add(key);
    rows.push(o);
  }
  return rows.sort((a, b) => (a.ts < b.ts ? -1 : 1));
}

function journalNotes(sinceMs) {
  if (!L.exists(P.journal)) return [];
  const notes = [];
  for (const f of fs.readdirSync(P.journal).filter((f) => /^\d{4}-\d{2}\.md$/.test(f)).sort()) {
    for (const line of fs.readFileSync(path.join(P.journal, f), 'utf8').split('\n')) {
      const m = line.match(/^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) /);
      if (m && new Date(m[1].replace(' ', 'T') + 'Z').getTime() >= sinceMs) notes.push(line);
    }
  }
  return notes;
}

function pastRuns() {
  const st = L.readJSON(P.state, { runs: [] });
  return (st.runs || []).slice(-6);
}

const q = (t) => String(t || '').replace(/\r?\n+/g, ' ⏎ ').trim();

function collect(cfg, sinceIso, runDir) {
  const sinceMs = sinceIso ? new Date(sinceIso).getTime() : 0;
  const signals = readJsonl(P.signals, sinceMs);
  const usage = readJsonl(P.usage, sinceMs);
  const notes = journalNotes(sinceMs);
  const watch = L.exists(P.watchlist) ? fs.readFileSync(P.watchlist, 'utf8').trim() : '';

  const counts = {};
  for (const s of signals) counts[s.kind] = (counts[s.kind] || 0) + 1;
  const sessions = new Set(signals.map((s) => s.session));
  const skillUse = {};
  for (const u of usage) skillUse[u.skill] = (skillUse[u.skill] || 0) + 1;
  const evolve = L.skillsByMode(cfg, 'evolve');

  const parts = [];
  parts.push(`# Signals digest\n\nPeriod: ${sinceIso ? sinceIso.slice(0, 10) : 'beginning'} → ${L.today()}`);
  parts.push(`Sessions: ${sessions.size} · user messages: ${signals.length} · ` +
    Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(' · '));
  parts.push('Kinds ending in "?" are keyword guesses: read the message and decide yourself.');

  parts.push('\n## Skill usage this period\n');
  const allSkills = new Set([...Object.keys(skillUse), ...evolve]);
  for (const s of [...allSkills].sort()) parts.push(`- ${s} (${cfg.skills[s] || 'not managed'}): ${skillUse[s] || 0} uses`);

  const runs = pastRuns();
  if (runs.length) {
    parts.push('\n## Earlier runs (a closed/rejected run means the user did not want those changes)\n');
    for (const r of runs) parts.push(`- ${r.id}: ${r.outcome || r.status}${r.summary ? ' · ' + q(r.summary).slice(0, 200) : ''}`);
  }

  parts.push('\n## Watchlist carried over from earlier runs\n');
  parts.push(watch || '(empty)');

  parts.push('\n## Notes Claude wrote in the journal during sessions\n');
  parts.push(notes.length ? notes.join('\n') : '(none)');

  // Strong signals first, then everything else grouped by session.
  const strong = signals.filter((s) => s.kind !== 'message');
  parts.push('\n## Likely feedback (corrections, praise, rejections, interruptions)\n');
  if (!strong.length) parts.push('(none)');
  for (const s of strong) {
    parts.push(`- [${s.kind}] ${s.ts.slice(0, 10)} (${path.basename(s.cwd || '?')})${s.prev ? `\n  after Claude said: "…${q(s.prev).slice(-200)}"` : ''}\n  user: "${q(s.text)}"`);
  }

  parts.push('\n## All other user messages, by session\n');
  const bySession = new Map();
  for (const s of signals.filter((x) => x.kind === 'message')) {
    if (!bySession.has(s.session)) bySession.set(s.session, []);
    bySession.get(s.session).push(s);
  }
  let digest = parts.join('\n');
  let omitted = 0;
  for (const [sid, msgs] of bySession) {
    const block = `\n### ${msgs[0].ts.slice(0, 10)} · ${path.basename(msgs[0].cwd || '?')} · ${sid.slice(0, 8)}\n` +
      msgs.map((m) => `- "${q(m.text).slice(0, 500)}"`).join('\n');
    if (digest.length + block.length > MAX_DIGEST) { omitted += msgs.length; continue; }
    digest += block;
  }
  if (omitted) digest += `\n\n(${omitted} older/plain messages omitted to keep the digest readable.)`;

  L.mkdirp(runDir);
  const file = path.join(runDir, 'signals.md');
  fs.writeFileSync(file, digest + '\n');
  return { file, sessions: sessions.size, messages: signals.length, strong: strong.length, notes: notes.length, counts, skillUse };
}

module.exports = { collect };

if (require.main === module) {
  // Preview: node collect.js [sinceISO]  → writes runs/preview/signals.md
  const cfg = L.loadConfig();
  L.out(collect(cfg, process.argv[2] || null, path.join(P.runs, 'preview')));
}
