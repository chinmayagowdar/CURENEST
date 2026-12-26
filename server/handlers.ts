import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { verifyFirebaseBearerToken } from './firebaseConfig.ts';
import {
  OAUTH_CTX_COOKIE_NAME,
  STATE_COOKIE_NAME,
  createStatelessOAuthChallenge,
  deleteGoogleFitRecordFromDb,
  getGoogleFitRecordFromDb,
  saveGoogleFitRecordToDb,
  updateGoogleFitSyncStatusInDb,
  verifyStatelessOAuthChallenge,
} from './oauthStore.ts';
import {
  GOOGLE_FIT_SCOPES,
  buildGoogleFitAuthUrl,
  ensureFreshAccessToken,
  exchangeCodeForTokens,
  getGoogleFitClientIdDiagnostics,
  getGoogleFitCredentials,
  getJsOrigin,
  getRedirectUri,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  revokeGoogleToken,
  syncLast30DaysFromGoogleFit,
} from './googleFit.ts';
import {
  buildEmergencyAgentResponse,
  detectEmergencySymptomText,
  healthAgentRequestSchema,
  runHealthAgent,
} from './healthAgent.ts';
import {
  type NodeHttpRequest,
  type NodeHttpResponse,
  appendSetCookie,
  clearCookie,
  getHeaderString,
  parseCookies,
  readJsonBody,
  readQueryParam,
  sendHtml,
  sendJson,
} from './httpAdapter.ts';

function getAiClient(): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: process.env['GEMINI_API_KEY'],
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

// Best-effort per-instance rate limit for WhatsApp alerts
const waGlobal = globalThis as typeof globalThis & {
  __curenestWaRateMap?: Map<string, number[]>;
};
const waRateMap: Map<string, number[]> = (waGlobal.__curenestWaRateMap ??= new Map<string, number[]>());

interface AuthResult {
  authenticated: boolean;
  uid: string | null;
  email: string | null;
  idToken: string | null;
  isDemo: boolean;
}

async function verifyRequestAuth(
  req: NodeHttpRequest,
  bodyObj: Record<string, unknown> | null,
  allowDemo: boolean
): Promise<AuthResult> {
  const verified = await verifyFirebaseBearerToken(getHeaderString(req, 'authorization'));
  if (verified.authenticated) {
    return { ...verified, isDemo: false };
  }
  if (allowDemo && bodyObj?.['demoMode'] === true) {
    return { authenticated: true, uid: 'demo-user', email: null, idToken: null, isDemo: true };
  }
  return { authenticated: false, uid: null, email: null, idToken: null, isDemo: false };
}

function detectEmergencyKeywords(text: string): boolean {
  const lower = text.toLowerCase();
  const patterns = [
    'chest pain',
    'chest tightness',
    'chest pressure',
    'cannot breathe',
    "can't breathe",
    'shortness of breath',
    'difficulty breathing',
    'trouble breathing',
    'stroke',
    'face drooping',
    'slurred speech',
    'sudden numbness',
    'fainting',
    'passed out',
    'unconscious',
    'severe bleeding',
    'coughing blood',
    'vomiting blood',
    'suicidal',
    'self-harm',
    'heart attack',
    'anaphylaxis',
    'swelling throat',
  ];
  return patterns.some((p) => lower.includes(p));
}

function sanitizeSummaryText(raw: string): string {
  return raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/\+?\d[\d\s\-()]{7,}\d/g, '[redacted-phone]');
}

// ---- /api/health ----
export function handleHealth(_req: NodeHttpRequest, res: NodeHttpResponse): void {
  sendJson(res, 200, {
    ok: true,
    service: 'curenest-server',
    geminiConfigured: Boolean(process.env['GEMINI_API_KEY']),
  });
}

// ---- /api/ai/assistant ----
const assistantRequestSchema = z.object({
  question: z.string().min(1).max(1200),
  consentGranted: z.boolean(),
  demoMode: z.boolean().optional(),
  summaryContext: z.string().max(12000),
  dataPointsUsed: z.array(z.string().max(200)).max(60).optional(),
  requestKind: z.enum(['question', 'weekly_summary']).optional(),
});

