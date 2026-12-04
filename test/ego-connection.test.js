import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chromium } from 'playwright';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { egoEndpoint, egoProfileDirectory, withBrowser } from '../lib/browser.js';

async function egoFixture(t) {
  const localAppData = await mkdtemp(join(tmpdir(), 'wb-ego-'));
  t.after(() => rm(localAppData, { recursive: true, force: true }));
  const profile = join(localAppData, 'Citro Labs', 'ego lite', 'User Data');
  await mkdir(profile, { recursive: true });
  return { localAppData, profile, portFile: join(profile, 'DevToolsActivePort') };
}

test('reads only the local Ego Lite profile debugging endpoint', async t => {
  const { localAppData, profile, portFile } = await egoFixture(t);
  const env = { LOCALAPPDATA: localAppData };
  await writeFile(join(localAppData, 'DevToolsActivePort'), '9222\n/devtools/browser');
  assert.equal(egoProfileDirectory(env), profile);
  await assert.rejects(egoEndpoint(env), { status: 503, message: /Ego Lite.*远程调试/u });
  await writeFile(portFile, '9225\n/devtools/browser/ab-cd');
  assert.equal(await egoEndpoint(env), 'ws://127.0.0.1:9225/devtools/browser/ab-cd');
  await writeFile(portFile, '9225\nws://example.test/devtools/browser');
  await assert.rejects(egoEndpoint(env), { status: 503 });
});

test('collection reuses the Ego Lite connection until it disconnects', async t => {
  const { localAppData, portFile } = await egoFixture(t);
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = localAppData;
  t.after(() => {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
  });
  await writeFile(portFile, '9225\n/devtools/browser/ab-cd');
  const page = { url: () => 'about:blank' };
  const connect = t.mock.method(chromium, 'connectOverCDP', async () =>
    Object.assign(new EventEmitter(), { isConnected: () => true, contexts: () => [{ pages: () => [page] }] }));
  await withBrowser(async tab => {
    assert.equal(tab, page);
    await assert.rejects(withBrowser(() => {}), { status: 409 });
  });
  await assert.rejects(withBrowser(() => { throw Error('collection failure'); }), /collection failure/);
  await withBrowser(tab => assert.equal(tab, page));
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(connect.mock.calls[0].arguments[0], 'ws://127.0.0.1:9225/devtools/browser/ab-cd');
  (await connect.mock.calls[0].result).emit('disconnected');
  await withBrowser(tab => assert.equal(tab, page));
  assert.equal(connect.mock.callCount(), 2);
});
