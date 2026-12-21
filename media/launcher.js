const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const protocol = new Set(window.appiumInspectorBridgeProtocol || []);
const text = window.appiumInspectorBridgeText || {
  selectDevice: 'Select a device',
  allDevices: 'All',
  unknownVersion: 'Unknown version',
  noDevices: 'No selectable devices found',
  noSessions: 'No running sessions found',
  attach: 'Attach',
  checking: 'Checking',
  connected: 'Connected',
  disconnected: 'Disconnected',
  invalidUrl: 'Check the URL (local HTTP only)',
  managed: 'Extension-managed',
  external: 'External',
  unknown: 'Unknown origin',
  verified: 'Verified',
  warning: 'Warning',
  actionRequired: 'Action required',
  notChecked: 'Not checked',
  working: 'Working…',
  managedProcess: 'Extension-managed process',
  running: 'Running',
  stopped: 'Stopped',
};
// The host validates previously saved state before rendering the input.
const previousState = vscode.getState();
let savedUrl;
let choice;
const previousChoice = previousState?.deviceChoice;
if (
  previousChoice &&
  ['platform', 'version', 'key'].every(
    (field) =>
      typeof previousChoice[field] === 'string' &&
      previousChoice[field].length <= 512,
  )
) {
  const { platform, version, key } = previousChoice;
  choice = { platform, version, key };
}
function saveState() {
  const state = {};
  if (savedUrl) state.serverUrl = savedUrl;
  if (choice) state.deviceChoice = choice;
  vscode.setState(savedUrl || choice ? state : null);
}
if (previousState) saveState();
let pendingUrl;
let sessionTimer;
let sessionSnapshot;
const sessionIds = new WeakMap();
function resetSessions() {
  sessionSnapshot = undefined;
  clearInterval(sessionTimer);
  $('auto-sessions').checked = false;
  $('session-list').replaceChildren();
}
$('server-url').oninput = () => {
  pendingUrl = undefined;
  resetSessions();
};
$('discovery-settings').onclick = () => send('discoverySettings');
$('storage-settings').onclick = () => send('storageSettings');
$('clear-server').onclick = () => send('clearServerSettings');
$('clear-all').onclick = () => send('clearAllSettings');
$('change-port').onclick = () => send('changePort');
$('remote').onclick = () => send('openRemote');
$('server-shortcut').onclick = () => {
  $('server-tools').open = true;
  $('server-url').focus();
};
$('profiles').onclick = () => send('serverProfiles');
$('server-url').onchange = () => {
  savedUrl = undefined;
  saveState();
  $('port-check').hidden = true;
  $('recovery').replaceChildren();
  watchServer();
};
function watchServer() {
  pendingUrl = $('server-url').value;
  send('watchServer');
}
function send(type, details = {}) {
  if (!protocol.has(type)) return;
  vscode.postMessage({ type, serverUrl: $('server-url').value, ...details });
}
$('launch').onclick = () => send('startOfficial');
$('open').onclick = () => send('openOfficial');
$('reconnect').onclick = () => send('reconnect');
$('install').onclick = () => send('installOfficial');
$('cancel-startup').onclick = () => {
  $('cancel-startup').disabled = true;
  send('cancelStartup');
};
$('stop').onclick = () => send('stopServer');
$('switch-tab').onclick = () => send('switchTab');
$('export-diagnostics').onclick = () => send('exportDiagnostics');
$('export-logs').onclick = () => send('exportLogs');
$('wizard').onclick = () => send('setupWizard');
let deviceTimer;
let focused = true;
function pollDevices() {
  if (focused && !document.hidden && !document.querySelector('main').inert)
    send('pollDevices');
}
function watchDevices() {
  clearInterval(deviceTimer);
  if (
    focused &&
    $('device-tools').open &&
    $('auto-devices').checked &&
    !document.hidden
  ) {
    pollDevices();
    deviceTimer = setInterval(pollDevices, 5000);
  }
}
$('auto-devices').onchange = watchDevices;
$('device-tools').ontoggle = watchDevices;
document.addEventListener('visibilitychange', syncPolling);
$('logs').onclick = () => send('showOutput');
$('manage-drivers').onclick = () => send('showDriverGuide');
$('check-environment').onclick = () => send('checkEnvironment');
$('list-devices').onclick = () => send('listDevices');
$('list-sessions').onclick = () => {
  $('session-list').replaceChildren();
  send('listSessions');
};
function pollSessions() {
  if (
    focused &&
    $('auto-sessions').checked &&
    $('running-sessions').open &&
    !document.hidden &&
    !document.querySelector('main').inert &&
    $('server-url').value.trim()
  )
    send('pollSessions');
}
function watchSessions() {
  clearInterval(sessionTimer);
  if (
    focused &&
    !document.hidden &&
    $('running-sessions').open &&
    $('auto-sessions').checked
  ) {
    pollSessions();
    sessionTimer = setInterval(pollSessions, 10000);
  }
}
function syncPolling() {
  watchSessions();
  watchDevices();
}
$('auto-sessions').onchange = watchSessions;
$('running-sessions').ontoggle = watchSessions;
$('detect-app').onclick = () =>
  send('detectApp', { deviceId: $('device-select').value });