export async function handleAiAssistant(req: NodeHttpRequest, res: NodeHttpResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  let rawBody: unknown;
  try {
    rawBody = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request payload.' });
    return;
  }

  const parsed = assistantRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    sendJson(res, 400, { error: 'Invalid request payload.' });
    return;
  }

  const { question, consentGranted, summaryContext, dataPointsUsed = [], requestKind = 'question' } = parsed.data;
  if (!consentGranted) {
    sendJson(res, 403, { error: 'Explicit AI Assistant consent is required before sending data.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, rawBody as Record<string, unknown>, true);
  if (!authResult.authenticated) {
    sendJson(res, 401, { error: 'Sign in is required to use the AI Assistant.' });
    return;
  }

  if (detectEmergencyKeywords(question)) {
    sendJson(res, 200, {
      emergencyWarning: true,
      measuredFacts: 'Your message mentions symptoms that may require urgent medical attention.',
      context:
        'If you or someone with you is experiencing these symptoms right now, please call 112 (or your local emergency number) or go to the nearest emergency department immediately. CureNest cannot assess emergencies.',
      dataUsed: [],
      insufficientData: false,
    });
    return;
  }

  if (!process.env['GEMINI_API_KEY']) {
    sendJson(res, 503, {
      error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in environment variables.',
    });
    return;
  }

  const cleanQuestion = sanitizeSummaryText(question);
  const cleanContext = sanitizeSummaryText(summaryContext);

  const systemInstruction = `You are CureNest's calm, strictly non-diagnostic health data summarizer.
Mandatory rules:
1. NEVER diagnose a condition, prescribe or suggest medicines/supplements, or give dose advice.
2. NEVER label any reading as "good", "bad", "normal", "abnormal", "healthy", "unhealthy", "risky", or "dangerous". Describe numerical differences strictly as "higher" or "lower".
3. ALWAYS separate measured facts from general educational context.
4. If the provided summary lacks data for what the user asked, explicitly state "Not enough data" and do NOT guess or fabricate numbers.
5. Never invent readings, dates, or trends not present in the summary context.
6. If the user asks about emergency symptoms, tell them to call 112 or get care now.
7. Keep prose clear, plain-language, concise, and adult-appropriate.
8. Return JSON strictly matching the schema.`;

  const prompt =
    requestKind === 'weekly_summary'
      ? `Provide a plain-language weekly summary strictly based on the measured summary below.\n\nMeasured summary:\n${cleanContext}`
      : `User question: ${cleanQuestion}\n\nMeasured summary (no names or contact info):\n${cleanContext}`;

  try {
    const ai = getAiClient();
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      system_instruction: systemInstruction,
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            measuredFacts: {
              type: 'string',
              description: 'Exact facts and numbers directly from the provided summary, or state Not enough data.',
            },
            context: {
              type: 'string',
              description: 'Plain-language non-diagnostic explanation using only higher/lower phrasing.',
            },
            dataUsed: {
              type: 'array',
              items: { type: 'string' },
              description: 'List of dates and metrics referenced.',
            },
            insufficientData: {
              type: 'boolean',
              description: 'True when the summary does not contain enough readings to answer.',
            },
          },
          required: ['measuredFacts', 'context', 'dataUsed', 'insufficientData'],
        },
      },
    });

    const rawText = interaction.output_text?.trim() || '{}';
    const result = JSON.parse(rawText) as Record<string, unknown>;
    sendJson(res, 200, {
      emergencyWarning: false,
      measuredFacts: typeof result['measuredFacts'] === 'string' ? result['measuredFacts'] : 'Not enough data.',
      context: typeof result['context'] === 'string' ? result['context'] : '',
      dataUsed:
        Array.isArray(result['dataUsed']) && result['dataUsed'].length > 0
          ? result['dataUsed']
          : dataPointsUsed,
      insufficientData: Boolean(result['insufficientData']),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to generate summary right now.';
    sendJson(res, 502, { error: message });
  }
}

