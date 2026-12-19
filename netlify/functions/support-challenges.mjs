import { createChallenge, supportNotReady } from '../lib/support-code-api.mjs';
import { supportCodeStore } from '../lib/support-code-store.mjs';

export default async function (request) {
  if (process.env.SUPPORT_CODES_ENABLED !== 'true') return supportNotReady();
  return createChallenge(request, supportCodeStore());
}

export const config = {
  path: '/v1/support/challenges',
  method: 'POST'
};