$('clear-app').onclick = () =>
  send('deviceCapabilities', { deviceId: $('device-select').value });
$('device-select').onchange = () => {
  rememberChoice();
  previewSelection();
};
function previewSelection() {
  $('detect-app').hidden =
    $('device-select').selectedOptions[0]?.dataset.canDetect !== 'true';
  resetCopyFeedback();
  $('clear-app').hidden = true;
  $('device-caps').value = '';
  $('device-validation').textContent = '';
  $('device-preset').disabled = true;
  $('copy-caps').disabled = true;
  $('connect-device').disabled = $('open-device').disabled = true;
  if ($('device-select').value)
    send('deviceCapabilities', { deviceId: $('device-select').value });
}
$('connect-device').onclick = () =>
  send('connectDevice', { deviceId: $('device-select').value });
$('open-device').onclick = () =>
  send('openDevice', { deviceId: $('device-select').value });
$('copy-caps').onclick = () =>
  send('copyCapabilities', { deviceId: $('device-select').value });
let copyResetTimer;
function resetCopyFeedback() {
  const button = $('copy-caps');
  clearTimeout(copyResetTimer);
  if (button.dataset.defaultLabel)
    button.textContent = button.dataset.defaultLabel;
  delete button.dataset.copied;
}
let deviceList = [];
const platformFilter = $('device-platform');
const versionFilter = $('device-version');
function deviceKey(device) {
  if (!device) return '';
  if (device.runningAvd) return `AVD:${device.runningAvd}`;
  // Emulator serials are reusable. Never persist one without its AVD name.
  if (device.platform === 'Android' && /^emulator-\d+$/.test(device.udid))
    return '';
  return device.id;
}
function rememberChoice() {
  const device = deviceList.find((d) => d.id === $('device-select').value);
  choice = {
    platform: platformFilter.value,
    version: versionFilter.value,
    key: deviceKey(device),
  };
  saveState();
}
platformFilter.onchange = () => {
  versionFilter.value = '';
  renderDevices();
  rememberChoice();
};
versionFilter.onchange = () => {
  renderDevices();
  rememberChoice();
};

function updateFilter(filter, values, previous) {
  filter.replaceChildren();
  for (const value of ['', ...values]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value || text.allDevices;
    filter.append(option);
  }
  filter.value = values.includes(previous) ? previous : '';
  filter.disabled = !values.length;
}

function showDevices(data) {
  deviceList = data.report.devices;
  $('device-notes').textContent = data.report.notes.join('\n');
  renderDevices(choice);
  $('device-info').hidden = !data.report.notes.length;
  if (!deviceList.length && data.report.notes.length)
    $('device-info').open = true;
  $('android-check').hidden = !data.action;
  $('android-note').textContent = data.warning ?? '';
  $('android-help').textContent = data.action?.label ?? '';
  $('android-help').onclick = data.action ? () => send(data.action.type) : null;
}

function deviceSections(visible, groupName) {
  const ready = (d) => (d.platform === 'Android' ? !d.avd : d.booted === true);
  const sections = new Map();
  for (const running of [true, false]) {
    for (const device of visible) {
      if (ready(device) !== running) continue;
      const name = groupName(device);
      const key = `${running}:${name}`;
      if (!sections.has(key)) sections.set(key, { name, members: [] });
      sections.get(key).members.push(device);
    }
  }
  return sections.values();
}

