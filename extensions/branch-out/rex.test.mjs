import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { Type } from 'typebox';
import { Value } from 'typebox/value';

const url = new URL('./index.ts', import.meta.url);
const source = stripTypeScriptTypes(fs.readFileSync(url, 'utf8'))
  .replace(/^import[\s\S]*?from ["'][^"']+["'];?\s*$/gm, '')
  .replaceAll('import.meta.url', JSON.stringify(url.href))
  .replace('export default function', 'function register');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-out-rex-'));
const sandboxOs = { ...os, tmpdir: () => tmp };
const env = { REX_BLOCK: 'block:current' };
const context = vm.createContext({ fs, os: sandboxOs, path, fileURLToPath, process: { env }, console, JSON, Type, Value });
vm.runInContext(source, context);
assert.equal(context.detectTerminalBackend(), 'rex');

// The fake `rex` CLI: one tab holding the caller's pane plus every pane this test creates.
const windowBlocks = ['block:current'];
let created = 0;
let detached = false;
const calls = [];
const pi = { exec: async (cmd, args) => {
  assert.equal(cmd, 'rex');
  calls.push(args);
  if (args[0] === 'block' && args[1] === 'inspect') return { code: 0, stdout: JSON.stringify({ block: detached ? {} : { window_id: 'window:tab' } }), stderr: '' };
  if (args[0] === 'block' && args[1] === 'ls') {
    const blocks = [...windowBlocks.map((block_id) => ({ block_id, window_id: 'window:tab' })), { block_id: 'block:elsewhere', window_id: 'window:other' }];
    return { code: 0, stdout: JSON.stringify({ blocks }), stderr: '' };
  }
  if (args[0] === 'api' && args[4] === 'session.new_split') {
    const block = `block:new${++created}`;
    windowBlocks.push(block);
    return { code: 0, stdout: JSON.stringify({ block_ids: [block] }), stderr: '' };
  }
  if (args[0] === 'api' && args[4] === 'session.new_window') return { code: 0, stdout: JSON.stringify({ block_ids: ['block:tab'] }), stderr: '' };
  throw new Error(`unexpected rex call: ${args.join(' ')}`);
} };
const splitRequests = () => calls.filter((args) => args[4] === 'session.new_split').map((args) => JSON.parse(args[5]));

// Static direction: split the caller's pane, keep focus, type the branch command into a shell.
const config = { launchMode: 'split', splitDirection: 'down', splitDirectionPreferences: ['down'], preserveFocus: true };
assert.equal((await context.openInRex(pi, '/tmp/fork.jsonl', config, "/tmp/user's project")).opened, true);
assert.deepEqual(splitRequests()[0], {
  anchor_id: 'block:current', direction: 'vertical', side: 'after', focus: false,
  layout: { block: { flavor: 'com.superlogical.terminal.shell', options: { cwd: "/tmp/user's project", initial_input: "pi --session '/tmp/fork.jsonl'\n" } } },
});
assert.deepEqual([...calls.find((args) => args[4] === 'session.new_split').slice(0, 4)], ['api', 'call', '-s', 'block:current'], 'API calls target the caller session through its pane');

// Clockwise rotation: right of the caller, then above the new pane, then right of the caller's half.
calls.length = 0;
const clockwise = { ...config, splitDirection: 'clockwise', splitDirectionPreferences: ['clockwise'] };
for (let i = 0; i < 3; i++) assert.equal((await context.openInRex(pi, '/tmp/fork.jsonl', clockwise, '/tmp')).opened, true);
assert.deepEqual(splitRequests().map(({ anchor_id, direction, side }) => [anchor_id, direction, side]), [
  ['block:current', 'horizontal', 'after'],
  ['block:new2', 'vertical', 'after'],
  ['block:current', 'vertical', 'before'],
]);

// Tab mode opens a background tab with the same shell.
calls.length = 0;
assert.equal((await context.openInRex(pi, '/tmp/fork.jsonl', { ...config, launchMode: 'tab' }, '/tmp')).opened, true);
const tab = JSON.parse(calls[0][5]);
assert.equal(calls[0][4], 'session.new_window');
assert.equal(tab.focus, false);
assert.equal(tab.layout.block.options.initial_input, "pi --session '/tmp/fork.jsonl'\n");

// A pane detached from every tab has no tab to split into, so the launch fails before splitting.
detached = true;
calls.length = 0;
await assert.rejects(context.openInRex(pi, '/tmp/fork.jsonl', config, '/tmp'), /window_id/);
assert.equal(splitRequests().length, 0);
detached = false;

// Outside Rex the backend declines without calling rex.
delete env.REX_BLOCK;
calls.length = 0;
assert.equal((await context.openInRex(pi, '/tmp/fork.jsonl', config, '/tmp')).opened, false);
assert.equal(calls.length, 0);
fs.rmSync(tmp, { recursive: true, force: true });
console.log('PASS: Rex detection, split request shape, cwd quoting, focus, clockwise rotation, tab mode, detached pane');
