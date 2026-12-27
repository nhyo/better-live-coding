import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { setTranslator, t } from '../src/utilities/l10n';
import { ROOT } from './helpers';

function sources(folder: string): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(folder, entry.name);
    return entry.isDirectory() ? sources(absolute) : [absolute];
  });
}

/** Every message passed to `t`; a message that is not a literal cannot be translated and fails here. */
function messages(): Set<string> {
  const found = new Set<string>();
  for (const file of sources(path.join(ROOT, 'src'))) {
    const parsed = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.getText(parsed) === 't') {
        const message = node.arguments[0];
        assert.ok(ts.isStringLiteral(message), `${path.basename(file)}: ${node.getText(parsed)}`);
        const highest = Math.max(-1, ...[...message.text.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1])));
        assert.equal(node.arguments.length - 1, highest + 1, `values of "${message.text}"`);
        found.add(message.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(parsed);
  }
  return found;
}

test('the Chinese bundle covers exactly the messages in the code', () => {
  const bundle: Record<string, string> = JSON.parse(fs.readFileSync(path.join(ROOT, 'l10n', 'bundle.l10n.zh-cn.json'), 'utf8'));
  assert.deepEqual(Object.keys(bundle).sort(), [...messages()].sort());
  for (const [message, translation] of Object.entries(bundle)) {
    assert.notEqual(translation.trim(), '', message);
    const placeholders = (text: string) => new Set([...text.matchAll(/\{\d+\}/g)].map((match) => match[0]));
    const expected = placeholders(message);
    for (const item of placeholders(translation)) assert.ok(expected.has(item), `${message}: unknown ${item}`);
    // English plural endings ("file{1}") have no Chinese counterpart.
    for (const plural of message.matchAll(/[a-z](\{\d+\})/g)) expected.delete(plural[1]);
    for (const item of expected) assert.ok(translation.includes(item), `${message}: missing ${item}`);
  }
});

test('messages fall back to English and can be translated', () => {
  assert.equal(t('Step {0} of {1}', 1, 'x'), 'Step 1 of x');
  setTranslator((message, ...values) => `${message}|${values.join()}`);
  try {
    assert.equal(t('Step {0}', 2), 'Step {0}|2');
  } finally {
    setTranslator(undefined);
  }
});
