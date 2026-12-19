# Cleanphone public site and support-code API

The site remains a small static page. Netlify builds it into `dist/` and also deploys the support-code functions from `netlify/functions/`. Support records use Netlify Blobs in Frankfurt (`eu-central-1`) with strong consistency; every function opens the same explicit region.

## Support-code flow

- `POST /v1/support/challenges` creates a request code bound to one app installation, group, and current group-lock session.
- `POST /admin/v1/support-codes` creates an eight-digit response code for Cleanphone Support.
- `POST /v1/support/challenges/verify` checks and consumes that code.
- A scheduled function removes old request records. Codes expire after 10 minutes, requests after 30 minutes, and five wrong guesses close the request.

The API stores only a hash of the response code. The app has no support secret. After approval, the app still checks that the same group lock is active before clearing its lock fields; opening limits and counters are not changed.

## Netlify setup still needed

1. Connect the Netlify site for `cleanphone-mobile.com` to this GitHub repository and deploy it.
2. Keep `SUPPORT_CODES_ENABLED` unset until the support workflow and privacy notice are approved.
3. In Netlify environment variables, set `SUPPORT_AGENTS_JSON` to a JSON object mapping each support agent ID to a separate random secret of at least 32 characters. Set it for the **Functions runtime only**; never put agent tokens in site JavaScript, build output, or GitHub.
4. After the support workflow and privacy notice are ready, set `SUPPORT_CODES_ENABLED=true` for the **Functions runtime only**.
5. Give the app the API base URL `https://cleanphone-mobile.com` when building: `-PcleanphoneSupportApiUrl=https://cleanphone-mobile.com`.
6. Build and install that app version, then test request-code creation, support issuance, expiry, wrong-code limits, and the group-only unlock on the A16.

Support staff can create a code from an authorized workstation by setting `CLEANPHONE_SUPPORT_API_URL` and `CLEANPHONE_SUPPORT_AGENT_TOKEN`, then running:

```text
npm run issue-code -- REQUEST-CODE
```

The support worker should first verify who is calling, then issue the one-time response code. Netlify Blobs stores the request state persistently with strong consistency.
