#!/usr/bin/env node
// Copies AE-MCP-Bridge.jsx into After Effects' ScriptUI Panels folder.
//
//   npm run install-panel                      # finds After Effects 2026 (or the newest installed)
//   npm run install-panel -- --ae-dir "<path>" # a specific install folder

import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PANEL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ae-panel', 'AE-MCP-Bridge.jsx');

const ROOTS = {
  darwin: '/Applications',
  win32: path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Adobe'),
};

// Inside an install folder, panels live under Scripts/ (macOS) or Support Files/Scripts/ (Windows).
export function panelsDir(aeDir, platform = process.platform) {
  const scripts = platform === 'win32' ? path.join(aeDir, 'Support Files', 'Scripts') : path.join(aeDir, 'Scripts');
  return path.join(scripts, 'ScriptUI Panels');
}

// Prefers After Effects 2026, otherwise the highest-numbered install found.
export function findAEDir(root, preferred = '2026') {
  if (!root || !existsSync(root)) return null;
  const installs = readdirSync(root).filter((d) => /^Adobe After Effects( CC)? \d{4}/.test(d)).sort();
  const pick = installs.find((d) => d.endsWith(preferred)) || installs.at(-1);
  return pick ? path.join(root, pick) : null;
}

export function install({ aeDir, platform = process.platform } = {}) {
  const dir = aeDir || findAEDir(ROOTS[platform]);
  if (!dir) {
    throw new Error(
      `Couldn't find After Effects under ${ROOTS[platform] || '(unsupported platform)'}. ` +
        'Pass the install folder: npm run install-panel -- --ae-dir "<path to Adobe After Effects 2026>"',
    );
  }
  if (!existsSync(dir)) throw new Error(`Folder not found: ${dir}`);
  const dest = panelsDir(dir, platform);
  try {
    mkdirSync(dest, { recursive: true });
    copyFileSync(PANEL, path.join(dest, path.basename(PANEL)));
  } catch (err) {
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      throw new Error(
        `No permission to write to ${dest}. ` +
          (platform === 'win32' ? 'Run the terminal as Administrator and try again.' : 'Run it with sudo: sudo npm run install-panel'),
      );
    }
    throw err;
  }
  return path.join(dest, path.basename(PANEL));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const i = process.argv.indexOf('--ae-dir');
  try {
    const target = install({ aeDir: i > -1 ? process.argv[i + 1] : undefined });
    console.log(`Installed ${target}

Next, in After Effects:
  1. Settings > Scripting & Expressions > tick "Allow Scripts to Write Files and Access Network"
  2. Restart After Effects
  3. Window > AE-MCP-Bridge.jsx
Then run: npm run doctor`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
