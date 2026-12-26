import crypto from 'node:crypto';

export const GOOGLE_FIT_SCOPES = [
  'https://www.googleapis.com/auth/fitness.activity.read',
  'https://www.googleapis.com/auth/fitness.heart_rate.read',
  'https://www.googleapis.com/auth/fitness.sleep.read',
];

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GOOGLE_FIT_BASE = 'https://www.googleapis.com/fitness/v1/users/me';

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'curenest_gfit_session';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_SESSIONS = 2000;

interface PendingOAuthState {
  nonceHash: string;
  uid: string;
  expiresAt: number;
}

export interface GoogleFitSession {
  uid: string;
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAtMs: number;
  scope: string;
  connectedAt: string;
  lastSyncAt: string | null;
  lastError: string | null;
  sessionExpiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __curenestGfitStates?: Map<string, PendingOAuthState>;
  __curenestGfitSessions?: Map<string, GoogleFitSession>;
};

const pendingStates = (globalStore.__curenestGfitStates ??= new Map());
const sessions = (globalStore.__curenestGfitSessions ??= new Map());

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return getAppUrl();
  }
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  return Boolean(originHeader && originHeader === getExpectedOrigin());
}

export function getJsOrigin(): string {
  return getExpectedOrigin();
}

export function getRedirectUri(): string {
  return `${getAppUrl()}/auth/callback`;
}

export function getGoogleFitCredentials(): {
  clientId: string;
  clientSecret: string;
  apiKey: string;
  apiKeyConfigured: boolean;
  configured: boolean;
  missing: string[];
} {
  const clientId = (process.env['GOOGLE_FIT_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['GOOGLE_FIT_CLIENT_SECRET'] || '').trim();
  const apiKey = (process.env['GOOGLE_API_KEY'] || '').trim();
  const missing: string[] = [];
  if (!clientId) missing.push('GOOGLE_FIT_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_FIT_CLIENT_SECRET');
  return {
    clientId,
    clientSecret,
    apiKey,
    apiKeyConfigured: Boolean(apiKey),
    configured: missing.length === 0,
    missing,
  };
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createOAuthState(uid: string): { state: string; nonce: string } {
  const now = Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    uid,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): { valid: boolean; uid?: string } {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState); // single-use
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  const matches =
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf);
  if (!matches) return { valid: false };
  return { valid: true, uid: entry.uid };
}

export function buildGoogleFitAuthUrl(clientId: string, state: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(),
    response_type: 'code',
    scope: GOOGLE_FIT_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

export function saveGoogleFitSession(sessionId: string, data: GoogleFitSession): void {
  const now = Date.now();
  for (const [k, v] of sessions.entries()) {
    if (v.sessionExpiresAt <= now) sessions.delete(k);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (!oldest) break;
    sessions.delete(oldest);
  }
  sessions.set(sessionId, data);
}

export function getGoogleFitSession(sessionId: string | undefined): GoogleFitSession | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.sessionExpiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry;
}

export function deleteGoogleFitSession(sessionId: string | undefined): void {
  if (sessionId) sessions.delete(sessionId);
}

export function createSessionId(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function createSessionTtl(): number {
  return Date.now() + SESSION_TTL_MS;
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider: 'google_fit' }
    : {
        type: 'OAUTH_AUTH_ERROR',
        provider: 'google_fit',
        error: errorMessage || 'Google Fit authorization failed.',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Google Fit connected. This window will close automatically.'
    : 'Google Fit connection failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Google Fit Connection</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;padding:24px;color:#0f172a;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}

export async function exchangeCodeForTokens(code: string): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresInSec: number;
  scope: string;
}> {
  const { clientId, clientSecret, configured } = getGoogleFitCredentials();
  if (!configured) {
    throw new Error('GOOGLE_FIT_CLIENT_ID and GOOGLE_FIT_CLIENT_SECRET must be set in Settings > Secrets.');
  }

  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: getRedirectUri(),
    }),
  });

  const text = await resp.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`Google token endpoint returned non-JSON response (HTTP ${resp.status}).`);
  }

  if (!resp.ok || typeof data['access_token'] !== 'string') {
    const errDetail =
      typeof data['error_description'] === 'string'
        ? data['error_description']
        : typeof data['error'] === 'string'
        ? data['error']
        : `HTTP ${resp.status}`;
    throw new Error(`Token exchange failed: ${errDetail}`);
  }

  return {
    accessToken: data['access_token'],
    refreshToken: typeof data['refresh_token'] === 'string' ? data['refresh_token'] : undefined,
    expiresInSec: typeof data['expires_in'] === 'number' ? data['expires_in'] : 3600,
    scope: typeof data['scope'] === 'string' ? data['scope'] : GOOGLE_FIT_SCOPES.join(' '),
  };
}

