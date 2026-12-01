// Workspace storage and file tools (step 25): name rules and confinement,
// limits, versions, each tool and its errors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createWorkspace, nameProblem, fileKind, toWorkspaceName, fileVersion, WorkspaceError, DEFAULT_WORKSPACE,
} from '../server/workspace.js';
import {
  createToolRunner, toolDefinitions, toolNames, workspacePrompt, globToRegExp, notRunResult, dateTimeInfo,
} from '../server/tools.js';
import { tempStorage } from './helpers.js';

const WS = DEFAULT_WORKSPACE;
const NL = String.fromCharCode(10);
const E_ACUTE = String.fromCharCode(0xe9);
const E_COMBINING = `e${String.fromCharCode(0x301)}`;

async function setup(config = {}) {
  const { storage, dataDir } = await tempStorage();
  const changes = [];
  const workspace = createWorkspace({ storage, config, onChange: (c) => changes.push(c) });
  const tools = createToolRunner({ workspace, config });
  const call = (name, args, access = 'write') => tools.run({ id: 'x', type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) } }, { access });
  const json = async (name, args, access) => {
    const r = await call(name, args, access);
    assert.equal(r.error, false, r.content);
    return { ...r, data: JSON.parse(r.content) };
  };
  return { storage, dataDir, workspace, changes, call, json };
}

test('names: flat, any extension, no traversal, forbidden characters or reserved names', () => {
  for (const ok of ['notes.md', 'Mes notes 2026.md', `r${E_ACUTE}sum${E_ACUTE}.txt`, 'data_v2.json', 'photo.JPG', 'plan.v2.md', 'logo.svg', 'son.wav',
    'notes', 'run.exe', "Rapport d'ete (1) #2 & co.docx", 'a+b,c;d=e[1].txt']) {
    assert.equal(nameProblem(ok), null, ok);
  }
  const bad = {
    '': 'empty', 'a/b.md': 'characters', 'a\\b.md': 'characters', '../x.md': 'characters', '..md': 'dots', '.hidden.md': 'dots',
    'x..md': 'dots', 'a.': 'dots', 'a<b.md': 'characters', 'a|b.md': 'characters', 'a?.md': 'characters', 'a*.md': 'characters', 'a"b.md': 'characters', 'con.md': 'reserved', 'LPT1.txt': 'reserved',
    ' a.md': 'spaces', 'a:b.md': 'characters', [`a${String.fromCharCode(7)}.md`]: 'characters', [`${'x'.repeat(148)}.md`]: 'too_long',
  };
  for (const [name, problem] of Object.entries(bad)) assert.equal(nameProblem(name), problem, JSON.stringify(name));
  assert.equal(fileKind('a.md'), 'text');
  assert.equal(fileKind('a.svg'), 'text', 'SVG is text');
  assert.equal(fileKind('a.png'), 'image');
  assert.equal(fileKind('a.mp3'), 'audio');
  assert.equal(fileKind('a.pdf'), 'pdf');
  assert.equal(fileKind('a.mp4'), 'video');
  assert.equal(fileKind('a.exe'), 'other');
  assert.equal(fileKind('Makefile'), 'other');
});

test('toWorkspaceName makes a valid name from any uploaded name', () => {
  const cases = {
    'notes.md': 'notes.md', 'C:\\Users\\me\\a b.txt': 'a b.txt', '../x.md': 'x.md', '.env': 'env', 'a:b?.txt': 'a_b_.txt',
    'con.txt': '_con.txt', '  ... ': 'file', '': 'file', 'x...y.md': 'x.y.md', 'end. ': 'end',
  };
  for (const [from, to] of Object.entries(cases)) assert.equal(toWorkspaceName(from), to, JSON.stringify(from));
  const long = toWorkspaceName(`${'y'.repeat(300)}.pdf`);
  assert.equal(long.length, 150);
  assert.ok(long.endsWith('y.pdf'));
  assert.equal(toWorkspaceName(`a${String.fromCharCode(7)}b.md`), 'a_b.md');
});

test('files of unknown type: text tools work when the content is text', async () => {
  const { workspace, storage } = await setup();
  await workspace.write(WS, 'main.rs', 'fn main() {}');
  assert.equal((await workspace.readText(WS, 'main.rs')).text, 'fn main() {}');
  await workspace.append(WS, 'main.rs', ' // end');
  await workspace.edit(WS, 'main.rs', 'main', 'start');
  assert.equal((await workspace.readText(WS, 'main.rs')).text, 'fn start() {} // end');
  await storage.writeWorkspaceFile(WS, 'blob.bin', Buffer.from([0, 1, 2, 0xff]));
  await assert.rejects(workspace.readText(WS, 'blob.bin'), (e) => e.code === 'binary' && e.params.kind === 'other');
  await assert.rejects(workspace.append(WS, 'blob.bin', 'x'), (e) => e.code === 'binary');
  await assert.rejects(workspace.write(WS, 'x.mp4', 'text'), (e) => e.code === 'binary' && e.params.kind === 'video');
  assert.equal((await workspace.write(WS, 'blob.bin', Buffer.from([1, 2]))).created, false, 'binary replaced');
});

