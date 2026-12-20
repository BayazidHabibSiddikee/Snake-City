import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const firebaseConfig = JSON.parse(
  readFileSync(path.join(process.cwd(), 'firebase-applet-config.json'), 'utf8'),
) as { projectId: string };

let adminApp: App | null = null;

function getAdminApp(): App {
  if (adminApp) return adminApp;
  const projectId = process.env.FIREBASE_PROJECT_ID?.trim() || firebaseConfig.projectId;
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  const serviceAccount = serviceAccountJson
    ? (JSON.parse(serviceAccountJson) as {
        project_id?: string;
        client_email?: string;
        private_key?: string;
      })
    : null;
  if (serviceAccount && serviceAccount.project_id !== projectId) {
    throw new Error('Firebase service account project does not match FIREBASE_PROJECT_ID.');
  }
  adminApp = getApps().find((app) => app.name === 'snakecity-arena-auth') ?? initializeApp({
    projectId,
    ...(serviceAccount?.client_email && serviceAccount.private_key
      ? { credential: cert({ projectId, clientEmail: serviceAccount.client_email, privateKey: serviceAccount.private_key }) }
      : {}),
  }, 'snakecity-arena-auth');
  return adminApp;
}

export async function verifyFirebaseRankedToken(token: unknown): Promise<string | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 8192) return null;
  try {
    const decoded = await getAuth(getAdminApp()).verifyIdToken(token);
    if (
      decoded.aud !== (process.env.FIREBASE_PROJECT_ID?.trim() || firebaseConfig.projectId) ||
      !decoded.email_verified
    ) {
      return null;
    }
    return decoded.uid;
  } catch {
    return null;
  }
}