function appendDeviceGroups(select, sections) {
  for (const { name, members } of sections) {
    const group = document.createElement('optgroup');
    group.label = name;
    for (const device of members) {
      const option = document.createElement('option');
      option.value = device.id;
      option.dataset.canDetect = String(
        device.platform === 'Android' && !device.avd,
      );
      const duplicate = members.some(
        (d) => d !== device && d.name === device.name,
      );
      const id = duplicate && device.udid ? ` · ${device.udid.slice(-6)}` : '';
      const state =
        device.platform === 'iOS'
          ? device.state.replace(/^[\d.]+\s*[·・]\s*/, '')
          : device.state;
      option.textContent = `${device.name} · ${state}${id}`;
      group.append(option);
    }
    select.append(group);
  }
}

function renderDevices(restore) {
  const select = $('device-select');
  const selected = select.value;
  const groupName = (d) =>
    `${d.platform} ${d.osVersion || text.unknownVersion}`;
  const compare = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  updateFilter(
    platformFilter,
    [...new Set(deviceList.map((d) => d.platform))].sort(compare),
    restore?.platform ?? platformFilter.value,
  );
  const devices = deviceList.filter(
    (d) => !platformFilter.value || d.platform === platformFilter.value,
  );
  devices.sort(
    (a, b) =>
      compare(a.platform, b.platform) ||
      compare(b.osVersion || '', a.osVersion || '') ||
      compare(a.name, b.name),
  );
  const groups = [...new Set(devices.map(groupName))];
  updateFilter(versionFilter, groups, restore?.version ?? versionFilter.value);
  select.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = devices.length ? text.selectDevice : text.noDevices;
  select.append(placeholder);
  const visible = devices.filter(
    (d) => !versionFilter.value || groupName(d) === versionFilter.value,
  );
  appendDeviceGroups(select, deviceSections(visible, groupName));
  select.disabled = !visible.length;
  const match = restore?.key
    ? visible.find((d) => deviceKey(d) === restore.key)
    : visible.find((d) => d.id === selected);
  if (match) {
    select.value = match.id;
    if (selected !== match.id) {
      previewSelection();
      return;
    }
    $('detect-app').hidden =
      select.selectedOptions[0]?.dataset.canDetect !== 'true';
    return;
  }
  $('detect-app').hidden = true;
  $('clear-app').hidden = true;
  $('device-caps').value = '';
  $('device-validation').textContent = '';
  $('device-preset').disabled = true;
  $('copy-caps').disabled = true;
  $('connect-device').disabled = $('open-device').disabled = true;
}

let revision = 0;
function showValidation(element, result) {
  element.textContent = result.message;
  element.dataset.valid = String(result.valid);
}
$('validation-input').oninput = () => {
  revision++;
  $('validation-input').removeAttribute('aria-invalid');
  delete $('validation-result').dataset.valid;
  $('validation-result').textContent = '';
};
$('save-preset').onclick = () =>
  send('savePreset', { text: $('validation-input').value });
$('device-preset').onclick = () =>
  send('savePreset', { text: $('device-caps').value });
$('manage-presets').onclick = () => send('managePresets');
$('validate-caps').onclick = () =>
  send('validateCapabilities', { text: $('validation-input').value, revision });
$('clear-validation').onclick = () => {
  $('validation-input').value = '';
  $('validation-input').oninput();
  $('validation-input').focus();
};

function showCapabilities(data) {
  if (data.deviceId !== $('device-select').value) return;
  showValidation($('device-validation'), data.validation);
  $('connect-device').disabled = $('open-device').disabled =
    !data.validation.valid;
  resetCopyFeedback();
  $('clear-app').hidden = !data.hasApp;
  $('device-caps').value = data.text;
  $('device-preset').disabled = !data.validation.valid;
  $('copy-caps').disabled = !data.validation.valid;
}

function showCopied() {
  const button = $('copy-caps');
  resetCopyFeedback();
  button.dataset.defaultLabel ??= button.textContent;
  button.textContent = text.copied;
  button.dataset.copied = 'true';
  copyResetTimer = setTimeout(() => {
    button.textContent = button.dataset.defaultLabel;
    delete button.dataset.copied;
  }, 2200);
}

