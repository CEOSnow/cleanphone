const apiUrl = process.env.CLEANPHONE_SUPPORT_API_URL?.trim().replace(/\/$/, '');
const agentToken = process.env.CLEANPHONE_SUPPORT_AGENT_TOKEN;
const reference = process.argv[2]?.trim();

if (!apiUrl?.startsWith('https://') || !agentToken || !reference) {
  console.error('Set CLEANPHONE_SUPPORT_API_URL and CLEANPHONE_SUPPORT_AGENT_TOKEN, then run: npm run issue-code -- REQUEST-CODE');
  process.exit(2);
}

const response = await fetch(`${apiUrl}/admin/v1/support-codes`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${agentToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  },
  body: JSON.stringify({ reference })
});

const result = await response.json().catch(() => ({}));
if (!response.ok) {
  console.error(`Support code was not created (${response.status}): ${result.error ?? 'service error'}`);
  process.exit(1);
}

console.log(`One-time response code: ${result.responseCode}`);
console.log(`Expires at (server time): ${new Date(result.expiresAtMillis).toISOString()}`);
