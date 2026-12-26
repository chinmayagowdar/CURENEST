import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import healthHandler from '../api/health.ts';
import aiActionHandler from '../api/ai/[action].ts';
import authCallbackHandler from '../api/auth/callback.ts';
import gfitActionHandler from '../api/google-fit/[action].ts';
import whatsappActionHandler from '../api/whatsapp/[action].ts';
import {
  buildGoogleFitAuthUrl,
  getAppUrl,
  getGoogleFitClientIdDiagnostics,
  getGoogleFitCredentials,
  getRedirectUri,
  isAllowedRequestOrigin,
  normalizeOAuthEnvValue,
} from './googleFit.ts';
import {
  OAUTH_CTX_COOKIE_NAME,
  STATE_COOKIE_NAME,
  createStatelessOAuthChallenge,
  decryptEnvelope,
  encryptEnvelope,
  verifyStatelessOAuthChallenge,
} from './oauthStore.ts';
import type { NodeHttpRequest, NodeHttpResponse } from './httpAdapter.ts';

function createMockReq(opts: {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  cookies?: Record<string, string>;
  body?: unknown;
}): NodeHttpRequest {
  const emitter = new EventEmitter() as NodeHttpRequest;
  emitter.method = opts.method || 'GET';
  emitter.url = opts.url || '/';
  emitter.headers = opts.headers || {};
  emitter.query = opts.query;
  emitter.cookies = opts.cookies;
  emitter.body = opts.body;
  return emitter;
}

function createMockRes() {
  const headers = new Map<string, string | string[]>();
  let body = '';
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader(name: string, val: string | string[]) {
      headers.set(name.toLowerCase(), val);
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    end(chunk?: unknown) {
      if (chunk !== undefined && chunk !== null) {
        body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      }
      (res as unknown as { headersSent: boolean }).headersSent = true;
    },
  } as unknown as NodeHttpResponse;

  return {
    res,
    getStatus: () => res.statusCode,
    getHeaders: () => headers,
    getText: () => body,
    getJson: () => JSON.parse(body) as Record<string, unknown>,
  };
}

test('AES-256-GCM envelope encrypts, decrypts, and rejects tampering', () => {
  const prevSecret = process.env['OAUTH_TOKEN_SECRET'];
  process.env['OAUTH_TOKEN_SECRET'] = 'test-vercel-secret-for-encryption-32ch';
  try {
    const token = encryptEnvelope({ accessToken: 'ya29.abc', refreshToken: '1//xyz' }, 'oauth_tokens');
    assert.ok(token.startsWith('v1.'));
    assert.ok(!token.includes('ya29.abc'));

    const decrypted = decryptEnvelope<{ accessToken: string; refreshToken: string }>(token, 'oauth_tokens');
    assert.equal(decrypted?.accessToken, 'ya29.abc');
    assert.equal(decrypted?.refreshToken, '1//xyz');

    // Wrong purpose or tampered ciphertext fails
    assert.equal(decryptEnvelope(token, 'other_purpose'), null);
    assert.equal(decryptEnvelope(`${token.slice(0, -2)}AA`, 'oauth_tokens'), null);
  } finally {
    if (prevSecret === undefined) delete process.env['OAUTH_TOKEN_SECRET'];
    else process.env['OAUTH_TOKEN_SECRET'] = prevSecret;
  }
});

test('GOOGLE_FIT_CLIENT_ID is read at call time with spaces and quotes trimmed', () => {
  const prevId = process.env['GOOGLE_FIT_CLIENT_ID'];
  try {
    process.env['GOOGLE_FIT_CLIENT_ID'] = '  "123-abc.apps.googleusercontent.com"  ';
    assert.equal(normalizeOAuthEnvValue(process.env['GOOGLE_FIT_CLIENT_ID']), '123-abc.apps.googleusercontent.com');
    assert.equal(getGoogleFitCredentials().clientId, '123-abc.apps.googleusercontent.com');

    const diagnostics = getGoogleFitClientIdDiagnostics();
    assert.equal(diagnostics.clientId, '123-abc.apps.googleusercontent.com');
    assert.equal(diagnostics.envVarName, 'GOOGLE_FIT_CLIENT_ID');
    const authUrl = new URL(buildGoogleFitAuthUrl(getGoogleFitCredentials().clientId, 'state'));
    assert.equal(authUrl.searchParams.get('client_id'), diagnostics.clientId);

    process.env['GOOGLE_FIT_CLIENT_ID'] = "'456-def.apps.googleusercontent.com'";
    assert.equal(getGoogleFitCredentials().clientId, '456-def.apps.googleusercontent.com');
  } finally {
    if (prevId === undefined) delete process.env['GOOGLE_FIT_CLIENT_ID'];
    else process.env['GOOGLE_FIT_CLIENT_ID'] = prevId;
  }
});

