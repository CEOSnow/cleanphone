import assert from 'node:assert/strict';
import test from 'node:test';
import issueHandler from '../functions/issue-support-code.mjs';
import challengeHandler from '../functions/support-challenges.mjs';
import verifyHandler from '../functions/verify-support-code.mjs';
import { createChallenge, issueResponseCode, pruneExpiredData, verifyResponseCode } from './support-code-api.mjs';

class MemoryStore {
  constructor() {
    this.items = new Map();
    this.version = 0;
  }

  async getWithMetadata(key) {
    const entry = this.items.get(key);
    if (!entry) return null;
    return { data: structuredClone(entry.value), etag: entry.etag };
  }

  async get(key) {
    const entry = this.items.get(key);
    return entry ? structuredClone(entry.value) : null;
  }

  async setJSON(key, value, options = {}) {
    const old = this.items.get(key);
    if (options.onlyIfNew && old) return { modified: false };
    if (options.onlyIfMatch && old?.etag !== options.onlyIfMatch) return { modified: false };
    this.version += 1;
    this.items.set(key, { value: structuredClone(value), etag: `etag-${this.version}` });
    return { modified: true, etag: `etag-${this.version}` };
  }

  async delete(key) {
    this.items.delete(key);
  }

  async list() {
    return { blobs: [...this.items.keys()].map((key) => ({ key })) };
  }
}

const AGENTS = JSON.stringify({
  'support-test': 'test-token-long-enough-to-pass-server-validation-123456'
});