test('storage confines names to the workspace directory', async () => {
  const { storage } = await tempStorage();
  await assert.rejects(storage.writeWorkspaceFile(WS, '../escape.md', Buffer.from('x')), /Invalid workspace file name/);
  await assert.rejects(storage.getWorkspaceFile(WS, '..'), /Invalid workspace file name/);
  await assert.rejects(storage.listWorkspaceFiles('../x'), /Invalid workspace id/);
});

test('write, read, versions, case-insensitive lookup, change notifications', async () => {
  const { workspace, changes, dataDir } = await setup();
  const w = await workspace.write(WS, 'Notes.md', `# Notes${NL}`);
  assert.deepEqual({ ...w, version: undefined }, { name: 'Notes.md', size: 8, created: true, version: undefined });
  assert.equal(w.version, fileVersion(Buffer.from(`# Notes${NL}`)));
  assert.ok(fs.existsSync(path.join(dataDir, 'workspace', 'default', 'Notes.md')));
  const again = await workspace.write(WS, 'notes.MD', 'replaced');
  assert.equal(again.name, 'Notes.md', 'existing file keeps its stored name');
  assert.equal(again.created, false);
  const read = await workspace.readText(WS, 'NOTES.md');
  assert.equal(read.text, 'replaced');
  assert.notEqual(read.version, w.version);
  await assert.rejects(workspace.write(WS, 'Notes.md', 'x', { ifVersion: w.version }), (e) => e.code === 'version_conflict');
  assert.equal((await workspace.write(WS, 'Notes.md', 'y', { ifVersion: read.version })).created, false);
  // Combining accent and precomposed form are the same name (NFC).
  await workspace.write(WS, `caf${E_COMBINING}.md`, 'a');
  assert.equal((await workspace.write(WS, `caf${E_ACUTE}.md`, 'b')).created, false);
  assert.deepEqual(changes.map((c) => c.action), ['write', 'write', 'write', 'write', 'write']);
  assert.deepEqual((await workspace.list(WS)).map((f) => f.name), [`caf${E_ACUTE}.md`, 'Notes.md']);
});

test('limits: file count, file size, total size', async () => {
  const { workspace } = await setup({ maxWorkspaceFiles: 2, maxWorkspaceFileSize: 10, maxWorkspaceSize: 15 });
  await workspace.write(WS, 'a.md', '1234567890');
  await assert.rejects(workspace.write(WS, 'b.md', '12345678901'), (e) => e.code === 'too_large');
  await assert.rejects(workspace.write(WS, 'b.md', '123456'), (e) => e.code === 'workspace_full');
  await workspace.write(WS, 'b.md', '12345');
  await assert.rejects(workspace.write(WS, 'c.md', '1'), (e) => e.code === 'too_many_files');
  await assert.rejects(workspace.append(WS, 'b.md', '1'), (e) => e.code === 'workspace_full');
  await workspace.write(WS, 'a.md', '1', {});
  assert.equal((await workspace.append(WS, 'b.md', '12345')).size, 10);
  assert.deepEqual(await workspace.usage(WS), { files: 2, size: 11, maxFiles: 2, maxSize: 15, maxFileSize: 10 });
});

test('edit: unique exact match, replace_all, errors', async () => {
  const { workspace } = await setup();
  await workspace.write(WS, 'p.md', 'one two two three');
  await assert.rejects(workspace.edit(WS, 'p.md', 'two', '2'), (e) => e.code === 'not_unique' && e.params.count === 2);
  await assert.rejects(workspace.edit(WS, 'p.md', 'four', '4'), (e) => e.code === 'text_not_found');
  await assert.rejects(workspace.edit(WS, 'p.md', '', '4'), (e) => e.code === 'empty_old_text');
  assert.equal((await workspace.edit(WS, 'p.md', 'two', '$&2', { replaceAll: true })).replacements, 2);
  assert.equal((await workspace.readText(WS, 'p.md')).text, 'one $&2 $&2 three', 'replacement text taken literally');
  assert.equal((await workspace.edit(WS, 'p.md', 'one', '$1')).replacements, 1);
  assert.equal((await workspace.readText(WS, 'p.md')).text, '$1 $&2 $&2 three');
});

