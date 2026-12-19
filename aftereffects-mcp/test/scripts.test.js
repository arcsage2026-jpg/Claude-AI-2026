import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findAEDir, install, panelsDir } from '../scripts/install-panel.js';

test('findAEDir prefers 2026, else the newest install', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ae-root-'));
  assert.equal(findAEDir(root), null);
  mkdirSync(path.join(root, 'Adobe After Effects 2024'));
  mkdirSync(path.join(root, 'Adobe After Effects 2025'));
  mkdirSync(path.join(root, 'Adobe Photoshop 2026'));
  assert.equal(path.basename(findAEDir(root)), 'Adobe After Effects 2025');
  mkdirSync(path.join(root, 'Adobe After Effects 2026'));
  assert.equal(path.basename(findAEDir(root)), 'Adobe After Effects 2026');
  rmSync(root, { recursive: true, force: true });
});

test('install copies the panel into the platform-specific ScriptUI Panels folder', () => {
  const ae = mkdtempSync(path.join(tmpdir(), 'ae-install-'));
  for (const platform of ['darwin', 'win32']) {
    const target = install({ aeDir: ae, platform });
    assert.equal(target, path.join(panelsDir(ae, platform), 'AE-MCP-Bridge.jsx'));
    assert.ok(existsSync(target));
  }
  assert.match(panelsDir(ae, 'win32'), /Support Files[\\/]Scripts[\\/]ScriptUI Panels$/);
  assert.throws(() => install({ aeDir: path.join(ae, 'missing') }), /Folder not found/);
  rmSync(ae, { recursive: true, force: true });
});
