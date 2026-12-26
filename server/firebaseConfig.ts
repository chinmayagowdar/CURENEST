import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export interface FirebaseRuntimeConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

let cachedConfig: FirebaseRuntimeConfig | null = null;

function loadAppletJson(): Partial<FirebaseRuntimeConfig> {
  // Primary: static require relative to this file so Vercel NFT traces firebase-applet-config.json
  try {
    const require = createRequire(import.meta.url);
    const parsed = require('../firebase-applet-config.json') as Partial<FirebaseRuntimeConfig>;
    if (parsed && typeof parsed.projectId === 'string') {
      return parsed;
    }
  } catch {
    // Fallback below
  }

  const candidatePaths = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'firebase-applet-config.json'),
  ];
  for (const cfgPath of candidatePaths) {
    try {
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Partial<FirebaseRuntimeConfig>;
        if (parsed && typeof parsed.projectId === 'string') {
          return parsed;
        }
      }
    } catch {
      // Try next path
    }
  }
  return {};
}

export function getFirebaseRuntimeConfig(): FirebaseRuntimeConfig {
  if (cachedConfig) return cachedConfig;
  const fromFile = loadAppletJson();
  const projectId = (process.env['FIREBASE_PROJECT_ID'] || fromFile.projectId || '').trim();
  const firestoreDatabaseId = (
    process.env['FIREBASE_DATABASE_ID'] ||
    fromFile.firestoreDatabaseId ||
    '(default)'
  ).trim();
  cachedConfig = { projectId, firestoreDatabaseId };
  return cachedConfig;
}

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

export interface VerifiedFirebaseUser {
  authenticated: boolean;
  uid: string | null;
  email: string | null;
  idToken: string | null;
}

export async function verifyFirebaseBearerToken(
  authHeader: string | undefined
): Promise<VerifiedFirebaseUser> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { authenticated: false, uid: null, email: null, idToken: null };
  }
  const token = authHeader.slice(7).trim();
  const { projectId } = getFirebaseRuntimeConfig();
  if (!token || !projectId) {
    return { authenticated: false, uid: null, email: null, idToken: null };
  }
  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
    });
    const uid = typeof payload.sub === 'string' ? payload.sub : null;
    const email = typeof payload.email === 'string' ? payload.email : null;
    if (uid) {
      return { authenticated: true, uid, email, idToken: token };
    }
  } catch {
    // Invalid or expired JWT
  }
  return { authenticated: false, uid: null, email: null, idToken: null };
}
