const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('@babel/parser');

function comparePlaceholders(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function placeholders(text) {
  return (text.match(/\{\d+\}|\$\{[^}]+\}/g) ?? []).sort(comparePlaceholders);
}

function compareValues(label, first, second, errors) {
  if (JSON.stringify(first) !== JSON.stringify(second)) {
    errors.push(
      `${label}: placeholders differ: ${JSON.stringify(first)} / ${JSON.stringify(second)}`,
    );
  }
}

function checkEntries(file, entries, references, errors) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    errors.push(`${file}: expected a JSON object`);
    return;
  }
  for (const key of references) {
    if (!Object.hasOwn(entries, key))
      errors.push(`${file}: missing key "${key}"`);
  }
  for (const [key, value] of Object.entries(entries)) {
    if (!references.has(key)) errors.push(`${file}: unexpected key "${key}"`);
    if (typeof value !== 'string' || !value.trim())
      errors.push(`${file}: empty or invalid value for "${key}"`);
  }
}

function checkManifest(manifest, english, japanese) {
  const errors = [];
  const references = new Set();
  function visit(value) {
    if (typeof value === 'string' && /^%[^%]+%$/.test(value)) {
      references.add(value.slice(1, -1));
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) visit(child);
    }
  }
  visit(manifest);
  checkEntries('package.nls.json', english, references, errors);
  checkEntries('package.nls.ja.json', japanese, references, errors);
  if (english && japanese) {
    for (const key of references) {
      if (
        typeof english[key] === 'string' &&
        typeof japanese[key] === 'string'
      ) {
        compareValues(
          key,
          placeholders(english[key]),
          placeholders(japanese[key]),
          errors,
        );
      }
    }
  }
  return errors;
}

function expressionKey(node, source) {
  if (
    node.type === 'LogicalExpression' &&
    node.operator === '??' &&
    node.right.type === 'StringLiteral'
  ) {
    return `${source.slice(node.left.start, node.left.end).replace(/\s+/g, '')}??<localized>`;
  }
  return source.slice(node.start, node.end).replace(/\s+/g, '');
}

function messageParts(node, source) {
  if (node.type === 'StringLiteral') {
    return { text: node.value, substitutions: placeholders(node.value) };
  }
  if (node.type === 'TemplateLiteral') {
    return {
      text: node.quasis
        .map((part) => part.value.cooked ?? part.value.raw)
        .join(''),
      substitutions: [
        ...node.quasis.flatMap((part) =>
          placeholders(part.value.cooked ?? part.value.raw),
        ),
        ...node.expressions.map(
          (expression) => `\${${expressionKey(expression, source)}}`,
        ),
      ].sort(comparePlaceholders),
    };
  }
  return undefined;
}

function checkMessage(node, source, filename, errors) {
  const label = `${filename}:${node.loc.start.line}`;
  if (node.arguments.length !== 2) {
    errors.push(`${label}: expected Japanese and English messages`);
  } else {
    const first = messageParts(node.arguments[0], source);
    const second = messageParts(node.arguments[1], source);
    if (!first || !second)
      errors.push(`${label}: messages must be string or template literals`);
    else {
      if (!first.text.trim() || !second.text.trim())
        errors.push(`${label}: messages must not be empty`);
      compareValues(label, first.substitutions, second.substitutions, errors);
    }
  }
}

function checkSource(source, filename) {
  const errors = [];
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] });
  const names = new Set();
  for (const node of ast.program.body) {
    if (
      node.type === 'ImportDeclaration' &&
      /(?:^|\/)i18n$/.test(node.source.value)
    ) {
      for (const specifier of node.specifiers) {
        if (
          specifier.type === 'ImportSpecifier' &&
          specifier.imported.name === 't'
        )
          names.add(specifier.local.name);
      }
    }
  }
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      names.has(node.callee.name)
    ) {
      checkMessage(node, source, filename, errors);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'loc' || key === 'tokens' || key === 'comments') continue;
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === 'object') visit(child);
    }
  }
  visit(ast.program);
  return errors;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function main() {
  const errors = checkManifest(
    readJson('package.json'),
    readJson('package.nls.json'),
    readJson('package.nls.ja.json'),
  );
  for (const file of fs.globSync('src/**/*.ts')) {
    errors.push(
      ...checkSource(fs.readFileSync(file, 'utf8'), path.normalize(file)),
    );
  }
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Localization checks passed for English and Japanese.');
  }
}

if (require.main === module) main();
module.exports = { checkManifest, checkSource };
