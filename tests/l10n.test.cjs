const assert = require('node:assert/strict');
const { test } = require('node:test');
const { checkManifest, checkSource } = require('../scripts/check-l10n.cjs');

test('manifest translations require matching referenced keys and placeholders', () => {
  const manifest = { title: '%title%', nested: ['%detail%'] };
  const en = { title: 'Title', detail: 'Device {0}' };
  assert.deepEqual(
    checkManifest(manifest, en, { title: 'タイトル', detail: '端末 {0}' }),
    [],
  );
  const errors = checkManifest(manifest, en, {
    title: '',
    detail: '端末 {1}',
    extra: '余分',
  });
  assert.ok(errors.some((error) => error.includes('empty or invalid')));
  assert.ok(errors.some((error) => error.includes('unexpected key')));
  assert.ok(errors.some((error) => error.includes('placeholders differ')));
  assert.ok(
    checkManifest(manifest, en, { title: 'タイトル' }).some((error) =>
      error.includes('missing key'),
    ),
  );
});

test('runtime translations compare interpolations while allowing translated fallback strings', () => {
  const prefix = "import { t } from './i18n';\n";
  const valid = `${prefix}t(\`状態 \${code ?? "不明"}\`, \`Status \${code ?? "unknown"}\`);`;
  const invalid = `${prefix}t(\`端末 \${device}\`, \`Device \${other}\`);`;
  assert.deepEqual(checkSource(valid, 'example.ts'), []);
  assert.match(
    checkSource(invalid, 'example.ts')[0],
    /example\.ts:2: placeholders differ/,
  );
  assert.match(
    checkSource(`${prefix}t('日本語', value);`, 'example.ts')[0],
    /must be string or template literals/,
  );
});
