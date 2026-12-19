import { pruneExpiredData } from '../lib/support-code-api.mjs';
import { supportCodeStore } from '../lib/support-code-store.mjs';

export default async function () {
  const deleted = await pruneExpiredData(supportCodeStore());
  console.log(`Removed ${deleted} expired Cleanphone support records.`);
}

export const config = {
  schedule: '@daily'
};