// ---- /api/ai/agent ----
export async function handleAiAgent(req: NodeHttpRequest, res: NodeHttpResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  let rawBody: unknown;
  try {
    rawBody = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request payload.' });
    return;
  }

  const parsed = healthAgentRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    sendJson(res, 400, { error: 'Invalid AI Health Agent request payload.' });
    return;
  }

  if (!parsed.data.consentGranted) {
    sendJson(res, 403, { error: 'Explicit AI Health Agent consent is required before sending data.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, rawBody as Record<string, unknown>, true);
  if (!authResult.authenticated) {
    sendJson(res, 401, { error: 'Sign in is required to use the AI Health Agent.' });
    return;
  }

  const emergencyCheck = detectEmergencySymptomText(
    `${parsed.data.question}\n${parsed.data.symptomsText || ''}`
  );
  if (emergencyCheck.isEmergency) {
    sendJson(res, 200, buildEmergencyAgentResponse(emergencyCheck.matchedTriggers));
    return;
  }

  if (!process.env['GEMINI_API_KEY']) {
    sendJson(res, 503, {
      error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in environment variables.',
    });
    return;
  }

  try {
    const ai = getAiClient();
    const agentReply = await runHealthAgent(ai, parsed.data);
    sendJson(res, 200, agentReply);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to run AI Health Agent right now.';
    sendJson(res, 502, { error: message });
  }
}

// ---- /api/ocr/extract ----
const ocrSchema = z.object({
  consentGranted: z.boolean(),
  demoMode: z.boolean().optional(),
  mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  base64Data: z.string().min(20).max(14_500_000),
  profileName: z.string().max(120).optional(),
});

export async function handleOcrExtract(req: NodeHttpRequest, res: NodeHttpResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  let rawBody: unknown;
  try {
    rawBody = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 413, { error: err instanceof Error ? err.message : 'Invalid upload payload.' });
    return;
  }

  const parsed = ocrSchema.safeParse(rawBody);
  if (!parsed.success) {
    sendJson(res, 400, { error: 'Invalid upload payload. Allowed formats: PDF, JPG, PNG up to 10 MB.' });
    return;
  }

  const { consentGranted, mimeType, base64Data, profileName } = parsed.data;
  if (!consentGranted) {
    sendJson(res, 403, { error: 'Explicit OCR extraction consent is required before scanning a document.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, rawBody as Record<string, unknown>, true);
  if (!authResult.authenticated) {
    sendJson(res, 401, { error: 'Sign in is required to scan medical records.' });
    return;
  }

  const estimatedBytes = Math.ceil((base64Data.length * 3) / 4);
  if (estimatedBytes > 10 * 1024 * 1024) {
    sendJson(res, 413, { error: 'File exceeds the 10 MB limit.' });
    return;
  }

  if (!process.env['GEMINI_API_KEY']) {
    sendJson(res, 503, {
      error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in environment variables.',
    });
    return;
  }

  try {
    const ai = getAiClient();
    const contentBlock =
      mimeType === 'application/pdf'
        ? { type: 'document' as const, mime_type: mimeType, data: base64Data }
        : { type: 'image' as const, mime_type: mimeType, data: base64Data };

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: [
        contentBlock,
        {
          type: 'text',
          text: 'Extract only clearly legible text from this medical document into the requested JSON schema. Do NOT guess unclear handwriting; set unclear=true and write "[unclear]" where unreadable. Do NOT give medical advice or interpret values.',
        },
      ],
      system_instruction:
        'You are a careful document transcription assistant. Extract only printed or clearly legible handwritten fields from medical documents. Never guess ambiguous text or numbers. Always flag unclear handwriting.',
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            documentType: { type: 'string' },
            patientName: { type: 'string' },
            date: { type: 'string' },
            doctor: { type: 'string' },
            hospital: { type: 'string' },
            prescriptionText: { type: 'string' },
            handwritingWarning: { type: 'boolean' },
            tests: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  value: { type: 'string' },
                  unit: { type: 'string' },
                  referenceRange: { type: 'string' },
                  unclear: { type: 'boolean' },
                },
                required: ['name', 'value', 'unit', 'referenceRange', 'unclear'],
              },
            },
            medications: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  strength: { type: 'string' },
                  dose: { type: 'string' },
                  times: { type: 'string' },
                  unclear: { type: 'boolean' },
                },
                required: ['name', 'strength', 'dose', 'times', 'unclear'],
              },
            },
          },
          required: [
            'documentType',
            'patientName',
            'date',
            'doctor',
            'hospital',
            'prescriptionText',
            'handwritingWarning',
            'tests',
            'medications',
          ],
        },
      },
    });

    const extracted = JSON.parse(interaction.output_text?.trim() || '{}') as Record<string, unknown>;
    const extractedName = typeof extracted['patientName'] === 'string' ? extracted['patientName'].trim() : '';
    const nameMismatch =
      Boolean(profileName && extractedName) &&
      !extractedName.toLowerCase().includes(profileName!.trim().toLowerCase().split(' ')[0]);

    sendJson(res, 200, {
      extracted,
      nameMismatch,
      note: 'Review and edit every field carefully before saving to your health records.',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to extract document text.';
    sendJson(res, 502, { error: message });
  }
}

