import { getStore } from '@netlify/blobs';

/** Use Frankfurt explicitly; site-wide Netlify Blobs otherwise defaults to US East. */
export function supportCodeStore() {
  return getStore('cleanphone-support-codes', {
    consistency: 'strong',
    region: 'eu-central-1'
  });
}
