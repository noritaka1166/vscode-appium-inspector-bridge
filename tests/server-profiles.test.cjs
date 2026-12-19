const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chooseServerProfile } = require('../out/server-profiles');

test('profiles validate local URLs, preserve base paths and require confirmation to delete', async () => {
  let entries = [],
    approve = false;
  const storage = {
    get: () => entries,
    update: async (_, items) => {
      entries = items;
    },
  };
  const window = {
    showInputBox: async ({ validateInput }) => {
      assert.ok(validateInput(' '));
      return ' Android ';
    },
    showQuickPick: async (items) => items[0],
    showWarningMessage: async (_, __, accept) => (approve ? accept : undefined),
  };
  const pick = (url) => chooseServerProfile(window, storage, url);
  await assert.rejects(pick('http://example.org'));
  await assert.rejects(pick('http://user:secret@localhost'));
  assert.equal(
    await pick('http://localhost/wd/hub/'),
    'http://localhost:4723/wd/hub',
  );
  assert.equal(entries[0].name, 'Android');
  assert.equal(await pick(''), 'http://localhost:4723/wd/hub');
  window.showQuickPick = async (items) => items.at(-1);
  await pick('');
  assert.equal(entries.length, 1);
  approve = true;
  await pick('');
  assert.equal(entries.length, 0);
});

test('profile editing validates URLs and names, cancellation preserves order and moving persists', async () => {
  let entries = [
    { name: 'A', url: 'http://localhost:4723' },
    { name: 'B', url: 'http://localhost:4724' },
  ];
  const storage = {
    get: () => entries,
    update: async (_, next) => {
      entries = next;
    },
  };
  let picks = [3, 0],
    inputs = ['http://localhost:5000/base/', undefined];
  const window = {
    showQuickPick: async (items) => items[picks.shift()],
    showInputBox: async (options) => {
      if (options.title === 'Appium Server URL')
        assert.ok(options.validateInput('https://example.com'));
      else {
        assert.ok(options.validateInput('B'));
        assert.equal(options.validateInput('A'), undefined);
      }
      return inputs.shift();
    },
  };
  const run = () => chooseServerProfile(window, storage, '');
  await run();
  assert.equal(entries[0].url, 'http://localhost:4723');
  picks = [3, 0];
  inputs = ['http://localhost:5000/base/', 'C'];
  assert.equal(await run(), 'http://localhost:5000/base');
  picks = [4, 0, 1];
  await run();
  assert.deepEqual(
    entries.map((item) => item.name),
    ['B', 'C'],
  );
});