// ---- /api/engine/run ----
const engineRecordSchema = z.object({
  id: z.string(),
  metricType: z.enum(['heart_rate', 'steps', 'sleep', 'weight', 'blood_pressure']),
  category: z.enum(['activity', 'heart', 'sleep', 'body']),
  value: z.number(),
  systolic: z.number().optional(),
  diastolic: z.number().optional(),
  unit: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  wakeDate: z.string().optional(),
  sourceType: z.enum(['device', 'manual', 'bluetooth', 'ai_extracted', 'sample']),
  sourceApp: z.string(),
  externalId: z.string(),
  deleted: z.boolean().optional(),
});

const engineRuleSchema = z.object({
  id: z.string(),
  metricType: z.enum([
    'heart_rate',
    'steps',
    'sleep',
    'weight',
    'blood_pressure_systolic',
    'blood_pressure_diastolic',
  ]),
  category: z.enum(['activity', 'heart', 'sleep', 'body']),
  condition: z.enum(['above', 'below']),
  limit: z.number(),
  repeatCount: z.number().int().min(1).max(20),
  windowHours: z.number().min(1).max(720),
  enabled: z.boolean(),
});

const engineRunSchema = z.object({
  records: z.array(engineRecordSchema).max(2000),
  rules: z.array(engineRuleSchema).max(50).optional(),
  timezone: z.string().max(80).optional(),
  demoMode: z.boolean().optional(),
});

const CANONICAL_UNITS: Record<string, string> = {
  heart_rate: 'bpm',
  steps: 'steps',
  sleep: 'min',
  weight: 'kg',
  blood_pressure: 'mmHg',
};

const RANGE_BOUNDS: Record<string, { min: number; max: number }> = {
  heart_rate: { min: 25, max: 240 },
  steps: { min: 0, max: 120000 },
  sleep: { min: 1, max: 1440 },
  weight: { min: 20, max: 350 },
};

