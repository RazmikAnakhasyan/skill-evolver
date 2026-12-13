#!/usr/bin/env node
'use strict';
// note.js: append one observation to this month's journal.
//   node note.js <like|dislike|preference|workflow|other> "<what you noticed>"
const fs = require('fs');
const path = require('path');
const L = require('./lib');

const KINDS = ['like', 'dislike', 'preference', 'workflow', 'other'];
const [kindArg, ...rest] = process.argv.slice(2);
const kind = KINDS.includes(kindArg) ? kindArg : 'other';
const text = L.scrub((KINDS.includes(kindArg) ? rest : [kindArg, ...rest]).join(' ')).replace(/\s+/g, ' ').trim();
if (!text) { console.error(`usage: note.js <${KINDS.join('|')}> "<observation>"`); process.exit(2); }

const file = path.join(L.P.journal, `${L.monthId()}.md`);
L.mkdirp(L.P.journal);
if (!L.exists(file)) fs.writeFileSync(file, `# Journal ${L.monthId()}\n\n`);
const project = path.basename(process.cwd());
fs.appendFileSync(file, `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} [${kind}] (${project}) ${text.slice(0, 600)}\n`);
console.log(`noted (${kind})`);
