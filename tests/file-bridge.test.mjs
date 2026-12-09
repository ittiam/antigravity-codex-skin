import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  discoverOpenWithApps,
  fileUriToPath,
  isWindowsRunnableFile,
  normalizeFileUri,
  parseUriAnchor,
  pathToNativeFileUri,
  savePastedText,
  startFileBridge
} from '../daemon/file-bridge.mjs';

test('parseUriAnchor handles hash and trailing line anchors', () => {
  assert.deepEqual(parseUriAnchor('file:///c%3A/Users/a.ts#L10'), {
    uri: 'file:///c%3A/Users/a.ts',
    line: 10,
    column: null
  });
  assert.deepEqual(parseUriAnchor('file:///c%3A/Users/a.ts#L10:C2'), {
    uri: 'file:///c%3A/Users/a.ts',
    line: 10,
    column: 2
  });
  assert.deepEqual(parseUriAnchor('file:///c%3A/Users/a.ts:12:3'), {
    uri: 'file:///c%3A/Users/a.ts',
    line: 12,
    column: 3
  });
  assert.deepEqual(parseUriAnchor('file:///c%3A/Users/README.md#L5-L8'), {
    uri: 'file:///c%3A/Users/README.md',
    line: 5,
    column: null
  });
  assert.deepEqual(parseUriAnchor('file:///c%3A/Users/README.md#section'), {
    uri: 'file:///c%3A/Users/README.md#section',
    line: null,
    column: null
  });
});

test('native file URIs round-trip Windows paths and spaces', () => {
  const uri = pathToNativeFileUri('C:\\Users\\PC\\a b\\中文.ts');
  assert.equal(uri, 'file:///c%3A/Users/PC/a%20b/%E4%B8%AD%E6%96%87.ts');
  assert.equal(normalizeFileUri('file:///C:/Users/PC/a%20b.txt'), 'file:///c%3A/Users/PC/a%20b.txt');
  assert.equal(fileUriToPath(uri), 'c:\\Users\\PC\\a b\\中文.ts');
  assert.equal(isWindowsRunnableFile('C:\\tmp\\setup.exe'), true);
  assert.equal(isWindowsRunnableFile('C:\\tmp\\notes.md'), false);
});

test('open-with detection exposes a discovered editor without launching it', () => {
  const env = {
    LOCALAPPDATA: 'C:\\Users\\PC\\AppData\\Local',
    PROGRAMFILES: 'C:\\Program Files',
    PATH: ''
  };
  const cursor = path.join(env.LOCALAPPDATA, 'Programs', 'cursor', 'Cursor.exe');
  const apps = discoverOpenWithApps({
    platform: 'win32',
    env,
    exists: (candidate) => candidate === cursor,
    refresh: true
  });
  assert.ok(apps.some((app) => app.id === 'cursor' && app.style === 'vscode'));
  assert.ok(apps.some((app) => app.id === 'default'));
  assert.ok(apps.some((app) => app.id === 'explorer'));
});

test('savePastedText writes a private text file under the data directory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-forest-paste-'));
  try {
    const result = await savePastedText(Buffer.from('hello').toString('base64'), { dataDir: dir });
    assert.equal(result.mode, 'mention');
    assert.equal(result.kind, 'file');
    assert.equal(result.name.endsWith('.txt'), true);
    assert.equal(fs.readFileSync(result.path, 'utf8'), 'hello');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file bridge rejects bad tokens and serves token-guarded RPC', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-forest-bridge-'));
  const bridge = await startFileBridge({ dataDir: dir });
  try {
    const denied = await fetch(`http://127.0.0.1:${bridge.port}/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ag-forest-token': 'wrong' },
      body: JSON.stringify({ method: 'file.openWithList' })
    });
    assert.equal(denied.status, 403);

    const listed = await fetch(`http://127.0.0.1:${bridge.port}/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ag-forest-token': bridge.token },
      body: JSON.stringify({ method: 'file.openWithList' })
    });
    const listPayload = await listed.json();
    assert.equal(listPayload.ok, true);
    assert.ok(Array.isArray(listPayload.apps));

    const saved = await fetch(`http://127.0.0.1:${bridge.port}/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ag-forest-token': bridge.token },
      body: JSON.stringify({
        method: 'file.savePastedText',
        base64: Buffer.from('bridge text').toString('base64')
      })
    });
    const savedPayload = await saved.json();
    assert.equal(savedPayload.ok, true);
    assert.equal(fs.readFileSync(savedPayload.path, 'utf8'), 'bridge text');
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file bridge serves accounts RPC backed by the migrated agy store', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-forest-accounts-'));
  const bridge = await startFileBridge({ dataDir: dir });
  try {
    const rpc = (method, extra = {}) => fetch(`http://127.0.0.1:${bridge.port}/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ag-forest-token': bridge.token },
      body: JSON.stringify({ method, ...extra })
    });

    const list = await (await rpc('accounts.list')).json();
    assert.equal(typeof list.activeId, 'string');
    assert.ok(Array.isArray(list.accounts));
    assert.equal(typeof list.vaultSupported, 'boolean');

    const rename = await (await rpc('accounts.rename', { accountId: 'acct-nope', alias: 'x' })).json();
    assert.equal(rename.ok, false);

    const remove = await (await rpc('accounts.remove', { accountId: 'acct-nope' })).json();
    assert.equal(remove.ok, false);
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
