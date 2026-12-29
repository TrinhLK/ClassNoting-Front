import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

it('uses the new host for API calls even when synced settings still point to Vercel', async () => {
  const background = readFileSync(path.resolve('extension/src/background.js'), 'utf8');
  const origin = readFileSync(path.resolve('extension/src/app-origin.js'), 'utf8').replace(/^export /gm, '');
  const manifest = JSON.parse(readFileSync(path.resolve('extension/manifest.json'), 'utf8'));
  const syncSettings = { appOrigin: 'https://smart-noting.vercel.app/', autoStart: false, consent: true };
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  const { getSettings, apiFetch } = vm.runInNewContext(
    origin + background.slice(background.indexOf('async function getSettings('), background.indexOf('// Treat concurrent Stop requests')) +
      '\n;({ getSettings, apiFetch })',
    { URL, fetch, chrome: {
      runtime: { getManifest: () => manifest },
      storage: {
        sync: { get: async () => syncSettings },
        session: { get: async () => ({ idToken: 'test-token' }) },
      },
    } },
  );
  await expect(getSettings()).resolves.toEqual({ appOrigin: 'https://noting.io.vn', autoStart: false, consent: true });
  await apiFetch('/api/extension/sessions', undefined, 'GET');
  expect(fetch.mock.calls[0][0]).toBe('https://noting.io.vn/api/extension/sessions');

  syncSettings.appOrigin = 'http://localhost:6789/';
  await expect(getSettings()).resolves.toMatchObject({ appOrigin: 'http://localhost:6789' });
  syncSettings.appOrigin = 'https://noting.io.vn.example.test';
  await expect(getSettings()).resolves.toMatchObject({ appOrigin: 'https://noting.io.vn' });
});


function setupRecorder() {
  const code = readFileSync(path.resolve('extension/src/background.js'), 'utf8');
  const origin = readFileSync(path.resolve('extension/src/app-origin.js'), 'utf8').replace(/^export /gm, '');
  const messages = { addListener: vi.fn() };
  const connections = { addListener: vi.fn() };
  const fetch = vi.fn(async (url: string) => ({
    ok: true,
    json: async () => url.endsWith('/session')
      ? { sessionId: 'session-a', provider: 'meet', startedAt: 1000 }
      : { ok: true, meetingId: 'ext_session-a' },
  }));
  const createTab = vi.fn(async (_options: { url: string }) => ({ id: 42 }));
  const updateTab = vi.fn(async (_id: number, _options: { url?: string }) => ({ id: 42 }));
  const getMediaStreamId = vi.fn(async () => 'tab-stream');
  const external = { addListener: vi.fn() };
  const store: Record<string, unknown> = { idToken: 'test-token', liveTabs: [] };
  vm.runInNewContext(
    origin + code.replace(/^import .*;$/gm, ''),
    {
      URL, URLSearchParams, TextEncoder, crypto, fetch, setTimeout, clearTimeout, setInterval: vi.fn(),
      chrome: {
        runtime: { id: 'a'.repeat(32), getManifest: () => ({ version: '0.7.0' }),
          onMessage: messages, onMessageExternal: external, onConnectExternal: connections },
        storage: {
          sync: { get: async () => ({ autoStart: true, consent: true }) },
          session: { get: async () => store, set: async (data: object) => Object.assign(store, data),
            remove: async (keys: string[]) => { for (const key of keys) delete store[key]; } },
        },
        tabs: {
          create: createTab, update: updateTab,
          get: async (id: number) => id === 9 ? { id, url: 'https://meet.google.com/abc-defg-hij' } : { id },
          sendMessage: vi.fn(async () => ({ ok: true })),
          onRemoved: { addListener: vi.fn() }, onUpdated: { addListener: vi.fn() },
        },
        notifications: { create: vi.fn(async () => 'notification') },
        action: { setBadgeText: vi.fn(async () => {}), setBadgeBackgroundColor: vi.fn(async () => {}) },
        alarms: { create: vi.fn(), onAlarm: { addListener: vi.fn() } },
        tabCapture: { getMediaStreamId },
      },
    },
  );

  const send = (request: object, sender: object = {}) => new Promise((resolve) => {
    messages.addListener.mock.calls[0][0](request, sender, resolve);
  });
  const connect = (id = 42) => {
    const launchUrl = new URL(createTab.mock.calls[0][0].url);
    const postMessage = vi.fn();
    const onMessage = { addListener: vi.fn() };
    connections.addListener.mock.calls[0][0]({
      name: 'classnoting-recorder',
      sender: { tab: { id }, frameId: 0, url: launchUrl.href },
      postMessage, onMessage, onDisconnect: { addListener: vi.fn() },
    });
    const fromRecorder = (message: object) => onMessage.addListener.mock.calls[0][0](message);
    fromRecorder({ type: 'hello', sessionId: 'session-a', launch: launchUrl.searchParams.get('recorderLaunch') });
    return { postMessage, fromRecorder, launchUrl };
  };
  const fromWeb = (request: object) => new Promise((resolve) => {
    external.addListener.mock.calls[0][0](request, {}, resolve);
  });
  return { send, connect, fetch, createTab, updateTab, getMediaStreamId, fromWeb, store };
}

