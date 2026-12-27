import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { replaceFile } from '../src/utilities/replaceFile';

test('a file that another program is reading is replaced as soon as it is free', async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'blc-replace-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const target = path.join(directory, 'presentation.json');
  fs.writeFileSync(target, 'old');
  const reader = fs.openSync(target, 'r');
  setTimeout(() => fs.closeSync(reader), 300);
  await replaceFile(target, 'new');
  assert.equal(fs.readFileSync(target, 'utf8'), 'new');
  assert.deepEqual(fs.readdirSync(directory), ['presentation.json']);
});

test('a file that cannot be replaced is reported and leaves nothing behind', async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'blc-replace-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const target = path.join(directory, 'folder');
  fs.mkdirSync(target);
  await assert.rejects(replaceFile(target, 'new'));
  assert.deepEqual(fs.readdirSync(directory), ['folder']);
});
