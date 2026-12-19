import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const CHALLENGE_LIFETIME_MS = 30 * 60 * 1000;
const RESPONSE_CODE_LIFETIME_MS = 10 * 60 * 1000;
const MAX_BAD_CODES = 5;
const MAX_CHALLENGES_PER_HOUR = 5;
const MAX_BODY_BYTES = 4096;
const CAS_RETRIES = 10;

export async function createChallenge(request, store, now = () => Date.now()) {
  try {
    const body = await readJson(request);
    const installationId = requiredId(body.installationId, 'installationId');
    const groupId = requiredId(body.groupId, 'groupId');
    const lockSessionId = requiredId(body.lockSessionId, 'lockSessionId');
    const currentTime = now();
    const rateKey = `rate:${sha256(installationId)}`;

    await updateJson(store, rateKey, (previous) => {
      const recent = (previous?.requestTimes ?? [])
        .filter((timestamp) => Number.isSafeInteger(timestamp) && timestamp > currentTime - 60 * 60 * 1000);
      if (recent.length >= MAX_CHALLENGES_PER_HOUR) throw new ApiError(429, 'too_many_requests');
      return { changed: true, value: { requestTimes: [...recent, currentTime] }, result: true };
    });

    const reference = await saveNewChallenge(store, {
      installationId,
      groupId,
      lockSessionId,
      createdAtMillis: currentTime,
      expiresAtMillis: currentTime + CHALLENGE_LIFETIME_MS,
      status: 'waiting',
      badCodeAttempts: 0,
      codeHash: null,
      codeExpiresAtMillis: 0,
      approvedAtMillis: 0,
      supportAgentId: null
    });
    const challenge = await getJson(store, challengeKey(reference));
    return jsonResponse(201, { reference, expiresAtMillis: challenge.expiresAtMillis });
  } catch (error) {
    return errorResponse(error);
  }
}

export function supportNotReady() {
  return jsonResponse(503, { error: 'support_not_ready' });
}

