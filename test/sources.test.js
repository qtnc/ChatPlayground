// Guard: source files must not contain invisible special characters
// (BOM, line/paragraph separators, zero-width spaces). Generated code has
// produced them where escape sequences were intended; use escapes instead.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['server', 'mock', 'test', 'tools', 'public', 'locales'];
const FORBIDDEN = [0xFEFF, 0x2028, 0x2029, 0x200B, 0x200C, 0x200D, 0x2060].map((c) => String.fromCharCode(c));

function* sourceFiles(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(full);
    else if (/\.(js|json|css|html)$/.test(entry.name) && !entry.name.endsWith('.local.json')) yield full;
  }
}

test('no invisible special characters in source files', () => {
  const offenders = [];
  for (const dir of DIRS) {
    for (const file of sourceFiles(path.join(ROOT, dir))) {
      const text = fs.readFileSync(file, 'utf8');
      text.split('\n').forEach((line, i) => {
        for (const ch of FORBIDDEN) {
          if (line.includes(ch)) offenders.push(`${path.relative(ROOT, file)}:${i + 1} U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
        }
      });
    }
  }
  assert.deepEqual(offenders, []);
});
