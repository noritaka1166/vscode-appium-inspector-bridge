(() => {
  const config = __INSPECTOR_STORAGE__;
  const restoreError =
    __BRIDGE_LANGUAGE__ === 'ja'
      ? 'Inspector の保存設定を復元できませんでした。'
      : 'Could not restore saved Inspector settings.';
  const parentOrigin = globalThis.document?.referrer
    ? new URL(globalThis.document.referrer).origin
    : '*';
  // Supply the official Inspector builder state locally, without a navigation or session start.
  if (config.device) {
    const url = new URL(location.href);
    url.searchParams.set(
      'state',
      JSON.stringify({
        serverType: 'remote',
        server: {
          remote: {
            hostname: location.hostname,
            port: location.port,
            path: config.device.path,
            ssl: false,
          },
        },
        caps: Object.entries(config.device.caps).map(([name, value]) => ({
          id: name,
          name,
          value,
          type: 'text',
          enabled: true,
        })),
      }),
    );
    history.replaceState(history.state, '', url);
  }
  const keys = config.keys;
  // Keep Inspector's working copy scoped to this tab. Only the host persists selected keys.
  const storage = window.sessionStorage;
  Object.defineProperty(window, 'localStorage', { value: storage });
  const proto = Storage.prototype;
  const set = proto.setItem,
    remove = proto.removeItem,
    clear = proto.clear;
  // Only rewrite the remote server endpoint, never capability values or cloud settings.
  function endpoint(key, text, from, to) {
    if (!['SAVED_SESSIONS', 'SESSION_SERVER_PARAMS'].includes(key)) return text;
    const value = JSON.parse(text);
    const servers =
      key === 'SAVED_SESSIONS' ? value.map((item) => item.server) : [value];
    for (const server of servers) {
      const remote = server?.remote;
      if (
        remote &&
        ['127.0.0.1', 'localhost', '::1', '[::1]', undefined, ''].includes(
          remote.hostname,
        ) &&
        String(remote.port) === from
      )
        remote.port = to;
    }
    return JSON.stringify(value);
  }
  try {
    for (const key of keys) {
      if (Object.hasOwn(config.values, key))
        set.call(
          storage,
          key,
          endpoint(key, config.values[key], config.upstreamPort, location.port),
        );
      else remove.call(storage, key);
    }
    if (config.temporary) return;
    function save(changed) {
      const values = {};
      for (const key of changed) {
        const value = storage.getItem(key);
        values[key] =
          value === null
            ? null
            : endpoint(key, value, location.port, config.upstreamPort);
      }
      parent.postMessage(
        { bridge: config.token, type: 'saveSettings', values },
        parentOrigin,
      );
    }
    proto.setItem = function (key, value) {
      const name = String(key);
      const tracked = this === storage && keys.includes(name);
      const previous = tracked ? storage.getItem(name) : null;
      set.call(this, name, value);
      if (tracked && storage.getItem(name) !== previous) save([name]);
    };
    proto.removeItem = function (key) {
      const name = String(key);
      const tracked =
        this === storage &&
        keys.includes(name) &&
        storage.getItem(name) !== null;
      remove.call(this, name);
      if (tracked) save([name]);
    };
    proto.clear = function () {
      const removed =
        this === storage
          ? keys.filter((key) => storage.getItem(key) !== null)
          : [];
      clear.call(this);
      if (removed.length) save(removed);
    };
  } catch {
    parent.postMessage(
      { bridge: config.token, type: 'error', text: restoreError },
      parentOrigin,
    );
  }
})();
