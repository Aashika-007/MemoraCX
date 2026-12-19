# Security Policy — MemoraCX

## Architecture & Credential Boundaries

- **Frontend (`src/`, `dist/`)**: React + Vite SPA. Contains only public Firebase web project identifiers (`firebase-applet-config.json`). No private API keys, service account keys, or LLM credentials are permitted in frontend code or bundles.
- **Backend (`server.ts`, `server/`)**: Express server handling all private integrations exclusively from server-side environment variables:
  - `GROQ_API_KEY` (Groq inference)
  - `HINDSIGHT_API_KEY` & `HINDSIGHT_BASE_URL` (Hindsight long-term memory; HTTPS-only in production with private/metadata host blocking)
  - `EMBEDDING_API_KEY` / `OPENAI_API_KEY` (optional external embeddings)
  - `ALLOWED_ORIGINS` (optional explicit CORS allowlist in addition to same-origin)
  - `DEFAULT_ORG_ID` (optional organization identifier for single-tenant KB scoping)
- **Authentication & Authorization**:
  - Every `/api/*` endpoint verifies a Firebase RS256 ID token against Google's public x509 certificates without requiring a private service account key.
  - Admin privileges require a verified email matching the bootstrapped admin account or membership in Firestore `/admins/{uid}`.
  - Customer identity and organization scope are derived strictly from verified authentication and Firestore database records (`users/{uid}`) rather than request-body identifiers.
- **AI Trust Boundary**:
  - `POST /api/ai/respond` does **not** accept browser-submitted customer memories or company knowledge-base text as trusted context.
  - Customer memories are retrieved from the authenticated customer's isolated Hindsight bank (`memoracx-customer-<uid>`) and authorized Cloud Firestore records using the caller's verified ID token.
  - Company knowledge is retrieved exclusively from organization-scoped indexed documents registered by verified administrators.
  - Customer-facing responses omit internal prompts, memory bank identifiers, full memory records, and backend diagnostics.

## Rotating Exposed Credentials

If any private credential was ever exposed in a chat, log, screenshot, or repository commit, revoke and rotate it immediately on the provider dashboard:

1. **Groq**: Revoke and regenerate the API key in the Groq Console, then update `GROQ_API_KEY` in server secrets.
2. **Hindsight**: Rotate the API key in your Hindsight tenant settings and update `HINDSIGHT_API_KEY`.
3. **OpenAI / Embeddings**: Revoke and recreate the key in the OpenAI platform dashboard if configured, then update `EMBEDDING_API_KEY`.
4. **Firebase Web Key Restrictions**: The public Firebase web `apiKey` in `firebase-applet-config.json` identifies the Firebase project for browser SDK calls. Apply HTTP referrer restrictions and API restrictions in Google Cloud Console before broad production launch.
5. **Firebase Service Accounts**: Never commit service account JSON files. If one was ever created and exposed, disable and delete it under IAM & Admin → Service Accounts.

## Known Limitations

- **Google-hosted Starter Tier Firebase Projects**: Server-side Admin SDK IAM operations (such as server-side Auth revocation checks or backend-authoritative Firestore writes) are unavailable on Starter Tier projects. Consequently:
  - Backend Firestore reads run through the Firestore REST API using the caller's verified Firebase ID token, governed by `firestore.rules`.
  - The trusted Knowledge Base index (`server/trustedKbStore.ts`) is an in-memory organization-scoped registry hydrated by verified administrators via `/api/kb/index` and `/api/kb/sync`.
  - Customer message persistence for AI replies in the Customer Portal currently executes client-side under `firestore.rules` (enforcing `authorId == request.auth.uid`). Upgrading to a user-owned Google Cloud project enables fully server-authoritative writes if required.
- **In-memory Rate Limiting**: Rate limiters (`server/securityMiddleware.ts`) are per-instance in memory. Multi-instance production deployments should place Redis or an edge WAF/rate limiter in front of Express.

## Reporting a Vulnerability

Do not open public issues for security vulnerabilities. Contact the workspace administrator directly (`b.aashikareddy123@gmail.com`) with:
- A clear description of the affected endpoint, collection, or flow.
- Steps to reproduce (non-destructive proof of concept).
- Expected vs. actual behavior.

You will receive an acknowledgement within 2 business days, a triage update within 5 business days, and remediation details once verified.
