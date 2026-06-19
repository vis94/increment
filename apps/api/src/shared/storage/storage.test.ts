import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalStorageProvider } from './local-storage.provider';

test('LocalStorageProvider writes the bytes and returns a public /uploads URL', async () => {
  const dir = path.join(os.tmpdir(), `inc-storage-${process.pid}`);
  const prevDir = process.env.STORAGE_LOCAL_DIR;
  const prevUrl = process.env.PUBLIC_API_URL;
  process.env.STORAGE_LOCAL_DIR = dir;
  process.env.PUBLIC_API_URL = 'http://localhost:3000';
  try {
    const provider = new LocalStorageProvider();
    const data = Buffer.from('hello-bytes');
    const { url } = await provider.put({
      key: 'events/org1/abc.png',
      data,
      contentType: 'image/png',
    });
    assert.equal(url, 'http://localhost:3000/uploads/events/org1/abc.png');
    assert.deepEqual(await readFile(path.join(dir, 'events/org1/abc.png')), data);
  } finally {
    await rm(dir, { recursive: true, force: true });
    process.env.STORAGE_LOCAL_DIR = prevDir;
    process.env.PUBLIC_API_URL = prevUrl;
  }
});
