import crypto from 'node:crypto';
import { getFirebaseRuntimeConfig, verifyFirebaseBearerToken } from './firebaseConfig.ts';

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const OAUTH_CTX_COOKIE_NAME = 'gfit_oauth_ctx';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface StoredOAuthTokens {
  accessToken: string;
  refreshToken?: string;
  scope: string;
}

export interface GoogleFitDbRecord {
  uid: string;
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAtMs: number;
  scope: string;
  connectedAt: string;
  lastSyncAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

interface SignedStatePayload {
  jti: string;
  uid: string;
  nonceHash: string;
  exp: number;
}

interface EncryptedContextPayload {
  jti: string;
  uid: string;
  idToken: string;
  exp: number;
}

function getCryptoSecret(): string {
  const secret = (
    process.env['OAUTH_TOKEN_SECRET'] ||
    process.env['GOOGLE_FIT_CLIENT_SECRET'] ||
    ''
  ).trim();
  if (!secret) {
    throw new Error(
      'OAUTH_TOKEN_SECRET or GOOGLE_FIT_CLIENT_SECRET must be set in environment variables to encrypt OAuth tokens.'
    );
  }
  return secret;
}

function deriveAesKey(purpose: string): Buffer {
  const secret = getCryptoSecret();
  return crypto
    .createHash('sha256')
    .update(`curenest:${purpose}:${secret}`, 'utf8')
    .digest();
}

export function encryptEnvelope(payload: unknown, purpose = 'tokens'): string {
  const key = deriveAesKey(purpose);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptEnvelope<T>(token: string | undefined, purpose = 'tokens'): T | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const key = deriveAesKey(purpose);
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8')) as T;
  } catch {
    return null;
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createStatelessOAuthChallenge(
  uid: string,
  idToken: string
): { state: string; nonce: string; ctxCookie: string } {
  const now = Date.now();
  const exp = now + STATE_TTL_MS;
  const jti = crypto.randomBytes(16).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');

  const statePayload: SignedStatePayload = {
    jti,
    uid,
    nonceHash: sha256Hex(nonce),
    exp,
  };
  const ctxPayload: EncryptedContextPayload = {
    jti,
    uid,
    idToken,
    exp,
  };

  return {
    state: encryptEnvelope(statePayload, 'oauth_state'),
    nonce,
    ctxCookie: encryptEnvelope(ctxPayload, 'oauth_ctx'),
  };
}

export async function verifyStatelessOAuthChallenge(params: {
  incomingState: string | undefined;
  cookieNonce: string | undefined;
  ctxCookie: string | undefined;
}): Promise<{ valid: boolean; uid?: string; idToken?: string }> {
  const { incomingState, cookieNonce, ctxCookie } = params;
  if (!incomingState || !cookieNonce || !ctxCookie) {
    return { valid: false };
  }

  const stateObj = decryptEnvelope<SignedStatePayload>(incomingState, 'oauth_state');
  const ctxObj = decryptEnvelope<EncryptedContextPayload>(ctxCookie, 'oauth_ctx');
  if (!stateObj || !ctxObj) {
    return { valid: false };
  }

  const now = Date.now();
  if (
    typeof stateObj.exp !== 'number' ||
    typeof ctxObj.exp !== 'number' ||
    stateObj.exp <= now ||
    ctxObj.exp <= now
  ) {
    return { valid: false };
  }

  if (!stateObj.jti || stateObj.jti !== ctxObj.jti || !stateObj.uid || stateObj.uid !== ctxObj.uid) {
    return { valid: false };
  }

  const expectedBuf = Buffer.from(stateObj.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  const matches =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
  if (!matches) {
    return { valid: false };
  }

  const verified = await verifyFirebaseBearerToken(`Bearer ${ctxObj.idToken}`);
  if (!verified.authenticated || verified.uid !== stateObj.uid || !verified.idToken) {
    return { valid: false };
  }

  return {
    valid: true,
    uid: verified.uid,
    idToken: verified.idToken,
  };
}

// ---- Firestore REST API v1 Store (/members/{uid}/private/googleFit) ----

type FirestoreFieldValue =
  | { stringValue: string }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number };

interface FirestoreDocResponse {
  name?: string;
  fields?: Record<string, FirestoreFieldValue>;
  error?: { code?: number; message?: string; status?: string };
}

function getGoogleFitDocUrl(uid: string): string {
  const { projectId, firestoreDatabaseId } = getFirebaseRuntimeConfig();
  if (!projectId) {
    throw new Error('Firebase projectId is missing on the server.');
  }
  const encodedUid = encodeURIComponent(uid);
  const encodedDb = encodeURIComponent(firestoreDatabaseId);
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodedDb}/documents/members/${encodedUid}/private/googleFit`;
}

function readStr(fields: Record<string, FirestoreFieldValue>, key: string): string | null {
  const v = fields[key];
  if (v && 'stringValue' in v && typeof v.stringValue === 'string') {
    return v.stringValue;
  }
  return null;
}

function readBool(fields: Record<string, FirestoreFieldValue>, key: string): boolean | null {
  const v = fields[key];
  if (v && 'booleanValue' in v && typeof v.booleanValue === 'boolean') {
    return v.booleanValue;
  }
  return null;
}

function readNum(fields: Record<string, FirestoreFieldValue>, key: string): number | null {
  const v = fields[key];
  if (!v) return null;
  if ('doubleValue' in v && typeof v.doubleValue === 'number') return v.doubleValue;
  if ('integerValue' in v && typeof v.integerValue === 'string') {
    const n = Number(v.integerValue);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export async function getGoogleFitRecordFromDb(
  uid: string,
  idToken: string
): Promise<GoogleFitDbRecord | null> {
  const url = getGoogleFitDocUrl(uid);
  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
      Accept: 'application/json',
    },
  });

  if (resp.status === 404) {
    return null;
  }

  const data = (await resp.json().catch(() => ({}))) as FirestoreDocResponse;
  if (!resp.ok) {
    throw new Error(data?.error?.message || `Unable to read Google Fit integration from database (HTTP ${resp.status}).`);
  }

  const fields = data.fields || {};
  const connected = readBool(fields, 'connected');
  const encryptedTokens = readStr(fields, 'encryptedTokens');
  if (!connected || !encryptedTokens) {
    return null;
  }

  const tokens = decryptEnvelope<StoredOAuthTokens>(encryptedTokens, 'oauth_tokens');
  if (!tokens || !tokens.accessToken) {
    throw new Error('Stored Google Fit credentials could not be decrypted. Please disconnect and reconnect Google Fit.');
  }

  return {
    uid,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    tokenExpiresAtMs: readNum(fields, 'tokenExpiresAtMs') ?? 0,
    scope: readStr(fields, 'scope') || tokens.scope || '',
    connectedAt: readStr(fields, 'connectedAt') || new Date().toISOString(),
    lastSyncAt: readStr(fields, 'lastSyncAt'),
    lastError: readStr(fields, 'lastError'),
    updatedAt: readStr(fields, 'updatedAt') || new Date().toISOString(),
  };
}

export async function saveGoogleFitRecordToDb(
  uid: string,
  idToken: string,
  record: {
    accessToken: string;
    refreshToken?: string;
    tokenExpiresAtMs: number;
    scope: string;
    connectedAt: string;
    lastSyncAt?: string | null;
    lastError?: string | null;
  }
): Promise<void> {
  const nowIso = new Date().toISOString();
  const encryptedTokens = encryptEnvelope(
    {
      accessToken: record.accessToken,
      ...(record.refreshToken ? { refreshToken: record.refreshToken } : {}),
      scope: record.scope,
    } satisfies StoredOAuthTokens,
    'oauth_tokens'
  );

  const fields: Record<string, FirestoreFieldValue> = {
    ownerId: { stringValue: uid },
    provider: { stringValue: 'google_fit' },
    encryptedTokens: { stringValue: encryptedTokens },
    connected: { booleanValue: true },
    connectedAt: { stringValue: record.connectedAt },
    tokenExpiresAtMs: { doubleValue: record.tokenExpiresAtMs },
    scope: { stringValue: record.scope.slice(0, 600) },
    updatedAt: { stringValue: nowIso },
  };
  if (record.lastSyncAt) {
    fields['lastSyncAt'] = { stringValue: record.lastSyncAt.slice(0, 40) };
  }
  if (record.lastError) {
    fields['lastError'] = { stringValue: record.lastError.slice(0, 500) };
  }

  const resp = await fetch(getGoogleFitDocUrl(uid), {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ fields }),
  });

  if (!resp.ok) {
    const errData = (await resp.json().catch(() => ({}))) as FirestoreDocResponse;
    throw new Error(
      errData?.error?.message ||
        `Failed to save Google Fit credentials to database (HTTP ${resp.status}).`
    );
  }
}

export async function updateGoogleFitSyncStatusInDb(
  uid: string,
  idToken: string,
  patch: {
    lastSyncAt?: string | null;
    lastError?: string | null;
  }
): Promise<void> {
  const url = new URL(getGoogleFitDocUrl(uid));
  const fields: Record<string, FirestoreFieldValue> = {
    updatedAt: { stringValue: new Date().toISOString() },
  };
  url.searchParams.append('updateMask.fieldPaths', 'updatedAt');

  if (patch.lastSyncAt !== undefined) {
    url.searchParams.append('updateMask.fieldPaths', 'lastSyncAt');
    if (patch.lastSyncAt) {
      fields['lastSyncAt'] = { stringValue: patch.lastSyncAt.slice(0, 40) };
    }
  }
  if (patch.lastError !== undefined) {
    url.searchParams.append('updateMask.fieldPaths', 'lastError');
    if (patch.lastError) {
      fields['lastError'] = { stringValue: patch.lastError.slice(0, 500) };
    }
  }

  const resp = await fetch(url.toString(), {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ fields }),
  });

  if (!resp.ok) {
    const errData = (await resp.json().catch(() => ({}))) as FirestoreDocResponse;
    throw new Error(errData?.error?.message || `Failed to update Google Fit sync status (HTTP ${resp.status}).`);
  }
}

export async function deleteGoogleFitRecordFromDb(uid: string, idToken: string): Promise<void> {
  const resp = await fetch(getGoogleFitDocUrl(uid), {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${idToken}`,
      Accept: 'application/json',
    },
  });
  if (!resp.ok && resp.status !== 404) {
    const errData = (await resp.json().catch(() => ({}))) as FirestoreDocResponse;
    throw new Error(
      errData?.error?.message || `Failed to remove Google Fit credentials from database (HTTP ${resp.status}).`
    );
  }
}
