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
    origin + background.slice(background.indexOf('async function getSettings('), background.indexOf('// Kết thúc 1 session')) +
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

it('manual start without a provider uses the API provider so Meet mic gating stays enabled', async () => {
  const code = readFileSync(path.resolve('extension/src/background.js'), 'utf8');
  const startAudioCapture = vi.fn().mockResolvedValue(undefined);
  const tabs = new Map();
  const create = vm.runInNewContext(
    code.slice(code.indexOf('async function tryEnsureSession('), code.indexOf('async function ensureSession(')) + '\ntryEnsureSession',
    {
      getSettings: async () => ({autoStart:false, consent:false}),
      getAuth: async () => ({uid:'u'}), tabs,
      apiFetch: async () => ({ok:true, json:async () => ({sessionId:'s', provider:'meet', startedAt:1000})}),
      persistTabs: vi.fn(), setBadge: vi.fn(), pushSession: vi.fn(), startAudioCapture,
    },
  );
  await expect(create(9, {url:'https://meet.google.com/abc-defg-hij'}, {manual:true})).resolves.toMatchObject({sessionId:'s'});
  expect(startAudioCapture).toHaveBeenCalledWith(9, 's', 'meet');
  expect(tabs.get(9).provider).toBe('meet');
});

it('opens the web tab recorder for the same metadata session and reuses its tab', async () => {
  const code = readFileSync(path.resolve('extension/src/background.js'), 'utf8');
  const tabs = new Map([[9, { sessionId: 'session-a' }]]);
  const createTab = vi.fn(async () => ({ id: 42 }));
  const updateTab = vi.fn();
  const create = vm.runInNewContext(
    code.slice(code.indexOf('async function startAudioCapture('), code.indexOf('\nasync function stopAudioCapture')) + '\nstartAudioCapture',
    { tabs, URLSearchParams, getSettings: async () => ({appOrigin:'https://noting.io.vn'}), setAudioState: vi.fn(), persistTabs: vi.fn(),
      chrome: { tabs: { create: createTab, get: async () => ({id:42}), update: updateTab } },
    },
  );
  await create(9, 'session-a');
  expect(createTab).toHaveBeenCalledWith({url:'https://noting.io.vn/live?extensionSessionId=session-a&capture=tab'});
  await create(9, 'session-a');
  expect(createTab).toHaveBeenCalledOnce();
  expect(updateTab).toHaveBeenCalledWith(42, {active:true});
});
