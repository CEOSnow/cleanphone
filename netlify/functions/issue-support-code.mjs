import { issueResponseCode, supportNotReady } from '../lib/support-code-api.mjs';
import { supportCodeStore } from '../lib/support-code-store.mjs';

export default async function (request) {
  if (process.env.SUPPORT_CODES_ENABLED !== 'true') return supportNotReady();
  return issueResponseCode(request, supportCodeStore(), process.env.SUPPORT_AGENTS_JSON);
}

export const config = {
  path: '/admin/v1/support-codes',
  method: 'POST'
};