export async function handleEngineRun(req: NodeHttpRequest, res: NodeHttpResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  let rawBody: unknown;
  try {
    rawBody = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid health engine input.' });
    return;
  }

  const parsed = engineRunSchema.safeParse(rawBody);
  if (!parsed.success) {
    sendJson(res, 400, { error: 'Invalid health engine input.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, rawBody as Record<string, unknown>, true);
  if (!authResult.authenticated) {
    sendJson(res, 401, { error: 'Sign in required.' });
    return;
  }

  const { records, rules = [] } = parsed.data;
  const nowIso = new Date().toISOString();
  const seenKeys = new Set<string>();
  const qualityUpdates: Array<{
    id: string;
    dataQuality: 'ok' | 'suspicious' | 'flagged' | 'duplicate_ignored';
    qualityNote: string;
  }> = [];
  const flagsMap = new Map<
    string,
    { flagKey: string; category: string; type: string; message: string; date: string }
  >();
  const alertsMap = new Map<
    string,
    { ruleId: string; eventKey: string; category: string; metricType: string; summary: string; triggeredAt: string }
  >();

  const validActive: z.infer<typeof engineRecordSchema>[] = [];

  for (const r of records) {
    if (r.deleted) continue;
    const dedupeKey = `${r.sourceApp.toLowerCase()}::${r.externalId.toLowerCase()}`;
    const dayStr = (r.wakeDate || r.endTime || r.startTime).slice(0, 10);

    if (seenKeys.has(dedupeKey)) {
      qualityUpdates.push({
        id: r.id,
        dataQuality: 'duplicate_ignored',
        qualityNote: 'Duplicate sourceApp + externalId skipped.',
      });
      const fk = `dup_${dedupeKey}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 180);
      flagsMap.set(fk, {
        flagKey: fk,
        category: r.category,
        type: 'duplicate',
        message: `Duplicate ${r.metricType.replace('_', ' ')} entry skipped from ${r.sourceApp}.`,
        date: dayStr,
      });
      continue;
    }
    seenKeys.add(dedupeKey);

    if (r.unit !== CANONICAL_UNITS[r.metricType]) {
      qualityUpdates.push({
        id: r.id,
        dataQuality: 'flagged',
        qualityNote: `Unexpected unit "${r.unit}" (expected ${CANONICAL_UNITS[r.metricType]}).`,
      });
      const fk = `unit_${r.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 180);
      flagsMap.set(fk, {
        flagKey: fk,
        category: r.category,
        type: 'processing_error',
        message: `Unit mismatch on ${r.metricType.replace('_', ' ')} record (${r.unit}).`,
        date: dayStr,
      });
      continue;
    }

    let isSuspicious = false;
    let note = '';
    if (r.metricType === 'blood_pressure') {
      const sys = r.systolic ?? r.value;
      const dia = r.diastolic ?? 0;
      if (sys < 50 || sys > 280 || dia < 30 || dia > 190 || (dia > 0 && sys <= dia)) {
        isSuspicious = true;
        note = `Blood pressure values (${sys}/${dia} mmHg) are outside the expected input range.`;
      }
    } else {
      const b = RANGE_BOUNDS[r.metricType];
      if (b && (r.value < b.min || r.value > b.max)) {
        isSuspicious = true;
        note = `${r.metricType.replace('_', ' ')} value (${r.value} ${r.unit}) is outside the expected input range (${b.min}-${b.max}).`;
      }
    }

    if (isSuspicious) {
      qualityUpdates.push({ id: r.id, dataQuality: 'suspicious', qualityNote: note });
      const fk = `range_${r.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 180);
      flagsMap.set(fk, {
        flagKey: fk,
        category: r.category,
        type: 'range',
        message: note,
        date: dayStr,
      });
    } else {
      qualityUpdates.push({ id: r.id, dataQuality: 'ok', qualityNote: '' });
      validActive.push(r);
    }
  }

  const todayMs = Date.now();
  const activeDates = new Set(
    validActive.filter((r) => r.sourceType !== 'sample').map((r) => (r.wakeDate || r.endTime).slice(0, 10))
  );
  let missingDaysCount = 0;
  for (let i = 1; i <= 7; i++) {
    const d = new Date(todayMs - i * 86400000).toISOString().slice(0, 10);
    if (!activeDates.has(d)) missingDaysCount++;
  }
  if (missingDaysCount > 0) {
    const fk = `missing_7d_${new Date().toISOString().slice(0, 10)}`;
    flagsMap.set(fk, {
      flagKey: fk,
      category: 'system',
      type: 'missing_data',
      message: `${missingDaysCount} of the past 7 days have no saved readings.`,
      date: new Date().toISOString().slice(0, 10),
    });
  }

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const cutoffMs = todayMs - rule.windowHours * 3600000;
    const matching = validActive.filter((r) => {
      if (r.sourceType === 'sample') return false;
      const t = new Date(r.endTime || r.startTime).getTime();
      if (Number.isNaN(t) || t < cutoffMs) return false;

      let val: number | null = null;
      if (rule.metricType === 'blood_pressure_systolic' && r.metricType === 'blood_pressure') {
        val = r.systolic ?? r.value;
      } else if (rule.metricType === 'blood_pressure_diastolic' && r.metricType === 'blood_pressure') {
        val = r.diastolic ?? null;
      } else if (r.metricType === rule.metricType) {
        val = r.value;
      }
      if (val === null) return false;
      return rule.condition === 'above' ? val > rule.limit : val < rule.limit;
    });

    if (matching.length >= rule.repeatCount) {
      const latestMatch = matching.sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime())[0];
      const windowBucket = new Date(latestMatch.endTime).toISOString().slice(0, 13);
      const eventKey = `${rule.id}_${windowBucket}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 180);
      alertsMap.set(eventKey, {
        ruleId: rule.id,
        eventKey,
        category: rule.category,
        metricType: rule.metricType,
        summary: `${matching.length} readings recorded ${rule.condition} your rule limit (${rule.limit}) within ${rule.windowHours}h. This is not an emergency monitoring service.`,
        triggeredAt: latestMatch.endTime,
      });
    }
  }

  sendJson(res, 200, {
    status: flagsMap.size > 0 ? 'warning' : 'ok',
    lastRunAt: nowIso,
    processedCount: records.length,
    qualityUpdates,
    flags: Array.from(flagsMap.values()),
    alerts: Array.from(alertsMap.values()),
  });
}

// ---- /api/whatsapp/status & /api/whatsapp/send-alert ----
export function handleWhatsappStatus(_req: NodeHttpRequest, res: NodeHttpResponse): void {
  const configured = Boolean(
    process.env['WHATSAPP_ACCESS_TOKEN'] && process.env['WHATSAPP_PHONE_NUMBER_ID']
  );
  sendJson(res, 200, {
    configured,
    templateName: process.env['WHATSAPP_TEMPLATE_NAME'] || 'curenest_alert_notice',
    note: configured
      ? 'WhatsApp Business Platform credentials detected on server.'
      : 'WhatsApp Business credentials are not configured on this server. Recipients can still save opt-in preferences.',
  });
}

const waSendSchema = z.object({
  toPhoneE164: z.string().regex(/^\+[1-9]\d{7,14}$/),
  optedIn: z.boolean(),
});

export async function handleWhatsappSendAlert(req: NodeHttpRequest, res: NodeHttpResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, null, false);
  if (!authResult.authenticated) {
    sendJson(res, 401, { error: 'Sign in required.' });
    return;
  }

  let rawBody: unknown;
  try {
    rawBody = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request payload.' });
    return;
  }

  const parsed = waSendSchema.safeParse(rawBody);
  if (!parsed.success) {
    sendJson(res, 400, { error: 'Valid E.164 phone number is required.' });
    return;
  }
  if (!parsed.data.optedIn) {
    sendJson(res, 403, { error: 'Recipient has opted out. No message sent.' });
    return;
  }

  const now = Date.now();
  const key = authResult.uid || req.ip || 'anon';
  const recent = (waRateMap.get(key) || []).filter((ts) => now - ts < 3600000);
  if (recent.length >= 3) {
    sendJson(res, 429, { error: 'Rate limit reached (max 3 alert notices per hour).' });
    return;
  }

  const token = process.env['WHATSAPP_ACCESS_TOKEN'];
  const phoneId = process.env['WHATSAPP_PHONE_NUMBER_ID'];
  const templateName = process.env['WHATSAPP_TEMPLATE_NAME'] || 'curenest_alert_notice';

  if (!token || !phoneId) {
    sendJson(res, 503, {
      error: 'WhatsApp Business API credentials are not configured on this server.',
    });
    return;
  }

  try {
    const resp = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(phoneId)}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: parsed.data.toPhoneE164.replace('+', ''),
        type: 'template',
        template: {
          name: templateName,
          language: { code: 'en_US' },
        },
      }),
    });
    const data = (await resp.json()) as { messages?: Array<{ id?: string }>; error?: { message?: string } };
    if (!resp.ok) {
      sendJson(res, 502, { error: data?.error?.message || 'WhatsApp delivery failed.' });
      return;
    }
    recent.push(now);
    waRateMap.set(key, recent);
    sendJson(res, 200, { sent: true, messageId: data?.messages?.[0]?.id || null });
  } catch (err) {
    sendJson(res, 502, {
      error: err instanceof Error ? err.message : 'Network error sending WhatsApp notice.',
    });
  }
}