export async function issueResponseCode(request, store, rawAgents, now = () => Date.now()) {
  try {
    const agents = parseAgents(rawAgents);
    const agentId = authenticateAgent(request, agents);
    if (!agentId) return jsonResponse(401, { error: 'not_authorized' });

    const body = await readJson(request);
    const reference = requiredReference(body.reference);
    const currentTime = now();
    const key = challengeKey(reference);
    const responseCode = await updateJson(store, key, (challenge) => {
      if (!challenge || !['waiting', 'issued'].includes(challenge.status) || challenge.expiresAtMillis <= currentTime) {
        return { changed: false, value: null, result: null };
      }
      const code = String(randomInt(0, 100_000_000)).padStart(8, '0');
      const next = {
        ...challenge,
        codeHash: hashCode(challenge, code),
        codeExpiresAtMillis: currentTime + RESPONSE_CODE_LIFETIME_MS,
        badCodeAttempts: 0,
        status: 'issued',
        supportAgentId: agentId
      };
      return { changed: true, value: next, result: code };
    });

    if (!responseCode) return jsonResponse(404, { error: 'request_not_available' });
    return jsonResponse(201, {
      responseCode,
      expiresAtMillis: currentTime + RESPONSE_CODE_LIFETIME_MS
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function verifyResponseCode(request, store, now = () => Date.now()) {
  try {
    const body = await readJson(request);
    const reference = requiredReference(body.reference);
    const installationId = requiredId(body.installationId, 'installationId');
    const groupId = requiredId(body.groupId, 'groupId');
    const lockSessionId = requiredId(body.lockSessionId, 'lockSessionId');
    const responseCode = typeof body.responseCode === 'string' ? body.responseCode.trim() : '';
    const currentTime = now();

    const approved = await updateJson(store, challengeKey(reference), (challenge) => {
      if (!sameLock(challenge, installationId, groupId, lockSessionId)) {
        return { changed: false, value: challenge, result: false };
      }
      const submittedHash = hashCode(challenge, responseCode);
      if (challenge.status === 'approved' &&
          challenge.codeExpiresAtMillis > currentTime &&
          safeHashEqual(challenge.codeHash, submittedHash)) {
        return { changed: false, value: challenge, result: true };
      }
      if (challenge.status !== 'issued' ||
          challenge.expiresAtMillis <= currentTime ||
          challenge.codeExpiresAtMillis <= currentTime ||
          challenge.badCodeAttempts >= MAX_BAD_CODES) {
        return { changed: false, value: challenge, result: false };
      }

      if (!safeHashEqual(challenge.codeHash, submittedHash)) {
        const badCodeAttempts = challenge.badCodeAttempts + 1;
        return {
          changed: true,
          value: {
            ...challenge,
            badCodeAttempts,
            status: badCodeAttempts >= MAX_BAD_CODES ? 'locked' : challenge.status
          },
          result: false
        };
      }

      return {
        changed: true,
        value: { ...challenge, status: 'approved', approvedAtMillis: currentTime },
        result: true
      };
    });
    return jsonResponse(200, { approved: Boolean(approved) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function pruneExpiredData(store, now = () => Date.now()) {
  const currentTime = now();
  const { blobs } = await store.list();
  let deleted = 0;
  for (const blob of blobs) {
    const value = await getJson(store, blob.key);
    if (!value) continue;
    const lastActivity = blob.key.startsWith('rate:')
      ? Math.max(...(value.requestTimes ?? [0]))
      : value.createdAtMillis ?? 0;
    if (lastActivity < currentTime - 7 * 24 * 60 * 60 * 1000) {
      await store.delete(blob.key);
      deleted += 1;
    }
  }
  return deleted;
}

async function saveNewChallenge(store, challenge) {
  for (let attempt = 0; attempt < CAS_RETRIES; attempt += 1) {
    const reference = randomBytes(5).toString('hex').toUpperCase();
    const result = await store.setJSON(challengeKey(reference), { reference, ...challenge }, { onlyIfNew: true });
    if (result.modified) return reference;
  }
  throw new ApiError(503, 'could_not_create_request');
}

async function updateJson(store, key, update) {
  for (let attempt = 0; attempt < CAS_RETRIES; attempt += 1) {
    const entry = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
    const current = entry?.data ?? null;
    const change = update(current);
    if (!change.changed) return change.result;

    const result = entry
      ? await store.setJSON(key, change.value, { onlyIfMatch: entry.etag })
      : await store.setJSON(key, change.value, { onlyIfNew: true });
    if (result.modified) return change.result;
  }
  throw new ApiError(503, 'storage_busy');
}

async function getJson(store, key) {
  return await store.get(key, { type: 'json', consistency: 'strong' });
}

function sameLock(challenge, installationId, groupId, lockSessionId) {
  return Boolean(challenge) &&
    challenge.installationId === installationId &&
    challenge.groupId === groupId &&
    challenge.lockSessionId === lockSessionId;
}

function hashCode(challenge, code) {
  return sha256(`${challenge.reference}|${challenge.installationId}|${challenge.groupId}|${challenge.lockSessionId}|${code}`);
}

function challengeKey(reference) {
  return `challenge:${reference}`;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function safeHashEqual(expectedHex, receivedHex) {
  if (typeof expectedHex !== 'string' || typeof receivedHex !== 'string' ||
      !/^[a-f0-9]{64}$/.test(expectedHex) || !/^[a-f0-9]{64}$/.test(receivedHex)) return false;
  return timingSafeEqual(Buffer.from(expectedHex, 'hex'), Buffer.from(receivedHex, 'hex'));
}

function parseAgents(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) throw new ApiError(503, 'support_not_configured');
    try { parsed = JSON.parse(raw); } catch { throw new ApiError(503, 'support_not_configured'); }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ApiError(503, 'support_not_configured');
  const agents = new Map(Object.entries(parsed));
  if (agents.size === 0 || [...agents].some(([id, token]) =>
      !/^[A-Za-z0-9._-]{1,64}$/.test(id) || typeof token !== 'string' || token.length < 32)) {
    throw new ApiError(503, 'support_not_configured');
  }
  return agents;
}

function authenticateAgent(request, agents) {
  const authorization = request.headers.get('authorization') ?? '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!token) return null;
  for (const [agentId, expected] of agents) {
    const suppliedBytes = Buffer.from(token);
    const expectedBytes = Buffer.from(expected);
    if (suppliedBytes.length === expectedBytes.length && suppliedBytes.length > 0 &&
        timingSafeEqual(suppliedBytes, expectedBytes)) return agentId;
  }
  return null;
}

async function readJson(request) {
  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) throw new ApiError(413, 'request_too_large');
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new ApiError(400, 'invalid_request');
  }
}

function requiredId(value, field) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value)) {
    throw new ApiError(400, `invalid_${field}`);
  }
  return value;
}

function requiredReference(value) {
  if (typeof value !== 'string' || !/^[A-F0-9]{10}$/.test(value)) {
    throw new ApiError(400, 'invalid_reference');
  }
  return value;
}

function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function errorResponse(error) {
  if (error instanceof ApiError) return jsonResponse(error.status, { error: error.code });
  console.error('Unexpected Cleanphone support API error:', error);
  return jsonResponse(500, { error: 'internal_error' });
}

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export const supportCodeLimits = Object.freeze({
  challengeLifetimeMillis: CHALLENGE_LIFETIME_MS,
  responseCodeLifetimeMillis: RESPONSE_CODE_LIFETIME_MS,
  maxBadCodes: MAX_BAD_CODES,
  maxChallengesPerHour: MAX_CHALLENGES_PER_HOUR
});