export async function ensureFreshAccessToken(sessionId: string, session: GoogleFitSession): Promise<string> {
  if (Date.now() < session.tokenExpiresAtMs - 60_000) {
    return session.accessToken;
  }

  if (!session.refreshToken) {
    throw new Error('Google Fit session expired and no refresh token is available. Please disconnect and reconnect Google Fit.');
  }

  const { clientId, clientSecret, configured } = getGoogleFitCredentials();
  if (!configured) {
    throw new Error('GOOGLE_FIT_CLIENT_ID and GOOGLE_FIT_CLIENT_SECRET are not configured on the server.');
  }

  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok || typeof data['access_token'] !== 'string') {
    const errDetail =
      typeof data['error_description'] === 'string'
        ? data['error_description']
        : typeof data['error'] === 'string'
        ? data['error']
        : `HTTP ${resp.status}`;
    throw new Error(`Failed to refresh Google Fit token: ${errDetail}. Please reconnect Google Fit.`);
  }

  const expiresInSec = typeof data['expires_in'] === 'number' ? data['expires_in'] : 3600;
  session.accessToken = data['access_token'];
  session.tokenExpiresAtMs = Date.now() + expiresInSec * 1000;
  if (typeof data['refresh_token'] === 'string') {
    session.refreshToken = data['refresh_token'];
  }
  saveGoogleFitSession(sessionId, session);
  return session.accessToken;
}

export async function revokeGoogleToken(token: string): Promise<void> {
  try {
    await fetch(GOOGLE_REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    });
  } catch {
    // Best-effort revocation; server session is always deleted regardless.
  }
}

function sanitizeIdSegment(input: string): string {
  return (
    input
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 56) || 'item'
  );
}

function buildRecordId(sourceApp: string, externalId: string): string {
  return `${sanitizeIdSegment(sourceApp)}_${sanitizeIdSegment(externalId)}`.slice(0, 120);
}

export function normalizeTimezone(raw: string | undefined): string {
  if (!raw) return 'UTC';
  try {
    Intl.DateTimeFormat(undefined, { timeZone: raw });
    return raw;
  } catch {
    return 'UTC';
  }
}

function formatDateKeyInTz(epochMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(epochMs));
}

export interface SyncedRecordDraft {
  id: string;
  metricType: 'steps' | 'heart_rate' | 'sleep';
  category: 'activity' | 'heart' | 'sleep';
  value: number;
  unit: 'steps' | 'bpm' | 'min';
  startTime: string;
  endTime: string;
  wakeDate?: string;
  sourceType: 'device';
  sourceApp: 'Google Fit';
  sourceDevice?: string;
  externalId: string;
  dataQuality: 'ok';
  deleted: false;
  sleepStages?: {
    deep?: number;
    light?: number;
    rem?: number;
    awake?: number;
  };
  metadata?: Record<string, string | number | boolean>;
}

interface AggregatePoint {
  startTimeNanos?: string;
  endTimeNanos?: string;
  value?: Array<{ intVal?: number; fpVal?: number }>;
  originDataSourceId?: string;
}

interface AggregateBucket {
  startTimeMillis?: string;
  endTimeMillis?: string;
  dataset?: Array<{
    dataSourceId?: string;
    point?: AggregatePoint[];
  }>;
}

interface AggregateResponse {
  bucket?: AggregateBucket[];
  error?: { code?: number; message?: string; status?: string };
}

interface FitSessionItem {
  id?: string;
  name?: string;
  startTimeMillis?: string;
  endTimeMillis?: string;
  activityType?: number;
  application?: { packageName?: string };
}

interface FitSessionsResponse {
  session?: FitSessionItem[];
  error?: { code?: number; message?: string; status?: string };
}