test('rename and delete: any kind, case-only rename, conflicts', async () => {
  const { workspace, storage, changes } = await setup();
  await workspace.write(WS, 'a.md', 'A');
  await workspace.write(WS, 'b.md', 'B');
  await storage.writeWorkspaceFile(WS, 'photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await assert.rejects(workspace.rename(WS, 'a.md', 'B.md'), (e) => e.code === 'exists');
  await workspace.rename(WS, 'b.md', 'b.txt');
  await workspace.rename(WS, 'b.txt', 'b.md');
  assert.deepEqual(await workspace.rename(WS, 'a.md', 'A.md'), { name: 'a.md', newName: 'A.md' });
  assert.deepEqual((await workspace.list(WS)).map((f) => f.name), ['A.md', 'b.md', 'photo.png']);
  await workspace.rename(WS, 'photo.png', 'image.png');
  assert.deepEqual(await workspace.remove(WS, 'IMAGE.png'), { name: 'image.png' });
  await assert.rejects(workspace.remove(WS, 'image.png'), (e) => e.code === 'not_found');
  await assert.rejects(workspace.readText(WS, 'nothing.md'), (e) => e instanceof WorkspaceError && e.code === 'not_found');
  assert.deepEqual(changes.slice(-3).map((c) => c.action), ['rename', 'rename', 'delete']);
});

test('tool definitions per access, workspace prompt', () => {
  assert.equal(toolDefinitions('none'), null);
  assert.deepEqual(toolNames('read'), ['list_files', 'read_file', 'search_files', 'get_datetime']);
  assert.deepEqual(toolDefinitions('write').map((t) => t.function.name), [
    'list_files', 'read_file', 'search_files', 'get_datetime', 'write_file', 'append_file', 'edit_file', 'rename_file', 'delete_file',
  ]);
  for (const t of toolDefinitions('write')) {
    assert.equal(t.type, 'function');
    assert.equal(t.function.parameters.type, 'object');
    assert.ok(t.function.description.length > 10);
  }
  assert.match(workspacePrompt('write'), /list_files/);
  assert.match(workspacePrompt('write'), /append_file/);
  assert.match(workspacePrompt('read'), /only read/);
  assert.ok(!/notes\.md/.test(workspacePrompt('write')), 'no file list');
});

test('list_files with a glob pattern and the space left', async () => {
  const { workspace, json } = await setup({ maxWorkspaceFiles: 5 });
  await workspace.write(WS, 'a.md', 'A');
  await workspace.write(WS, 'b.txt', 'BB');
  const all = await json('list_files', {});
  assert.equal(all.data.count, 2);
  assert.deepEqual(all.data.files.map((f) => [f.name, f.kind, f.size]), [['a.md', 'text', 1], ['b.txt', 'text', 2]]);
  assert.equal(all.data.space.filesLeft, 3);
  const md = await json('list_files', { pattern: '*.MD' });
  assert.deepEqual(md.data.files.map((f) => f.name), ['a.md']);
  assert.deepEqual(md.action, { tool: 'list_files', pattern: '*.MD', count: 1 });
  assert.ok(globToRegExp('a?.md').test('ab.md'));
  assert.ok(!globToRegExp('a?.md').test('abc.md'));
  assert.ok(globToRegExp('(x)+.md').test('(x)+.md'), 'other characters taken literally');
});

test('read_file: parts, total lines, truncation note, binary files refused', async () => {
  const { workspace, storage, json, call } = await setup({ maxToolReadChars: 20 });
  await workspace.write(WS, 'long.md', ['line 1', 'line 2', 'line 3', 'line 4', 'line 5'].join(NL) + NL);
  const first = await json('read_file', { name: 'long.md', limit: 2 });
  assert.deepEqual({ ...first.data, note: undefined }, { name: 'long.md', totalLines: 5, fromLine: 1, toLine: 2, content: `line 1${NL}line 2`, note: undefined });
  assert.match(first.data.note, /offset 3/);
  assert.deepEqual(first.action, { tool: 'read_file', file: 'long.md', from: 1, to: 2, total: 5 });
  const cut = await json('read_file', { name: 'long.md', offset: 2 });
  assert.equal(cut.data.toLine, 3, 'limited to 20 characters');
  assert.match(cut.data.note, /limited to 20 characters/);
  assert.equal((await call('read_file', { name: 'long.md', offset: 9 })).error, true);
  await storage.writeWorkspaceFile(WS, 'photo.png', Buffer.from([1, 2, 3]));
  const binary = await call('read_file', { name: 'photo.png' });
  assert.equal(binary.error, true);
  assert.equal(binary.content, 'Error: photo.png is an image: it cannot be read or written as text.');
  assert.deepEqual(binary.action, { tool: 'read_file', file: 'photo.png', error: 'binary' });
  const empty = await workspace.write(WS, 'empty.md', '');
  assert.equal(empty.size, 0);
  assert.deepEqual((await json('read_file', { name: 'empty.md' })).data, { name: 'empty.md', totalLines: 0, fromLine: 0, toLine: 0, content: '' });
});

test('search_files: plain text, regex, invalid and catastrophic regex, result limit', async () => {
  const { workspace, json, call } = await setup({ maxSearchResults: 2 });
  await workspace.write(WS, 'a.md', ['Alpha mock', 'beta', `${'x'.repeat(300)} MOCK here`].join(NL));
  await workspace.write(WS, 'b.txt', 'nothing');
  const plain = await json('search_files', { query: 'mock' });
  assert.equal(plain.data.count, 2);
  assert.deepEqual(plain.data.matches[0], { name: 'a.md', line: 1, text: 'Alpha mock' });
  assert.ok(plain.data.matches[1].text.length < 260 && plain.data.matches[1].text.includes('MOCK here'), 'long line shortened around the match');
  const more = await json('search_files', { query: 'o' });
  assert.equal(more.data.count, 2);
  assert.match(more.data.note, /first 2 matches/);
  assert.equal(more.action.more, true);
  const regex = await json('search_files', { query: '^b[a-z]+$', regex: true });
  assert.deepEqual(regex.data.matches, [{ name: 'a.md', line: 2, text: 'beta' }]);
  const filtered = await json('search_files', { query: 'nothing', pattern: '*.md' });
  assert.equal(filtered.data.count, 0);
  const invalid = await call('search_files', { query: '(', regex: true });
  assert.equal(invalid.error, true);
  assert.match(invalid.content, /Invalid regular expression/);
  await workspace.write(WS, 'evil.md', `${'a'.repeat(40)}!`);
  const started = Date.now();
  const slow = await call('search_files', { query: '(a+)+$', regex: true });
  assert.equal(slow.action.error, 'regex_timeout');
  assert.ok(Date.now() - started < 5000);
});

test('write tools, results and actions; append creates; get_datetime', async () => {
  const { json, call, workspace } = await setup();
  const w = await json('write_file', { name: 'n.md', content: 'Hello' });
  assert.deepEqual(w.data, { ok: true, name: 'n.md', size: 5, created: true });
  assert.deepEqual(w.action, { tool: 'write_file', file: 'n.md', size: 5, created: true });
  const a = await json('append_file', { name: 'n.md', content: ' world' });
  assert.deepEqual(a.action, { tool: 'append_file', file: 'n.md', size: 11, added: 6 });
  assert.equal((await json('append_file', { name: 'new.md', content: 'x' })).data.created, true);
  const e = await json('edit_file', { name: 'n.md', old_text: 'world', new_text: 'there' });
  assert.deepEqual(e.action, { tool: 'edit_file', file: 'n.md', count: 1 });
  assert.equal((await workspace.readText(WS, 'n.md')).text, 'Hello there');
  const r = await json('rename_file', { name: 'n.md', new_name: 'm.md' });
  assert.deepEqual(r.action, { tool: 'rename_file', file: 'n.md', newFile: 'm.md' });
  const d = await json('delete_file', { name: 'm.md' });
  assert.deepEqual(d.data, { ok: true, deleted: 'm.md' });
  const date = await json('get_datetime', {}, 'read');
  assert.match(date.data.local, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
  assert.ok(date.data.timeZone && date.data.weekday && date.data.utc);
  assert.match(dateTimeInfo(new Date('2026-12-01T10:00:00Z')).utc, /^2026-12-01T10:00:00/);
  assert.equal((await call('write_file', { name: 'x.png', content: 'text' })).action.error, 'binary');
  assert.equal((await call('write_file', { name: '../x.md', content: 'x' })).action.error, 'invalid_name');
});

test('bad calls: invalid JSON, missing or wrong arguments, unknown tool, access', async () => {
  const { call } = await setup();
  const broken = await call('write_file', '{"name": "a.md", "content": ');
  assert.equal(broken.error, true);
  assert.match(broken.content, /^Error: Invalid JSON arguments/);
  assert.equal(broken.action.error, 'invalid_arguments');
  assert.match((await call('write_file', { name: 'a.md' })).content, /Missing argument "content"/);
  assert.match((await call('read_file', { name: 5 })).content, /must be a string/);
  assert.match((await call('read_file', { name: 'a.md', offset: 0 })).content, /at least 1/);
  assert.equal((await call('format_disk', {})).action.error, 'unknown_tool');
  const denied = await call('write_file', { name: 'a.md', content: 'x' }, 'read');
  assert.equal(denied.action.error, 'not_allowed');
  assert.equal((await call('list_files', {}, 'none')).action.error, 'not_allowed');
  assert.deepEqual(notRunResult({ function: { name: 'read_file' } }).action, { tool: 'read_file', error: 'not_run' });
});