function showSessions(data) {
  if (data.requestedUrl !== $('server-url').value) return;
  const list = $('session-list');
  const snapshot = JSON.stringify([data.requestedUrl, data.report.sessions]);
  if (snapshot === sessionSnapshot) return;
  sessionSnapshot = snapshot;
  const focusedId = sessionIds.get(document.activeElement);
  let nextFocus;
  list.replaceChildren();
  if (!data.report.sessions.length) {
    const empty = document.createElement('p');
    empty.textContent = text.noSessions;
    list.append(empty);
    if (focusedId) $('list-sessions').focus();
    return;
  }
  for (const [index, session] of data.report.sessions.entries()) {
    const card = document.createElement('section');
    const title = document.createElement('strong');
    title.textContent =
      session.deviceName || session.platformName || session.id;
    const details = document.createElement('p');
    details.textContent = [
      session.platformName,
      session.automationName,
      session.id,
    ]
      .filter((value) => value && value !== title.textContent)
      .join(' · ');
    const attach = document.createElement('button');
    attach.type = 'button';
    attach.textContent = text.attach;
    attach.setAttribute(
      'aria-label',
      `${text.attach} · ${index + 1} · ${title.textContent}`,
    );
    sessionIds.set(attach, session.id);
    if (session.id === focusedId) nextFocus = attach;
    attach.onclick = () =>
      send('attachSession', {
        serverUrl: data.requestedUrl,
        sessionId: session.id,
      });
    card.append(title);
    if (details.textContent) card.append(details);
    card.append(attach);
    list.append(card);
  }
  if (focusedId)
    (nextFocus ?? $('list-sessions')).focus({ preventScroll: true });
}

function moveSetupToSettings() {
  const setup = $('setup');
  if (setup.parentElement !== $('advanced') && !setup.open)
    $('advanced').append(setup);
}

function showConnection(data) {
  const status = {
    checking: text.checking,
    connected: text.connected,
    disconnected: text.disconnected,
    invalid: text.invalidUrl,
  };
  const owner = {
    managed: text.managed,
    external: text.external,
    unknown: text.unknown,
  };
  const state = $('connection-state');
  state.textContent = [status[data.status], data.url]
    .filter(Boolean)
    .join(' · ');
  state.title = [owner[data.owner], data.url].filter(Boolean).join(' · ');
  if (data.status === 'connected') moveSetupToSettings();
  $('connection-state').dataset.status = data.status;
  $('server-url').setAttribute(
    'aria-invalid',
    String(data.status === 'invalid'),
  );
}

function showEnvironment(data) {
  const results = $('environment-results');
  results.replaceChildren();
  const labels = {
    ok: text.verified,
    warning: text.warning,
    error: text.actionRequired,
    skipped: text.notChecked,
  };
  for (const item of data.report.items) {
    const row = document.createElement('section');
    row.dataset.status = item.status;
    const title = document.createElement('strong');
    title.textContent = `${item.name}: ${labels[item.status]}`;
    const detail = document.createElement('p');
    detail.textContent = item.detail;
    row.append(title, detail);
    if (item.action) {
      const action = document.createElement('pre');
      action.textContent = item.action;
      row.append(action);
    }
    if (item.remediation && protocol.has(item.remediation)) {
      const fix = document.createElement('button');
      fix.type = 'button';
      fix.textContent = text[item.remediation] || text.fix;
      fix.onclick = () => send(item.remediation);
      row.append(fix);
    }
    results.append(row);
  }
  $('environment').hidden = false;
  const problem = data.report.items.some(
    (item) => item.status === 'warning' || item.status === 'error',
  );
  $('environment').open = problem || $('diagnostic-tools').open;
  $('environment').dataset.status = problem ? 'warning' : 'ok';
  if (data.report.canStart) moveSetupToSettings();
}

