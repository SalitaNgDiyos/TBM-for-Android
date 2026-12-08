// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.resolve('src');
const distDir = path.resolve('dist');
fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });
for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
  const s = path.join(srcDir, entry.name);
  const d = path.join(distDir, entry.name);
  if (entry.isFile()) fs.copyFileSync(s, d);
}
console.log('Built frontend -> dist/');