it('starts the selected Meet tab only after a manual click and the linked recorder is ready', async () => {
  const { send, connect, createTab, getMediaStreamId } = setupRecorder();
  await expect(send({ type: 'CN_MEETING_STATE', url: 'https://meet.google.com/abc-defg-hij' }, { tab: { id: 9 } }))
    .resolves.toEqual({ sessionId: 'session-a' });
  expect(createTab).not.toHaveBeenCalled();

  await Promise.all([
    send({ type: 'CN_MANUAL_START', tabId: 9 }),
    send({ type: 'CN_MANUAL_START', tabId: 9 }),
  ]);
  expect(createTab).toHaveBeenCalledOnce();
  expect(getMediaStreamId).not.toHaveBeenCalled();

  const wrongTab = connect(41);
  wrongTab.fromRecorder({ type: 'ready' });
  const recorder = connect();
  expect(recorder.launchUrl.searchParams.get('extensionSessionId')).toBe('session-a');
  expect(recorder.launchUrl.searchParams.get('recorderExtension')).toBe('a'.repeat(32));
  await vi.waitFor(() => expect(recorder.postMessage).toHaveBeenCalledWith({ type: 'connected' }));
  expect(wrongTab.postMessage).not.toHaveBeenCalled();
  recorder.fromRecorder({ type: 'ready' });
  recorder.fromRecorder({ type: 'ready' });
  await vi.waitFor(() => expect(recorder.postMessage).toHaveBeenCalledWith({ type: 'capture', streamId: 'tab-stream' }));
  expect(getMediaStreamId).toHaveBeenCalledExactlyOnceWith({ targetTabId: 9, consumerTabId: 42 });
});

it('acknowledges Stop from either tab only after the linked recorder saves, and allows retry', async () => {
  const { send, connect, fetch } = setupRecorder();
  await send({ type: 'CN_MANUAL_START', tabId: 9 });
  const recorder = connect();
  await vi.waitFor(() => expect(recorder.postMessage).toHaveBeenCalledWith({ type: 'connected' }));
  recorder.fromRecorder({ type: 'ready' });
  await vi.waitFor(() => expect(recorder.postMessage).toHaveBeenCalledWith({ type: 'capture', streamId: 'tab-stream' }));
  recorder.fromRecorder({ type: 'started' });
  await send({ type: 'CN_EVENTS', sessionId: 'session-a', events: [{ kind: 'chat', messages: [{ text: 'last comment' }] }] },
    { tab: { id: 9 } });

  const first = send({ type: 'CN_MANUAL_END', tabId: 42 });
  await vi.waitFor(() => expect(recorder.postMessage).toHaveBeenCalledWith({ type: 'stop' }));
  expect(fetch.mock.calls.map(([url]) => url)).toContain('https://noting.io.vn/api/extension/events');
  recorder.fromRecorder({ type: 'save_failed' });
  await expect(first).resolves.toEqual({ ok: false, reason: 'audio_pending' });

  const second = send({ type: 'CN_MANUAL_END', tabId: 9 });
  const duplicate = send({ type: 'CN_MANUAL_END', tabId: 42 });
  await vi.waitFor(() => expect(recorder.postMessage.mock.calls.filter(([msg]) => msg.type === 'stop')).toHaveLength(2));
  recorder.fromRecorder({ type: 'saved', meetingId: 'ext_session-a' });
  await expect(second).resolves.toEqual({ ok: true, meetingId: 'ext_session-a' });
  await expect(duplicate).resolves.toEqual({ ok: true, meetingId: 'ext_session-a' });
  expect(recorder.postMessage).toHaveBeenCalledWith({ type: 'finished', meetingId: 'ext_session-a' });
  expect(fetch.mock.calls.map(([url]) => url)).not.toContain('https://noting.io.vn/api/extension/end');
});

it('opens the web app without a login, then records the chosen Meet tab in that page once the login arrives', async () => {
  const { send, fromWeb, createTab, updateTab, store } = setupRecorder();
  delete store.idToken;
  await expect(send({ type: 'CN_MANUAL_START', tabId: 9 })).resolves.toEqual({ ok: true, waitingForWeb: true });
  expect(createTab).toHaveBeenCalledOnce();
  expect(updateTab).toHaveBeenLastCalledWith(42, { url: 'https://noting.io.vn/', active: true });

  await fromWeb({ type: 'CLASSNOTING_AUTH', idToken: 'new-token', uid: 'user' });
  await vi.waitFor(() => expect(updateTab).toHaveBeenCalledTimes(2));
  const [tabId, options] = updateTab.mock.calls[1];
  expect(tabId).toBe(42);
  expect(options.url).toMatch(/^https:\/\/noting\.io\.vn\/live\?extensionSessionId=session-a&capture=tab&/);
  expect(createTab).toHaveBeenCalledOnce();

  // A later token refresh must not start another recording.
  await fromWeb({ type: 'CLASSNOTING_AUTH', idToken: 'newer-token', uid: 'user' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(updateTab).toHaveBeenCalledTimes(2);
});

it('stops and saves the web recording even when the last chat cannot be sent', async () => {
  const { send, connect, fetch } = setupRecorder();
  await send({ type: 'CN_MANUAL_START', tabId: 9 });
  const recorder = connect();
  await vi.waitFor(() => expect(recorder.postMessage).toHaveBeenCalledWith({ type: 'connected' }));
  recorder.fromRecorder({ type: 'ready' });
  await vi.waitFor(() => expect(recorder.postMessage).toHaveBeenCalledWith({ type: 'capture', streamId: 'tab-stream' }));
  recorder.fromRecorder({ type: 'started' });
  fetch.mockImplementation(async () => ({ ok: false, status: 401, json: async () => ({}) }) as never);
  await send({ type: 'CN_EVENTS', sessionId: 'session-a', events: [{ kind: 'chat', messages: [{ text: 'last comment' }] }] },
    { tab: { id: 9 } });

  const ended = send({ type: 'CN_MANUAL_END', tabId: 9 });
  await vi.waitFor(() => expect(recorder.postMessage).toHaveBeenCalledWith({ type: 'stop' }), 4000);
  recorder.fromRecorder({ type: 'saved', meetingId: 'ext_session-a' });
  await expect(ended).resolves.toEqual({ ok: true, meetingId: 'ext_session-a', eventsPending: true });
});