let returnFocus;
function focusLoading() {
  const cancel = $('cancel-startup');
  (cancel.hidden || cancel.disabled ? $('loading') : cancel).focus({
    preventScroll: true,
  });
}
$('loading').onkeydown = (event) => {
  const cancel = $('cancel-startup');
  if (event.key === 'Escape' && !cancel.hidden && !cancel.disabled) {
    event.preventDefault();
    cancel.click();
  }
};
function showLoading(data) {
  const main = document.querySelector('main');
  const entering = data.active && $('loading').hidden;
  if (entering && main.contains(document.activeElement))
    returnFocus = document.activeElement;
  const steps = $('startup-steps');
  if (!data.active || entering) steps.hidden = true;
  if (data.step) {
    steps.hidden = false;
    Array.from(steps.children).forEach((item, index) => {
      item.setAttribute(
        'aria-current',
        index + 1 === data.step ? 'step' : 'false',
      );
      item.classList.toggle('done', index + 1 < data.step);
    });
  }
  $('loading').hidden = !data.active;
  $('loading-label').textContent = data.label || text.working;
  main.inert = data.active;
  if (entering) focusLoading();
  if (!data.active && returnFocus) {
    if (returnFocus.isConnected && !returnFocus.disabled)
      returnFocus.focus({ preventScroll: true });
    returnFocus = undefined;
  }
}

function showServer(data) {
  const state = data.running ? `${text.running} — ${data.url}` : text.stopped;
  $('server-state').textContent = `${text.managedProcess}: ${state}`;
  $('stop').disabled = !data.running;
}

function showNotice(data) {
  $('notice').textContent = data.text;
  $('notice').dataset.level = data.level;
  const recovery = $('recovery');
  recovery.replaceChildren();
  for (const { label, type } of data.actions ?? []) {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => {
      send(type);
    };
    recovery.append(button);
  }
  if (data.actions?.length) $('notice').scrollIntoView({ block: 'nearest' });
}

const messageHandlers = {
  windowFocus: (data) => {
    if (focused === data.focused) return;
    focused = data.focused;
    syncPolling();
  },
  presetLoaded: ({ serverUrl, text }) => {
    if (serverUrl !== $('server-url').value) return;
    $('capabilities').open = true;
    $('capability-check').open = true;
    $('validation-input').value = text;
    $('validation-input').oninput();
    $('validation-input').focus();
  },
  storageState: ({ text, presetsEnabled }) => {
    $('preset-tools').hidden = !presetsEnabled;
    $('device-preset').hidden = !presetsEnabled;
    $('storage-state').textContent = text;
  },
  discovery: ({ status, restart }) => {
    $('discovery-state').textContent = status;
    $('discovery-restart').textContent = restart;
    $('discovery-restart').hidden = !restart;
  },
  clipboardState: ({ enabled }) => {
    $('copy-caps').hidden = !enabled;
  },
  portCheck: ({ text }) => {
    $('port-check').hidden = !text;
    $('port-note').textContent = text;
  },
  devices: showDevices,
  restoreServer: watchServer,
  serverUrlValidated: ({ requestedUrl, serverUrl }) => {
    if (
      !pendingUrl ||
      requestedUrl !== pendingUrl ||
      requestedUrl !== $('server-url').value
    )
      return;
    pendingUrl = undefined;
    savedUrl = serverUrl;
    saveState();
  },
  profileSelected: ({ serverUrl }) => {
    resetSessions();
    $('server-url').value = serverUrl;
    $('server-url').onchange();
  },
  sessionsFailed: ({ requestedUrl }) => {
    if (requestedUrl === $('server-url').value) resetSessions();
  },
  sessions: showSessions,
  capabilitiesValidated: (data) => {
    if (data.revision !== revision) return;
    $('validation-input').setAttribute('aria-invalid', String(!data.valid));
    showValidation($('validation-result'), data);
  },
  capabilitiesTemplate: showCapabilities,
  capabilitiesCopied: showCopied,
  connection: showConnection,
  environment: showEnvironment,
  startupState: ({ active }) => {
    $('cancel-startup').hidden = !active;
    $('cancel-startup').disabled = false;
    if (active && !$('loading').hidden) focusLoading();
  },
  loading: showLoading,
  server: showServer,
  notice: showNotice,
};

window.addEventListener('message', ({ data }) => {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    typeof data.type !== 'string' ||
    !Object.hasOwn(messageHandlers, data.type)
  )
    return;
  messageHandlers[data.type](data);
});
send('ready');
if ($('device-tools').open) watchDevices();
