import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BlobsRequestStore } from '../../netlify/functions/mcp.js';

test('independent hosted stores use a conditional claim and do not steal an interrupted operation', async () => {
  const entries = new Map();
  const claims = {
    async setJSON(key, value, options) {
      assert.deepEqual(options, { onlyIfNew: true });
      if (entries.has(key)) return { modified: false };
      entries.set(key, value);
      return { modified: true, etag: 'synthetic-etag' };
    },
    async delete(key) { entries.delete(key); },
  };
  const first = new BlobsRequestStore({ store: {}, claims });
  const second = new BlobsRequestStore({ store: {}, claims });
  assert.deepEqual(await Promise.all([first.claim('buyer'), second.claim('buyer')]), [true, false]);
  entries.get('buyer').claimedAt = 0;
  assert.equal(await second.claim('buyer'), false);
  await first.release('buyer');
  assert.equal(await second.claim('buyer'), true);
});

test('hosted storage errors do not grant a claim', async () => {
  const store = new BlobsRequestStore({ store: {}, claims: { async setJSON() { throw new Error('Unavailable'); } } });
  await assert.rejects(store.claim('buyer'), /Unavailable/);
});