function request(path, body, token = null) {
  return new Request(`https://cleanphone-mobile.com${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  });
}

async function responseJson(response) {
  return { status: response.status, body: await response.json() };
}

test('Netlify support code is bound to the exact install, group, and lock session', async () => {
  const store = new MemoryStore();
  let now = 1_800_000_000_000;
  const create = await responseJson(await createChallenge(request('/v1/support/challenges', {
    installationId: 'install-1', groupId: 'group-1', lockSessionId: 'lock-1'
  }), store, () => now));
  assert.equal(create.status, 201);

  const publicUser = await responseJson(await issueResponseCode(request('/admin/v1/support-codes', {
    reference: create.body.reference
  }), store, AGENTS, () => now));
  assert.equal(publicUser.status, 401);

  const issued = await responseJson(await issueResponseCode(request('/admin/v1/support-codes', {
    reference: create.body.reference
  }, 'test-token-long-enough-to-pass-server-validation-123456'), store, AGENTS, () => now));
  assert.equal(issued.status, 201);
  assert.match(issued.body.responseCode, /^\d{8}$/);

  const wrongGroup = await responseJson(await verifyResponseCode(request('/v1/support/challenges/verify', {
    installationId: 'install-1', groupId: 'group-2', lockSessionId: 'lock-1',
    reference: create.body.reference, responseCode: issued.body.responseCode
  }), store, () => now));
  assert.equal(wrongGroup.body.approved, false);

  const wrongInstall = await responseJson(await verifyResponseCode(request('/v1/support/challenges/verify', {
    installationId: 'install-2', groupId: 'group-1', lockSessionId: 'lock-1',
    reference: create.body.reference, responseCode: issued.body.responseCode
  }), store, () => now));
  assert.equal(wrongInstall.body.approved, false);

  const success = await responseJson(await verifyResponseCode(request('/v1/support/challenges/verify', {
    installationId: 'install-1', groupId: 'group-1', lockSessionId: 'lock-1',
    reference: create.body.reference, responseCode: issued.body.responseCode
  }), store, () => now));
  assert.equal(success.body.approved, true);

  const safeRetry = await responseJson(await verifyResponseCode(request('/v1/support/challenges/verify', {
    installationId: 'install-1', groupId: 'group-1', lockSessionId: 'lock-1',
    reference: create.body.reference, responseCode: issued.body.responseCode
  }), store, () => now));
  assert.equal(safeRetry.body.approved, true);
});

test('Netlify support code expires and limits wrong attempts', async () => {
  const store = new MemoryStore();
  let now = 1_800_000_000_000;
  const create = await responseJson(await createChallenge(request('/v1/support/challenges', {
    installationId: 'install-1', groupId: 'group-1', lockSessionId: 'lock-1'
  }), store, () => now));
  const issued = await responseJson(await issueResponseCode(request('/admin/v1/support-codes', {
    reference: create.body.reference
  }, 'test-token-long-enough-to-pass-server-validation-123456'), store, AGENTS, () => now));

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const wrong = await responseJson(await verifyResponseCode(request('/v1/support/challenges/verify', {
      installationId: 'install-1', groupId: 'group-1', lockSessionId: 'lock-1',
      reference: create.body.reference, responseCode: '00000000'
    }), store, () => now));
    assert.equal(wrong.body.approved, false);
  }

  const afterLimit = await responseJson(await verifyResponseCode(request('/v1/support/challenges/verify', {
    installationId: 'install-1', groupId: 'group-1', lockSessionId: 'lock-1',
    reference: create.body.reference, responseCode: issued.body.responseCode
  }), store, () => now));
  assert.equal(afterLimit.body.approved, false);

  now += 8 * 24 * 60 * 60 * 1000;
  assert.equal(await pruneExpiredData(store, () => now), 2);
});

test('Netlify support agent can replace a code that was lost', async () => {
  const store = new MemoryStore();
  const now = () => 1_800_000_000_000;
  const create = await responseJson(await createChallenge(request('/v1/support/challenges', {
    installationId: 'install-1', groupId: 'group-1', lockSessionId: 'lock-1'
  }), store, now));
  const issueRequest = () => issueResponseCode(request('/admin/v1/support-codes', {
    reference: create.body.reference
  }, 'test-token-long-enough-to-pass-server-validation-123456'), store, AGENTS, now);
  const first = await responseJson(await issueRequest());
  const replacement = await responseJson(await issueRequest());

  const oldCode = await responseJson(await verifyResponseCode(request('/v1/support/challenges/verify', {
    installationId: 'install-1', groupId: 'group-1', lockSessionId: 'lock-1',
    reference: create.body.reference, responseCode: first.body.responseCode
  }), store, now));
  assert.equal(oldCode.body.approved, false);

  const newCode = await responseJson(await verifyResponseCode(request('/v1/support/challenges/verify', {
    installationId: 'install-1', groupId: 'group-1', lockSessionId: 'lock-1',
    reference: create.body.reference, responseCode: replacement.body.responseCode
  }), store, now));
  assert.equal(newCode.body.approved, true);
});

test('challenge requests are rate limited per app installation', async () => {
  const store = new MemoryStore();
  const now = () => 1_800_000_000_000;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = await createChallenge(request('/v1/support/challenges', {
      installationId: 'install-1', groupId: `group-${attempt}`, lockSessionId: `lock-${attempt}`
    }), store, now);
    assert.equal(result.status, 201);
  }
  const limited = await createChallenge(request('/v1/support/challenges', {
    installationId: 'install-1', groupId: 'group-6', lockSessionId: 'lock-6'
  }), store, now);
  assert.equal(limited.status, 429);
});

test('Netlify endpoints stay closed until support is explicitly enabled', async () => {
  const previous = process.env.SUPPORT_CODES_ENABLED;
  delete process.env.SUPPORT_CODES_ENABLED;
  try {
    const body = JSON.stringify({ reference: '0123456789' });
    const request = () => new Request('https://cleanphone-mobile.com/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body
    });

    assert.equal((await challengeHandler(request())).status, 503);
    assert.equal((await issueHandler(request())).status, 503);
    assert.equal((await verifyHandler(request())).status, 503);
  } finally {
    if (previous === undefined) delete process.env.SUPPORT_CODES_ENABLED;
    else process.env.SUPPORT_CODES_ENABLED = previous;
  }
});