// ---- Google Fit OAuth 2.0 & Firestore-backed REST Sync ----
const GFIT_STATE_COOKIE_OPTS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

export async function handleGoogleFitStatus(req: NodeHttpRequest, res: NodeHttpResponse): Promise<void> {
  const creds = getGoogleFitCredentials();
  const authResult = await verifyRequestAuth(req, null, false);

  let connected = false;
  let connectedAt: string | null = null;
  let lastSyncAt: string | null = null;
  let lastError: string | null = null;

  if (authResult.authenticated && authResult.uid && authResult.idToken) {
    try {
      const dbRecord = await getGoogleFitRecordFromDb(authResult.uid, authResult.idToken);
      if (dbRecord) {
        connected = true;
        connectedAt = dbRecord.connectedAt;
        lastSyncAt = dbRecord.lastSyncAt;
        lastError = dbRecord.lastError;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Unable to load Google Fit status.';
    }
  }

  const clientIdDiagnostics = getGoogleFitClientIdDiagnostics();

  sendJson(res, 200, {
    configured: creds.configured,
    apiKeyConfigured: creds.apiKeyConfigured,
    missingSecrets: creds.missing,
    clientId: clientIdDiagnostics.clientId,
    clientIdEnvVar: clientIdDiagnostics.envVarName,
    connected,
    connectedAt,
    lastSyncAt,
    lastError,
    redirectUri: getRedirectUri(),
    jsOrigin: getJsOrigin(),
    scopes: GOOGLE_FIT_SCOPES,
  });
}

export async function handleGoogleFitAuthUrl(req: NodeHttpRequest, res: NodeHttpResponse): Promise<void> {
  const authResult = await verifyRequestAuth(req, null, false);
  if (!authResult.authenticated || !authResult.uid || !authResult.idToken) {
    sendJson(res, 401, { error: 'Sign in with your Google account before connecting Google Fit.' });
    return;
  }

  const creds = getGoogleFitCredentials();
  if (!creds.configured) {
    sendJson(res, 503, {
      error: `Missing server secret(s): ${creds.missing.join(', ')}. Add them in environment variables first.`,
      missingSecrets: creds.missing,
      redirectUri: getRedirectUri(),
    });
    return;
  }

  const { state, nonce, ctxCookie } = createStatelessOAuthChallenge(authResult.uid, authResult.idToken);
  appendSetCookie(res, STATE_COOKIE_NAME, nonce, {
    ...GFIT_STATE_COOKIE_OPTS,
    maxAgeMs: 10 * 60 * 1000,
  });
  appendSetCookie(res, OAUTH_CTX_COOKIE_NAME, ctxCookie, {
    ...GFIT_STATE_COOKIE_OPTS,
    maxAgeMs: 10 * 60 * 1000,
  });

  sendJson(res, 200, {
    url: buildGoogleFitAuthUrl(creds.clientId, state),
    redirectUri: getRedirectUri(),
  });
}

export async function handleAuthCallback(req: NodeHttpRequest, res: NodeHttpResponse): Promise<void> {
  const oauthError = readQueryParam(req, 'error');
  const oauthErrorDesc = readQueryParam(req, 'error_description');
  const code = readQueryParam(req, 'code');
  const state = readQueryParam(req, 'state');

  const cookies = parseCookies(req);
  const cookieNonce = cookies[STATE_COOKIE_NAME];
  const ctxCookie = cookies[OAUTH_CTX_COOKIE_NAME];

  clearCookie(res, STATE_COOKIE_NAME, GFIT_STATE_COOKIE_OPTS);
  clearCookie(res, OAUTH_CTX_COOKIE_NAME, GFIT_STATE_COOKIE_OPTS);

  if (oauthError) {
    const msg = oauthErrorDesc || `Google returned OAuth error: ${oauthError}`;
    sendHtml(res, 400, renderOAuthCallbackHtml(false, msg));
    return;
  }

  const verifiedChallenge = await verifyStatelessOAuthChallenge({
    incomingState: state,
    cookieNonce,
    ctxCookie,
  });

  if (!code || !verifiedChallenge.valid || !verifiedChallenge.uid || !verifiedChallenge.idToken) {
    sendHtml(
      res,
      400,
      renderOAuthCallbackHtml(
        false,
        'Invalid or expired OAuth state. Make sure third-party cookies are allowed in your browser and try connecting again.'
      )
    );
    return;
  }

  try {
    const tokens = await exchangeCodeForTokens(code);

    // Preserve prior refreshToken/lastSyncAt if reconnecting and Google omits refresh_token
    let existingRecord: Awaited<ReturnType<typeof getGoogleFitRecordFromDb>> = null;
    try {
      existingRecord = await getGoogleFitRecordFromDb(verifiedChallenge.uid, verifiedChallenge.idToken);
    } catch {
      existingRecord = null;
    }

    await saveGoogleFitRecordToDb(verifiedChallenge.uid, verifiedChallenge.idToken, {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken || existingRecord?.refreshToken,
      tokenExpiresAtMs: Date.now() + tokens.expiresInSec * 1000,
      scope: tokens.scope,
      connectedAt: existingRecord?.connectedAt || new Date().toISOString(),
      lastSyncAt: existingRecord?.lastSyncAt || null,
      lastError: null,
    });

    sendHtml(res, 200, renderOAuthCallbackHtml(true));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Google Fit token exchange failed.';
    console.error('Google Fit callback error:', msg);
    // Avoid 502/503/504 so upstream proxies don't intercept the HTML response
    sendHtml(res, 500, renderOAuthCallbackHtml(false, msg));
  }
}

const gfitSyncBodySchema = z.object({
  timezone: z.string().max(80).optional(),
});

export async function handleGoogleFitSync(req: NodeHttpRequest, res: NodeHttpResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  const originHeader = getHeaderString(req, 'origin');
  if (originHeader && !isAllowedRequestOrigin(originHeader)) {
    sendJson(res, 403, { error: 'Forbidden request origin.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, null, false);
  if (!authResult.authenticated || !authResult.uid || !authResult.idToken) {
    sendJson(res, 401, { error: 'Sign in required to sync Google Fit.' });
    return;
  }

  let rawBody: unknown = {};
  try {
    rawBody = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { error: 'Invalid sync request.' });
    return;
  }

  const parsed = gfitSyncBodySchema.safeParse(rawBody || {});
  if (!parsed.success) {
    sendJson(res, 400, { error: 'Invalid sync request.' });
    return;
  }

  let dbRecord: Awaited<ReturnType<typeof getGoogleFitRecordFromDb>> = null;
  try {
    dbRecord = await getGoogleFitRecordFromDb(authResult.uid, authResult.idToken);
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : 'Failed to read Google Fit credentials.' });
    return;
  }

  if (!dbRecord) {
    sendJson(res, 401, {
      error: 'Google Fit is not connected for this account. Click "Connect Google Fit" first.',
    });
    return;
  }

  try {
    const accessToken = await ensureFreshAccessToken(authResult.uid, authResult.idToken, dbRecord);
    const result = await syncLast30DaysFromGoogleFit(accessToken, parsed.data.timezone);
    const syncedAt = new Date().toISOString();
    const lastError = result.warnings.length > 0 ? result.warnings.join(' | ') : null;

    await updateGoogleFitSyncStatusInDb(authResult.uid, authResult.idToken, {
      lastSyncAt: syncedAt,
      lastError,
    });

    sendJson(res, 200, {
      ...result,
      syncedAt,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Google Fit sync failed.';
    await updateGoogleFitSyncStatusInDb(authResult.uid, authResult.idToken, {
      lastError: msg,
    }).catch(() => {});
    sendJson(res, 500, { error: msg });
  }
}

export async function handleGoogleFitDisconnect(req: NodeHttpRequest, res: NodeHttpResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  const originHeader = getHeaderString(req, 'origin');
  if (originHeader && !isAllowedRequestOrigin(originHeader)) {
    sendJson(res, 403, { error: 'Forbidden request origin.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, null, false);
  if (!authResult.authenticated || !authResult.uid || !authResult.idToken) {
    sendJson(res, 401, { error: 'Sign in required.' });
    return;
  }

  try {
    const dbRecord = await getGoogleFitRecordFromDb(authResult.uid, authResult.idToken);
    if (dbRecord) {
      await revokeGoogleToken(dbRecord.refreshToken || dbRecord.accessToken);
      await deleteGoogleFitRecordFromDb(authResult.uid, authResult.idToken);
    }
    sendJson(res, 200, { ok: true });
  } catch (err) {
    sendJson(res, 500, {
      error: err instanceof Error ? err.message : 'Failed to disconnect Google Fit.',
    });
  }
}
