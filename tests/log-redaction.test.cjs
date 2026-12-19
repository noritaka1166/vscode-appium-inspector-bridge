const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { forwardProcessLogs, redactLogLine } = require('../out/log-redaction');

test('redact secrets in JSON without dropping unrelated capabilities', () => {
  const raw = JSON.stringify({
    password: 'first "second" third',
    access_token: 'secret',
    apiKey: 'secret',
    Authorization: 'Bearer secret',
    sessionId: 'secret',
    'appium:udid': 'secret',
    platformName: 'Android',
  });
  const clean = JSON.parse(redactLogLine(raw));
  assert.equal(clean.platformName, 'Android');
  delete clean.platformName;
  for (const value of Object.values(clean)) assert.equal(value, '[REDACTED]');
});

test('redact headers, arguments, nested JSON, credentials and device identifiers', () => {
  for (const raw of [
    'Authorization: Basic secret',
    'authorization: Digest username="secret", response="secret"',
    'X-API-Key: secret',
    'https://user:secret@localhost:4723/status',
    'https://localhost/?accessToken=secret&platformName=Android',
    'password=secret with spaces',
    "appium:udid: 'secret'",
    'Using device with UDID: secret',
    'adb -s secret shell',
    '--api-key secret',
    'session id: secret',
    'session id : secret',
    'Using device with UDID secret',
    JSON.stringify({ message: JSON.stringify({ password: 'secret' }) }),
    'HTTP Bearer secret',
    '\x1b[32maccess\x1b[0m_token=secret',
  ]) {
    const clean = redactLogLine(raw);
    assert.ok(!clean.includes('secret'));
    assert.ok(clean.includes('[REDACTED]'));
  }
  for (const id of [
    '01234567-89ab-cdef-0123-456789abcdef',
    '00008110-001234567890abcd',
    'emulator-5554',
  ]) {
    assert.equal(redactLogLine(`Device ${id}`), 'Device [REDACTED]');
  }
});

test('preserve request paths, status codes and ordinary diagnostics', () => {
  assert.equal(
    redactLogLine(
      '[aabbccdd][HTTP] <-- GET /wd/hub/session/secret/source 200 42 ms',
    ),
    '[REDACTED][HTTP] <-- GET /wd/hub/session/[REDACTED]/source 200 42 ms',
  );
  for (const line of [
    '[HTTP] --> POST /session',
    'GET /appium/sessions 200',
    '[Appium] Could not start driver: timeout',
    'passwordRequired=true',
  ])
    assert.equal(redactLogLine(line), line);
});

test('split UTF-8 and secret fields across separate streams, flush at close and bound long lines', () => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
  let log = '';
  forwardProcessLogs(child, {
    append: (text) => {
      log += text;
    },
  });
  for (const byte of Buffer.from('端末 appium:udid=secret'))
    child.stdout.emit('data', Buffer.from([byte]));
  child.stderr.emit('data', 'Authoriz');
  assert.equal(log, '');
  child.stderr.emit('data', 'ation: Bearer secret\nhealthy\n');
  child.stdout.emit('data', `\n${'x'.repeat(66000)}`);
  child.stdout.emit('data', 'secret\npassword=secret');
  child.emit('close', 0);
  assert.equal(
    log,
    'Authorization: [REDACTED]\nhealthy\n端末 appium:udid=[REDACTED]\n[REDACTED]\npassword=[REDACTED]\n',
  );
});
