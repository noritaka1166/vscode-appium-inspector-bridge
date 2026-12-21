import { t } from './i18n';

export interface ValidationResult {
  valid: boolean;
  message: string;
}

const standard = new Set([
  'browserName',
  'browserVersion',
  'platformName',
  'acceptInsecureCerts',
  'pageLoadStrategy',
  'proxy',
  'setWindowRect',
  'timeouts',
  'unhandledPromptBehavior',
  'strictFileInteractability',
  'webSocketUrl',
]);
const strings = new Set([
  'platformName',
  'browserName',
  'browserVersion',
  'pageLoadStrategy',
  'appium:automationName',
  'appium:deviceName',
  'appium:udid',
  'appium:platformVersion',
  'appium:app',
  'appium:appPackage',
  'appium:appActivity',
  'appium:bundleId',
  'appium:language',
  'appium:locale',
  'appium:avd',
  'appium:appWaitActivity',
  'appium:appWaitPackage',
]);
const flags = new Set([
  'acceptInsecureCerts',
  'setWindowRect',
  'strictFileInteractability',
  'webSocketUrl',
  'appium:noReset',
  'appium:fullReset',
  'appium:autoWebview',
  'appium:eventTimings',
  'appium:printPageSourceOnFindFailure',
  'appium:autoGrantPermissions',
  'appium:autoAcceptAlerts',
  'appium:skipServerInstallation',
  'appium:skipDeviceInitialization',
]);
const objects = new Set([
  'proxy',
  'timeouts',
  'appium:settings',
  'appium:options',
]);
const required = new Set(['platformName', 'appium:automationName']);

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fieldError(key: string, value: unknown): string | undefined {
  if (
    strings.has(key) &&
    (typeof value !== 'string' || (required.has(key) && !value.trim()))
  )
    return t(
      `${key} に文字列を入力してください。必須項目は空にできません。`,
      `Use a string for ${key}. Required fields cannot be empty.`,
    );
  if (flags.has(key) && typeof value !== 'boolean')
    return t(
      `${key} は引用符なしの true または false にしてください。`,
      `Use true or false without quotes for ${key}.`,
    );
  if (objects.has(key) && !object(value))
    return t(
      `${key} には JSON オブジェクトを指定してください。`,
      `Use a JSON object for ${key}.`,
    );
  if (
    key === 'appium:newCommandTimeout' &&
    (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
  )
    return t(
      'appium:newCommandTimeout は 0 以上の数値（秒）にしてください。',
      'Use a non-negative number of seconds for appium:newCommandTimeout.',
    );
  if (
    key === 'appium:systemPort' &&
    (typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > 65535)
  )
    return t(
      'appium:systemPort は 1～65535 の整数にしてください。',
      'Use an integer from 1 to 65535 for appium:systemPort.',
    );
  return undefined;
}

function nameError(key: string): string | undefined {
  if (key === 'appium:platformName')
    return t(
      'appium:platformName を platformName に変更してください。',
      'Rename appium:platformName to platformName.',
    );
  if (standard.has(key) || /^[\w.-]+:[^\s:]+$/.test(key)) return undefined;
  const name = key.slice(0, 80);
  if (/^[a-zA-Z]\w*$/.test(name))
    return t(
      `${name} が Appium の項目なら appium:${name} に変更してください。`,
      `For an Appium capability, rename ${name} to appium:${name}.`,
    );
  return t(
    '拡張項目には appium:udid のように名前空間を付けてください。',
    'Use a vendor prefix for extension capabilities, for example appium:udid.',
  );
}

const invalid = (message: string): ValidationResult => ({
  valid: false,
  message,
});

// Validate one Inspector capability set. Do not echo values or parser exceptions.
export function validateCapabilities(text: string): ValidationResult {
  if (text.length > 262144)
    return invalid(
      t(
        'JSON は 262144 文字以内にしてください。',
        'Limit the JSON to 262144 characters.',
      ),
    );
  let caps: unknown;
  try {
    caps = JSON.parse(text);
  } catch {
    return invalid(
      t(
        'JSON の構文を確認してください。キーは二重引用符で囲み、末尾のカンマを削除してください。',
        'Check the JSON syntax. Use double quotes around keys and remove trailing commas.',
      ),
    );
  }
  if (
    !object(caps) ||
    Object.hasOwn(caps, 'alwaysMatch') ||
    Object.hasOwn(caps, 'firstMatch') ||
    Object.hasOwn(caps, 'capabilities')
  )
    return invalid(
      t(
        'Capabilities を 1 組の JSON オブジェクトとして入力してください。',
        'Enter one capability set as a JSON object without a request wrapper.',
      ),
    );
  return validateFields(new Map(Object.entries(caps)));
}

function normalized(value: unknown) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function expandOptions(fields: Map<string, unknown>): string[] {
  const options = fields.get('appium:options');
  const issues: string[] = [];
  if (object(options)) {
    for (const [name, value] of Object.entries(options)) {
      if (name.includes(':') || !name || name === 'platformName') {
        issues.push(
          t(
            'appium:options 内では automationName のように接頭辞を省き、platformName は外側に置いてください。',
            'Inside appium:options use unprefixed names such as automationName. Keep platformName outside.',
          ),
        );
        break;
      }
      fields.set(`appium:${name}`, value);
    }
  }
  return issues;
}
function checkRequiredFields(fields: Map<string, unknown>, issues: string[]) {
  for (const key of required) {
    if (
      !fields.has(key) &&
      !fields.has(
        key === 'platformName' ? 'appium:platformName' : 'automationName',
      )
    )
      issues.push(
        t(
          `必須項目 ${key} を追加してください。`,
          `Add the required capability ${key}.`,
        ),
      );
  }
}

function validateFields(fields: Map<string, unknown>): ValidationResult {
  const issues = expandOptions(fields);
  checkRequiredFields(fields, issues);
  for (const [key, value] of fields) {
    const issue = nameError(key) ?? fieldError(key, value);
    if (issue) issues.push(issue);
    if (issues.length >= 10) break;
  }
  if (
    fields.get('appium:noReset') === true &&
    fields.get('appium:fullReset') === true
  )
    issues.push(
      t(
        'appium:noReset と appium:fullReset を同時に true にできません。',
        'Do not set both appium:noReset and appium:fullReset to true.',
      ),
    );
  const platform = normalized(fields.get('platformName'));
  const driver = normalized(fields.get('appium:automationName'));
  if (
    (platform === 'android' && driver === 'xcuitest') ||
    (platform === 'ios' && ['uiautomator2', 'espresso'].includes(driver))
  )
    issues.push(
      t(
        'platformName と appium:automationName の組み合わせを確認してください。Android では UiAutomator2、iOS では XCUITest が使えます。',
        'Check platformName and appium:automationName. Try UiAutomator2 for Android or XCUITest for iOS.',
      ),
    );
  return issues.length
    ? invalid(issues.join('\n'))
    : {
        valid: true,
        message: t('基本チェックに合格しました。', 'Basic checks passed.'),
      };
}