async function fitAggregate(
  accessToken: string,
  body: Record<string, unknown>,
  apiKey?: string
): Promise<{ ok: boolean; status: number; data: AggregateResponse; errorMessage?: string }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey) {
    headers['X-Goog-Api-Key'] = apiKey;
  }

  const resp = await fetch(`${GOOGLE_FIT_BASE}/dataset:aggregate`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  const data = (await resp.json().catch(() => ({}))) as AggregateResponse;
  if (!resp.ok) {
    return {
      ok: false,
      status: resp.status,
      data,
      errorMessage: data?.error?.message || `Google Fit API error (HTTP ${resp.status})`,
    };
  }
  return { ok: true, status: resp.status, data };
}

function isFatalAuthError(status: number): boolean {
  return status === 401 || status === 403;
}

function mapGoogleFitSleepStage(stageInt: number): 'deep' | 'light' | 'rem' | 'awake' | null {
  // Google Fit sleep stage enum:
  // 1=Awake, 2=Sleep (generic/light), 3=Out-of-bed, 4=Light sleep, 5=Deep sleep, 6=REM
  if (stageInt === 5) return 'deep';
  if (stageInt === 6) return 'rem';
  if (stageInt === 4 || stageInt === 2) return 'light';
  if (stageInt === 1 || stageInt === 3) return 'awake';
  return null;
}

