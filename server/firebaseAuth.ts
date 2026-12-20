import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_ARENA_ELO, getArenaRankTier } from '../src/arena/arenaRanked.ts';
import type { ArenaRankedPlayerProfile } from '../src/arena/arenaTypes.ts';

let adminApp: App | null = null;

function getFirebaseProjectId(): string | null {
  const configured = process.env.FIREBASE_PROJECT_ID?.trim();
  if (configured) return configured;
  try {
    const config = JSON.parse(
      readFileSync(path.join(process.cwd(), 'firebase-applet-config.json'), 'utf8'),
    ) as { projectId?: unknown };
    return typeof config.projectId === 'string' && config.projectId.trim() ? config.projectId.trim() : null;
  } catch {
    return null;
  }
}

function getAdminApp(): App {
  if (adminApp) return adminApp;
  const projectId = getFirebaseProjectId();
  if (!projectId) throw new Error('Set FIREBASE_PROJECT_ID for ranked Firebase authentication.');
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
    if (decoded.aud !== getFirebaseProjectId() || !decoded.email_verified) {
      return null;
    }
    return decoded.uid;
  } catch {
    return null;
  }
}

export async function loadFirebaseArenaProfile(uid: string): Promise<ArenaRankedPlayerProfile | null> {
  const snapshot = await getFirestore(getAdminApp()).collection('arenaRankings').doc(uid).get();
  if (!snapshot.exists) return null;
  const data = snapshot.data() ?? {};
  const elo = typeof data.elo === 'number' ? Math.max(400, Math.min(3200, Math.round(data.elo))) : DEFAULT_ARENA_ELO;
  return {
    profileId: uid,
    elo,
    peakElo: typeof data.peakElo === 'number' ? Math.max(elo, Math.min(3200, Math.round(data.peakElo))) : elo,
    matchesPlayed: typeof data.matchesPlayed === 'number' ? Math.max(0, Math.round(data.matchesPlayed)) : 0,
    wins: typeof data.wins === 'number' ? Math.max(0, Math.round(data.wins)) : 0,
    losses: typeof data.losses === 'number' ? Math.max(0, Math.round(data.losses)) : 0,
    rankTier: getArenaRankTier(elo).label,
  };
}

export async function saveFirebaseArenaProfiles(profiles: ArenaRankedPlayerProfile[]): Promise<void> {
  if (profiles.length === 0) return;
  const db = getFirestore(getAdminApp());
  await Promise.all(profiles.map(async (profile) => {
    const ref = db.collection('arenaRankings').doc(profile.profileId);
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const existing = snapshot.data();
      transaction.set(ref, {
        userId: profile.profileId,
        displayName: typeof existing?.displayName === 'string' ? existing.displayName : 'Cultivator',
        elo: profile.elo,
        peakElo: profile.peakElo,
        rankTier: profile.rankTier,
        matchesPlayed: profile.matchesPlayed,
        wins: profile.wins,
        losses: profile.losses,
        kills: typeof existing?.kills === 'number' ? existing.kills : 0,
        preferredFaction: existing?.preferredFaction === 'soul_hall' ? 'soul_hall' : 'human',
        createdAt: existing?.createdAt ?? FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
  }));
}
