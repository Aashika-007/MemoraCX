import 'dotenv/config';
import { getAuth } from 'firebase-admin/auth';
import {
  getAdminEmailAllowlist,
  getFirebaseAdminApp,
  normalizeEmail,
} from '../server/authVerify.js';

/**
 * One-time administrator bootstrap script.
 *
 * Assigns (or revokes with `--revoke`) the trusted Firebase custom claim
 * `{ admin: true }` for an existing, email-verified Firebase Auth user.
 *
 * Requirements (user-owned Firebase / Google Cloud project):
 *   1. Authenticate via Application Default Credentials (e.g.
 *      `gcloud auth application-default login` or `GOOGLE_APPLICATION_CREDENTIALS`
 *      pointing to a private file outside the repository).
 *   2. Ensure the caller has `roles/firebaseauth.admin` on the target project.
 *   3. Note: Google-hosted Starter Tier projects do not expose IAM for
 *      `setCustomUserClaims()`; upgrade the project to standard Cloud Billing
 *      before running this script against it.
 *
 * Usage:
 *   npm run bootstrap:admin -- --email admin@example.com
 *   npm run bootstrap:admin -- --email admin@example.com --dry-run
 *   npm run bootstrap:admin -- --email admin@example.com --revoke
 *   BOOTSTRAP_ADMIN_EMAIL=admin@example.com npm run bootstrap:admin
 */

interface CliOptions {
  email: string;
  dryRun: boolean;
  revoke: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  let emailArg = '';
  let dryRun = false;
  let revoke = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--revoke') {
      revoke = true;
    } else if (arg === '--email' && typeof argv[i + 1] === 'string') {
      emailArg = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--email=')) {
      emailArg = arg.slice('--email='.length);
    }
  }

  let resolvedEmail = normalizeEmail(emailArg || process.env.BOOTSTRAP_ADMIN_EMAIL || '');
  if (!resolvedEmail) {
    const allowlist = getAdminEmailAllowlist();
    if (allowlist.emails.size === 1) {
      resolvedEmail = Array.from(allowlist.emails)[0];
    } else if (allowlist.emails.size > 1) {
      throw new Error(
        'Multiple emails found in ADMIN_EMAILS. Specify exactly one target with --email <address>.'
      );
    }
  }

  if (!resolvedEmail || !resolvedEmail.includes('@') || !resolvedEmail.includes('.')) {
    throw new Error(
      'Missing target email. Pass --email <verified-user-email> or set BOOTSTRAP_ADMIN_EMAIL.'
    );
  }

  return { email: resolvedEmail, dryRun, revoke };
}

async function run(): Promise<void> {
  const { email, dryRun, revoke } = parseCliArgs(process.argv.slice(2));
  const app = getFirebaseAdminApp();
  const adminAuth = getAuth(app);

  const user = await adminAuth.getUserByEmail(email);

  if (user.disabled) {
    throw new Error(`Refusing to modify disabled account (uid: ${user.uid}).`);
  }

  if (!revoke && !user.emailVerified) {
    throw new Error(
      `Refusing to grant admin claim: ${email} (uid: ${user.uid}) does not have a verified email address.`
    );
  }

  const existingClaims = (user.customClaims ?? {}) as Record<string, unknown>;
  const nextClaims: Record<string, unknown> = { ...existingClaims };

  if (revoke) {
    delete nextClaims.admin;
  } else {
    nextClaims.admin = true;
  }

  const actionLabel = revoke ? 'REVOKE admin claim' : 'GRANT admin claim';
  console.log(
    JSON.stringify(
      {
        action: actionLabel,
        projectId: app.options.projectId,
        uid: user.uid,
        emailVerified: user.emailVerified,
        dryRun,
        previousAdminClaim: existingClaims.admin === true,
        nextAdminClaim: nextClaims.admin === true,
      },
      null,
      2
    )
  );

  if (dryRun) {
    console.log('Dry run complete. No custom claims were modified.');
    return;
  }

  await adminAuth.setCustomUserClaims(user.uid, nextClaims);
  console.log(
    `Success: ${revoke ? 'removed' : 'assigned'} { admin: true } for uid=${user.uid}. Ask the user to sign out and sign back in to refresh their ID token.`
  );
}

run().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : 'Bootstrap failed.';
  console.error(`Error: ${msg}`);
  process.exit(1);
});