test('getAppUrl and getRedirectUri strictly prioritize APP_URL', () => {
  const prevApp = process.env['APP_URL'];
  const prevVercel = process.env['VERCEL_URL'];
  try {
    process.env['APP_URL'] = 'https://curenest-prod.vercel.app/';
    process.env['VERCEL_URL'] = 'curenest-preview.vercel.app';
    assert.equal(getAppUrl(), 'https://curenest-prod.vercel.app');
    assert.equal(getRedirectUri(), 'https://curenest-prod.vercel.app/auth/callback');
    assert.equal(isAllowedRequestOrigin('https://curenest-prod.vercel.app'), true);
    assert.equal(isAllowedRequestOrigin('https://evil.example.com'), false);

    delete process.env['APP_URL'];
    assert.equal(getAppUrl(), 'https://curenest-preview.vercel.app');
    assert.equal(getRedirectUri(), 'https://curenest-preview.vercel.app/auth/callback');
  } finally {
    if (prevApp === undefined) delete process.env['APP_URL'];
    else process.env['APP_URL'] = prevApp;
    if (prevVercel === undefined) delete process.env['VERCEL_URL'];
    else process.env['VERCEL_URL'] = prevVercel;
  }
});

test('Stateless OAuth challenge rejects invalid or mismatched state/nonce', async () => {
  const prevSecret = process.env['OAUTH_TOKEN_SECRET'];
  process.env['OAUTH_TOKEN_SECRET'] = 'test-stateless-oauth-secret-key-9999';
  try {
    const challenge = createStatelessOAuthChallenge('uid_123', 'fake.jwt.token');
    assert.ok(challenge.state.startsWith('v1.'));
    assert.ok(challenge.nonce.length === 64);
    assert.ok(challenge.ctxCookie.startsWith('v1.'));

    const wrongNonce = await verifyStatelessOAuthChallenge({
      incomingState: challenge.state,
      cookieNonce: 'deadbeef'.repeat(8),
      ctxCookie: challenge.ctxCookie,
    });
    assert.equal(wrongNonce.valid, false);

    const missingCtx = await verifyStatelessOAuthChallenge({
      incomingState: challenge.state,
      cookieNonce: challenge.nonce,
      ctxCookie: undefined,
    });
    assert.equal(missingCtx.valid, false);
  } finally {
    if (prevSecret === undefined) delete process.env['OAUTH_TOKEN_SECRET'];
    else process.env['OAUTH_TOKEN_SECRET'] = prevSecret;
  }
});

test('Vercel serverless handlers serve health, whatsapp, google-fit, ai/agent, and auth/callback cleanly', async () => {
  // 1. /api/health
  {
    const req = createMockReq({ method: 'GET', url: '/api/health' });
    const mock = createMockRes();
    healthHandler(req, mock.res);
    assert.equal(mock.getStatus(), 200);
    assert.equal(mock.getJson()['ok'], true);
  }

  // 2. /api/whatsapp/status
  {
    const req = createMockReq({ method: 'GET', url: '/api/whatsapp/status', query: { action: 'status' } });
    const mock = createMockRes();
    await whatsappActionHandler(req, mock.res);
    assert.equal(mock.getStatus(), 200);
    assert.equal(typeof mock.getJson()['configured'], 'boolean');
  }

  // 3. /api/google-fit/status without Bearer token returns connected=false cleanly
  {
    const req = createMockReq({ method: 'GET', url: '/api/google-fit/status', query: { action: 'status' } });
    const mock = createMockRes();
    await gfitActionHandler(req, mock.res);
    assert.equal(mock.getStatus(), 200);
    assert.equal(mock.getJson()['connected'], false);
  }

  // 4. /api/google-fit/auth-url requires authenticated Firebase user
  {
    const req = createMockReq({ method: 'GET', url: '/api/google-fit/auth-url', query: { action: 'auth-url' } });
    const mock = createMockRes();
    await gfitActionHandler(req, mock.res);
    assert.equal(mock.getStatus(), 401);
  }

  // 5. /api/ai/agent runs emergency 112 safety guard cleanly in demo mode
  {
    const req = createMockReq({
      method: 'POST',
      url: '/api/ai/agent',
      query: { action: 'agent' },
      body: {
        question: 'I have chest pain and trouble breathing',
        consentGranted: true,
        demoMode: true,
        summaryContext: 'No readings yet.',
      },
    });
    const mock = createMockRes();
    await aiActionHandler(req, mock.res);
    assert.equal(mock.getStatus(), 200);
    assert.equal(mock.getJson()['emergencyWarning'], true);
    assert.ok(String(mock.getJson()['emergencyNotice']).includes('112'));
  }

  // 6. /api/auth/callback clears both cookies and rejects invalid state with HTML
  {
    const req = createMockReq({
      method: 'GET',
      url: '/api/auth/callback?code=abc&state=invalid',
      query: { code: 'abc', state: 'invalid' },
      cookies: { [STATE_COOKIE_NAME]: 'nonce', [OAUTH_CTX_COOKIE_NAME]: 'ctx' },
    });
    const mock = createMockRes();
    await authCallbackHandler(req, mock.res);
    assert.equal(mock.getStatus(), 400);
    assert.ok(mock.getText().includes('OAUTH_AUTH_ERROR'));
    const setCookies = mock.getHeaders().get('set-cookie');
    assert.ok(Array.isArray(setCookies) && setCookies.length === 2);
  }
});
