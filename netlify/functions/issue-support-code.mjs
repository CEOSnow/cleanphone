import { issueResponseCode, supportNotReady } from '../lib/support-code-api.mjs';
import { supportCodeStore } from '../lib/support-code-store.mjs';

export default async function (request) {
  if (process.env.SUPPORT_CODES_ENABLED !== 'true') return supportNotReady();
  const supportAgents = Object.fromEntries(
    Object.entries(process.env)
      .filter(([key, value]) => key.startsWith('SUPPORT_AGENT_TOKEN_') && typeof value === 'string')
      .map(([key, value]) => [key.slice('SUPPORT_AGENT_TOKEN_'.length).toLowerCase(), value])
  );
  return issueResponseCode(request, supportCodeStore(), supportAgents);
}

export const config = {
  path: '/admin/v1/support-codes',
  method: 'POST'
};