export async function syncLast30DaysFromGoogleFit(
  accessToken: string,
  rawTimezone: string | undefined
): Promise<{
  records: SyncedRecordDraft[];
  counts: { stepsDays: number; heartRateMinutes: number; sleepSessions: number };
  dateRange: { startIso: string; endIso: string; timezone: string };
  warnings: string[];
}> {
  const timezone = normalizeTimezone(rawTimezone);
  const { apiKey } = getGoogleFitCredentials();
  const endMs = Date.now();
  const startMs = endMs - 30 * 86_400_000;
  const records: SyncedRecordDraft[] = [];
  const warnings: string[] = [];

  // 1. Daily steps using Google Fit's timezone-aware daily period bucket
  const stepsRes = await fitAggregate(
    accessToken,
    {
      aggregateBy: [{ dataTypeName: 'com.google.step_count.delta' }],
      bucketByTime: {
        period: {
          type: 'day',
          value: 1,
          timeZoneId: timezone,
        },
      },
      startTimeMillis: startMs,
      endTimeMillis: endMs,
    },
    apiKey
  );

  if (!stepsRes.ok) {
    if (isFatalAuthError(stepsRes.status)) {
      throw new Error(`Steps access failed: ${stepsRes.errorMessage}`);
    }
    warnings.push(`Steps: ${stepsRes.errorMessage}`);
  } else {
    for (const bucket of stepsRes.data.bucket || []) {
      const bStart = Number(bucket.startTimeMillis || 0);
      const bEnd = Number(bucket.endTimeMillis || 0);
      if (!bStart || !bEnd || bEnd < bStart) continue;

      let totalSteps = 0;
      let hasPoint = false;
      for (const ds of bucket.dataset || []) {
        for (const pt of ds.point || []) {
          const valObj = pt.value?.[0];
          const v =
            typeof valObj?.intVal === 'number'
              ? valObj.intVal
              : typeof valObj?.fpVal === 'number'
              ? Math.round(valObj.fpVal)
              : null;
          if (v !== null && Number.isFinite(v) && v >= 0) {
            totalSteps += v;
            hasPoint = true;
          }
        }
      }

      if (!hasPoint || totalSteps <= 0 || totalSteps > 200000) continue;

      const dayKey = formatDateKeyInTz(bStart + 60_000, timezone);
      const externalId = `gfit_steps_${dayKey.replace(/-/g, '')}`;
      // Subtract 1ms from midnight bucket end so endTime falls on the bucket's own local day
      const adjustedEndMs = Math.max(bStart, bEnd - 1);
      records.push({
        id: buildRecordId('Google Fit', externalId),
        metricType: 'steps',
        category: 'activity',
        value: Math.round(totalSteps),
        unit: 'steps',
        startTime: new Date(bStart).toISOString(),
        endTime: new Date(adjustedEndMs).toISOString(),
        sourceType: 'device',
        sourceApp: 'Google Fit',
        sourceDevice: 'Google Fit REST API',
        externalId,
        dataQuality: 'ok',
        deleted: false,
        metadata: { localDate: dayKey, timezone },
      });
    }
  }

  // 2. Heart rate 15-minute summaries (10-day chunks keeps 30-day sync fast and compact)
  const chunkMs = 10 * 86_400_000;
  let hrErrorRecorded = false;
  const hrSeenIds = new Set<string>();

  for (let cStart = startMs; cStart < endMs; cStart += chunkMs) {
    const cEnd = Math.min(cStart + chunkMs, endMs);
    const hrRes = await fitAggregate(
      accessToken,
      {
        aggregateBy: [{ dataTypeName: 'com.google.heart_rate.bpm' }],
        bucketByTime: { durationMillis: 15 * 60_000 },
        startTimeMillis: cStart,
        endTimeMillis: cEnd,
      },
      apiKey
    );

    if (!hrRes.ok) {
      if (isFatalAuthError(hrRes.status)) {
        throw new Error(`Heart rate access failed: ${hrRes.errorMessage}`);
      }
      if (!hrErrorRecorded) {
        warnings.push(`Heart rate: ${hrRes.errorMessage}`);
        hrErrorRecorded = true;
      }
      continue;
    }

    for (const bucket of hrRes.data.bucket || []) {
      const bStart = Number(bucket.startTimeMillis || 0);
      const bEnd = Number(bucket.endTimeMillis || 0);
      if (!bStart || !bEnd || bEnd < bStart) continue;

      let avg: number | null = null;
      let maxVal: number | null = null;
      let minVal: number | null = null;
      for (const ds of bucket.dataset || []) {
        for (const pt of ds.point || []) {
          const vals = pt.value || [];
          // com.google.heart_rate.summary values: [0]=average, [1]=max, [2]=min
          if (vals.length >= 3 && typeof vals[0]?.fpVal === 'number') {
            avg = vals[0].fpVal;
            maxVal = typeof vals[1]?.fpVal === 'number' ? vals[1].fpVal : avg;
            minVal = typeof vals[2]?.fpVal === 'number' ? vals[2].fpVal : avg;
          } else if (typeof vals[0]?.fpVal === 'number') {
            avg = vals[0].fpVal;
            minVal = avg;
            maxVal = avg;
          } else if (typeof vals[0]?.intVal === 'number') {
            avg = vals[0].intVal;
            minVal = avg;
            maxVal = avg;
          }
        }
      }

      if (avg === null || !Number.isFinite(avg) || avg < 25 || avg > 240) continue;

      const minuteCompact = new Date(bStart).toISOString().slice(0, 16).replace(/[^0-9]/g, '');
      const externalId = `gfit_hr_${minuteCompact}`;
      const id = buildRecordId('Google Fit', externalId);
      if (hrSeenIds.has(id)) continue;
      hrSeenIds.add(id);

      const metadata: Record<string, string | number | boolean> = {};
      if (minVal !== null && Number.isFinite(minVal)) metadata.minBpm = Math.round(minVal);
      if (maxVal !== null && Number.isFinite(maxVal)) metadata.maxBpm = Math.round(maxVal);

      records.push({
        id,
        metricType: 'heart_rate',
        category: 'heart',
        value: Math.round(avg),
        unit: 'bpm',
        startTime: new Date(bStart).toISOString(),
        endTime: new Date(bEnd).toISOString(),
        sourceType: 'device',
        sourceApp: 'Google Fit',
        sourceDevice: 'Google Fit REST API',
        externalId,
        dataQuality: 'ok',
        deleted: false,
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      });
    }
  }

  // 3. Sleep sessions (activityType=72) + optional sleep stages (com.google.sleep.segment)
  const sleepUrl = new URL(`${GOOGLE_FIT_BASE}/sessions`);
  sleepUrl.searchParams.set('startTime', new Date(startMs).toISOString());
  sleepUrl.searchParams.set('endTime', new Date(endMs).toISOString());
  sleepUrl.searchParams.set('activityType', '72');

  const sleepHeaders: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };
  if (apiKey) {
    sleepHeaders['X-Goog-Api-Key'] = apiKey;
  }

  const sleepResp = await fetch(sleepUrl.toString(), {
    headers: sleepHeaders,
  });
  const sleepData = (await sleepResp.json().catch(() => ({}))) as FitSessionsResponse;

  if (!sleepResp.ok) {
    const msg = sleepData?.error?.message || `Google Fit sessions API error (HTTP ${sleepResp.status})`;
    if (isFatalAuthError(sleepResp.status)) {
      throw new Error(`Sleep access failed: ${msg}`);
    }
    warnings.push(`Sleep: ${msg}`);
  } else {
    const sleepSessions = sleepData.session || [];
    // Attempt optional sleep stages fetch
    const stageSegments: Array<{ startMs: number; endMs: number; stage: 'deep' | 'light' | 'rem' | 'awake' }> = [];
    if (sleepSessions.length > 0) {
      const stageRes = await fitAggregate(
        accessToken,
        {
          aggregateBy: [{ dataTypeName: 'com.google.sleep.segment' }],
          startTimeMillis: startMs,
          endTimeMillis: endMs,
        },
        apiKey
      );
      if (stageRes.ok) {
        for (const bucket of stageRes.data.bucket || []) {
          for (const ds of bucket.dataset || []) {
            for (const pt of ds.point || []) {
              const sNanos = pt.startTimeNanos ? Number(pt.startTimeNanos) : 0;
              const eNanos = pt.endTimeNanos ? Number(pt.endTimeNanos) : 0;
              const code = pt.value?.[0]?.intVal;
              if (!sNanos || !eNanos || eNanos <= sNanos || typeof code !== 'number') continue;
              const mapped = mapGoogleFitSleepStage(code);
              if (mapped) {
                stageSegments.push({
                  startMs: Math.round(sNanos / 1e6),
                  endMs: Math.round(eNanos / 1e6),
                  stage: mapped,
                });
              }
            }
          }
        }
      }
    }

    const sleepSeenIds = new Set<string>();
    for (const s of sleepSessions) {
      const sStart = Number(s.startTimeMillis || 0);
      const sEnd = Number(s.endTimeMillis || 0);
      if (!sStart || !sEnd || sEnd <= sStart) continue;
      const durationMin = Math.round((sEnd - sStart) / 60_000);
      if (durationMin < 1 || durationMin > 1440) continue;

      const wakeDate = formatDateKeyInTz(sEnd, timezone);
      const externalId = `gfit_sleep_${sStart}_${sEnd}`;
      const id = buildRecordId('Google Fit', externalId);
      if (sleepSeenIds.has(id)) continue;
      sleepSeenIds.add(id);

      const stageTotals = { deep: 0, light: 0, rem: 0, awake: 0 };
      for (const seg of stageSegments) {
        const overlapStart = Math.max(sStart, seg.startMs);
        const overlapEnd = Math.min(sEnd, seg.endMs);
        if (overlapEnd > overlapStart) {
          stageTotals[seg.stage] += (overlapEnd - overlapStart) / 60_000;
        }
      }
      const hasStages = stageTotals.deep + stageTotals.light + stageTotals.rem + stageTotals.awake > 0;
      const sourcePkg = s.application?.packageName;

      records.push({
        id,
        metricType: 'sleep',
        category: 'sleep',
        value: durationMin,
        unit: 'min',
        startTime: new Date(sStart).toISOString(),
        endTime: new Date(sEnd).toISOString(),
        wakeDate,
        sourceType: 'device',
        sourceApp: 'Google Fit',
        sourceDevice: sourcePkg ? `Google Fit (${sourcePkg})`.slice(0, 120) : 'Google Fit REST API',
        externalId,
        dataQuality: 'ok',
        deleted: false,
        ...(hasStages
          ? {
              sleepStages: {
                deep: Math.round(stageTotals.deep),
                light: Math.round(stageTotals.light),
                rem: Math.round(stageTotals.rem),
                awake: Math.round(stageTotals.awake),
              },
            }
          : {}),
        metadata: {
          timezone,
          ...(sourcePkg ? { packageName: sourcePkg.slice(0, 100) } : {}),
        },
      });
    }
  }

  records.sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());

  const stepsDays = records.filter((r) => r.metricType === 'steps').length;
  const heartRateMinutes = records.filter((r) => r.metricType === 'heart_rate').length;
  const sleepSessions = records.filter((r) => r.metricType === 'sleep').length;

  return {
    records,
    counts: { stepsDays, heartRateMinutes, sleepSessions },
    dateRange: {
      startIso: new Date(startMs).toISOString(),
      endIso: new Date(endMs).toISOString(),
      timezone,
    },
    warnings,
  };
}
