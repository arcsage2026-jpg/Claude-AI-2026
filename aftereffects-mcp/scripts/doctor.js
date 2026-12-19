#!/usr/bin/env node
// Checks that everything between the MCP server and After Effects is wired up.
//
//   npm run doctor

import { existsSync, readdirSync, statSync } from 'node:fs';
import { AEBridge, DEFAULT_BRIDGE_DIR } from '../src/bridge.js';
import { loadBrand } from '../src/brand.js';

const dir = process.env.AE_MCP_BRIDGE_DIR || DEFAULT_BRIDGE_DIR;
let failed = false;
const ok = (msg) => console.log(`  ok    ${msg}`);
const bad = (msg, fix) => { failed = true; console.log(`  FAIL  ${msg}${fix ? `\n        → ${fix}` : ''}`); };

console.log(`Node ${process.version}, bridge folder ${dir}\n`);

if (Number(process.versions.node.split('.')[0]) < 18) bad('Node 18 or newer is required', 'Install a current Node.js LTS');
else ok('Node version');

try {
  const brand = loadBrand();
  ok(`Brand kit "${brand.name}" (${Object.keys(brand.colors).length} colours, ${Object.keys(brand.fonts).length} fonts)`);
} catch (err) {
  bad(err.message, 'Fix the JSON in your brand file');
}

// Command files older than a few seconds mean nothing in AE is reading the folder.
if (existsSync(dir)) {
  const stale = readdirSync(dir).filter((f) => f.endsWith('.cmd.json') && Date.now() - statSync(`${dir}/${f}`).mtimeMs > 5000);
  if (stale.length) bad(`${stale.length} unanswered command file(s) in the bridge folder`, 'The panel is not reading this folder: check its "Folder" field matches the path above');
}

try {
  const r = await new AEBridge({ dir, timeoutMs: 5000 }).send('ping');
  ok(`After Effects ${r.aeVersion} answered (bridge panel v${r.bridgeVersion})`);
  ok(r.project ? `Open project: ${r.project}` : 'No saved project open (fine)');
} catch (err) {
  bad('After Effects did not answer', 'Open After Effects, then Window > AE-MCP-Bridge.jsx, and check the panel says "Listening". ' +
    'If the panel is missing, run: npm run install-panel');
}

console.log(failed ? '\nSome checks failed.' : '\nAll good. Add the server to Claude and ask it to "ping After Effects".');
process.exit(failed ? 1 : 0);
