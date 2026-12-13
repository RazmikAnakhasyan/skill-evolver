#!/usr/bin/env node
'use strict';
// journal-hook.js: Claude Code SessionEnd hook.
// Reads the finished session's transcript and appends the user's own messages (scrubbed of secrets),
// tool rejections, interruptions and skill usage to ~/.skill-evolver. Runs locally, sends nothing anywhere.
// It must never break a session: every error is swallowed and it always exits 0.
const fs = require('fs');
const path = require('path');
const L = require('./lib');
const { P } = L;

const MAX_USER = 1200, MAX_PREV = 300;

// Wrapper blocks that are not the user's own words
const STRIP = /<(system-reminder|pasted_content[a-z0-9_-]*|local-command-std(?:out|err)|ide_[a-z_]+|user-prompt-submit-hook)\b[^>]*>[\s\S]*?<\/\1>/gi;
// Remaining tags (e.g. <command-name>) are unwrapped: their text is kept, the tag dropped.
function clean(t) { return L.scrub(String(t).replace(STRIP, '').replace(/<\/?[a-z][a-z0-9_-]*\b[^>]*>/gi, ' ').replace(/[ \t]+/g, ' ').trim()); }

const CORRECTION = /\b(no[,.!]|not (like )?(that|this)|wrong|don'?t|do not|stop|instead|why did you|i said|i asked|that'?s not|too (long|verbose|much|short)|again|revert|undo|never)\b/i;
const PRAISE = /\b(perfect|great|nice|exactly|love (it|this)|awesome|good job|well done|that'?s (it|right)|works)\b/i;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n');
}

function parseTranscript(file, sessionId, cwd) {
  const signals = [], usage = [];
  let lastAssistant = '';
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  for (const line of lines) {
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const ts = o.timestamp || new Date().toISOString();
    if (o.type === 'assistant' && o.message) {
      const c = o.message.content;
      const t = textOf(c); if (t.trim()) lastAssistant = t;
      if (Array.isArray(c)) for (const p of c) {
        if (p.type === 'tool_use' && p.name === 'Skill' && p.input && p.input.skill) usage.push({ ts, session: sessionId, skill: p.input.skill, how: 'auto' });
      }
      continue;
    }
    // Messages the user sent while Claude was mid-task are stored as queued_command attachments
    const att = o.type === 'attachment' && o.attachment;
    if (att && att.type === 'queued_command' && typeof att.prompt === 'string' && (!att.origin || att.origin.kind === 'human') && !o.isSidechain) {
      const text = clean(att.prompt);
      if (text) signals.push({ ts, session: sessionId, uuid: o.uuid, cwd, kind: CORRECTION.test(text) ? 'correction?' : 'message', midTask: true, text: text.slice(0, MAX_USER), prev: clean(lastAssistant).slice(-MAX_PREV) });
      continue;
    }
    if (o.type !== 'user' || !o.message || o.isSidechain) continue;
    if (o.invokedSkill) {
      if (o.sourceToolUseID) continue; // already counted from the assistant's Skill tool call
      const name = typeof o.invokedSkill === 'string' ? o.invokedSkill : (o.invokedSkill.name || o.invokedSkill.skill);
      if (name) usage.push({ ts, session: sessionId, skill: String(name), how: 'slash' });
      continue;
    }
    if (o.isMeta) continue;
    const c = o.message.content;
    // Tool results: only keep rejections (user said no to an action)
    if (Array.isArray(c) && c.some((p) => p.type === 'tool_result')) {
      for (const p of c) {
        if (p.type !== 'tool_result') continue;
        const t = textOf(p.content) || (typeof p.content === 'string' ? p.content : '');
        if (/^\s*(your questions have been answered|user has answered)/i.test(t)) {
          // Answers to Claude's multiple-choice questions show what the user chose
          const ans = t.replace(/^[\s\S]*?questions have been answered:\s*/i, '').replace(/You can now continue[\s\S]*$/i, '');
          signals.push({ ts, session: sessionId, uuid: o.uuid, cwd, kind: 'answer', text: clean(ans).slice(0, MAX_USER), prev: '' });
          continue;
        }
        if (/^\s*(the user doesn'?t want to proceed|user rejected|the tool use was rejected)/i.test(t)) {
          const reason = (t.split(/the user said:|reason:/i)[1] || '').trim();
          signals.push({ ts, session: sessionId, uuid: o.uuid, cwd, kind: 'rejection', text: clean(reason).slice(0, MAX_USER), prev: clean(lastAssistant).slice(-MAX_PREV) });
        }
      }
      continue;
    }
    let text = clean(textOf(c));
    if (!text) continue;
    let kind = 'message';
    if (/^\[Request interrupted by user/.test(text)) { kind = 'interrupt'; text = text.replace(/^\[Request interrupted by user[^\]]*\]\s*/, ''); }
    else if (CORRECTION.test(text)) kind = 'correction?';
    else if (PRAISE.test(text) && text.length < 200) kind = 'praise?';
    signals.push({ ts, session: sessionId, uuid: o.uuid, cwd, kind, text: text.slice(0, MAX_USER), prev: clean(lastAssistant).slice(-MAX_PREV) });
  }
  return { signals, usage };
}

function main(input) {
  const ev = JSON.parse(input || '{}');
  const file = ev.transcript_path;
  if (!file || !L.exists(file)) return;
  const cwd = ev.cwd || '';
  // Don't learn from the analyzer's own runs
  if (cwd && path.resolve(cwd) === path.resolve(P.skillsDir)) return;
  const { signals, usage } = parseTranscript(file, ev.session_id || path.basename(file, '.jsonl'), cwd);
  L.mkdirp(P.dataDir);
  if (signals.length) fs.appendFileSync(P.signals, signals.map((s) => JSON.stringify(s)).join('\n') + '\n');
  if (usage.length) fs.appendFileSync(P.usage, usage.map((s) => JSON.stringify(s)).join('\n') + '\n');
}

module.exports = { parseTranscript };

if (require.main === module) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { buf += d; });
  process.stdin.on('end', () => {
    try { main(buf); } catch (e) {
      try { L.mkdirp(P.logs); fs.appendFileSync(path.join(P.logs, 'hook-errors.log'), `${new Date().toISOString()} ${e.stack}\n`); } catch { /* ignore */ }
    }
    process.exit(0);
  });
}
