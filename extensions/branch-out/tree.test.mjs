import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { initTheme, SessionManager } from '@earendil-works/pi-coding-agent';
import { getKeybindings, KeybindingsManager, setKeybindings, TUI_KEYBINDINGS } from '@earendil-works/pi-tui';
import branchOut from './index.ts';

test('branch-tree toggles reply models but accepts uppercase M when editing a label', async (t) => {
  initTheme('dark', false);
  const previous = getKeybindings();
  t.after(() => setKeybindings(previous));
  const keys = new KeybindingsManager({ ...TUI_KEYBINDINGS, 'app.tree.editLabel': { defaultKeys: 'shift+l' } });
  setKeybindings(keys);
  const sessionManager = SessionManager.inMemory();
  t.mock.method(sessionManager, 'getSessionFile', () => '/test/session.jsonl');
  sessionManager.appendMessage({ role: 'user', content: 'question', timestamp: 1 });
  const id = sessionManager.appendMessage({
    role: 'assistant', model: 'reply-model', provider: 'example',
    content: [{ type: 'text', text: 'answer' }], timestamp: 2,
  });
  const commands = new Map();
  const setLabel = t.mock.fn();
  branchOut({
    registerFlag() {}, on() {}, getSettings: () => ({}), setLabel,
    registerCommand: (name, command) => commands.set(name, command),
  });
  await commands.get('branch-tree').handler('', {
    hasUI: true, mode: 'tui', sessionManager,
    ui: {
      async custom(factory) {
        const done = t.mock.fn();
        const picker = factory({ terminal: { rows: 40, columns: 100 }, requestRender() {} },
          { fg: (_color, text) => text }, keys, done);
        const render = () => stripVTControlCharacters(picker.render(100).join('\n'));
        assert.match(render(), /assistant: answer/);
        picker.handleInput('M');
        assert.match(render(), /reply-model: answer/);
        picker.handleInput('L');
        picker.handleInput('M');
        picker.handleInput('\r');
        assert.match(render(), /reply-model: answer/);
        picker.handleInput('M');
        assert.match(render(), /assistant: answer/);
        picker.handleInput('\x1b');
        assert.deepEqual(done.mock.calls.map(call => call.arguments), [[undefined]]);
      },
    },
  });
  assert.deepEqual(setLabel.mock.calls.map(call => call.arguments), [[id, 'M']]);
});
