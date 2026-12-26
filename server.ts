import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import {
  GOOGLE_FIT_SCOPES,
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  buildGoogleFitAuthUrl,
  consumeOAuthState,
  createOAuthState,
  createSessionId,
  createSessionTtl,
  deleteGoogleFitSession,
  ensureFreshAccessToken,
  exchangeCodeForTokens,
  getGoogleFitCredentials,
  getGoogleFitSession,
  getJsOrigin,
  getRedirectUri,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  revokeGoogleToken,
  saveGoogleFitSession,
  syncLast30DaysFromGoogleFit,
} from './server/googleFit.ts';
import {
  buildEmergencyAgentResponse,
  detectEmergencySymptomText,
  healthAgentRequestSchema,
  runHealthAgent,
} from './server/healthAgent.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Load Firebase projectId from firebase-applet-config.json if available
let firebaseProjectId = process.env.FIREBASE_PROJECT_ID || '';
try {
  const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    if (cfg && typeof cfg.projectId === 'string') {
      firebaseProjectId = cfg.projectId;
    }
  }
} catch {
  // Ignore config read error; token verifier checks firebaseProjectId
}

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const app = express();
app.disable('x-powered-by');
// Required behind AI Studio Nginx proxy so Secure; SameSite=None cookies are emitted properly
app.set('trust proxy', 1);
app.use(express.json({ limit: '15mb' }));
app.use(cookieParser());

// Simple per-IP/user in-memory rate limit for WhatsApp & AI endpoints
const waRateMap = new Map<string, number[]>();

interface AuthResult {
  authenticated: boolean;
  uid: string | null;
  email: string | null;
  isDemo: boolean;
}

async function verifyRequestAuth(req: Request, allowDemo: boolean): Promise<AuthResult> {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (!token || !firebaseProjectId) {
      return { authenticated: false, uid: null, email: null, isDemo: false };
    }
    try {
      const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
        issuer: `https://securetoken.google.com/${firebaseProjectId}`,
        audience: firebaseProjectId,
      });
      const uid = typeof payload.sub === 'string' ? payload.sub : null;
      const email = typeof payload.email === 'string' ? payload.email : null;
      if (uid) {
        return { authenticated: true, uid, email, isDemo: false };
      }
    } catch {
      return { authenticated: false, uid: null, email: null, isDemo: false };
    }
  }
  if (allowDemo && req.body?.demoMode === true) {
    return { authenticated: true, uid: 'demo-user', email: null, isDemo: true };
  }
  return { authenticated: false, uid: null, email: null, isDemo: false };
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
  // Strip accidental email/phone patterns before sending to Gemini
  return raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/\+?\d[\d\s\-()]{7,}\d/g, '[redacted-phone]');
}

const assistantRequestSchema = z.object({
  question: z.string().min(1).max(1200),
  consentGranted: z.boolean(),
  demoMode: z.boolean().optional(),
  summaryContext: z.string().max(12000),
  dataPointsUsed: z.array(z.string().max(200)).max(60).optional(),
  requestKind: z.enum(['question', 'weekly_summary']).optional(),
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, service: 'curenest-server', geminiConfigured: Boolean(process.env.GEMINI_API_KEY) });
});

// Prompt 12: AI Health Assistant (server-side only, consent-gated, anonymized summary)
app.post('/api/ai/assistant', async (req: Request, res: Response) => {
  const parsed = assistantRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request payload.' });
    return;
  }

  const { question, consentGranted, summaryContext, dataPointsUsed = [], requestKind = 'question' } = parsed.data;
  if (!consentGranted) {
    res.status(403).json({ error: 'Explicit AI Assistant consent is required before sending data.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, true);
  if (!authResult.authenticated) {
    res.status(401).json({ error: 'Sign in is required to use the AI Assistant.' });
    return;
  }

  // Emergency symptom guard (runs before any model call)
  if (detectEmergencyKeywords(question)) {
    res.json({
      emergencyWarning: true,
      measuredFacts: 'Your message mentions symptoms that may require urgent medical attention.',
      context: 'If you or someone with you is experiencing these symptoms right now, please call 112 (or your local emergency number) or go to the nearest emergency department immediately. CureNest cannot assess emergencies.',
      dataUsed: [],
      insufficientData: false,
    });
    return;
  }

  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({
      error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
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
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      system_instruction: systemInstruction,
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
    const result = JSON.parse(rawText);
    res.json({
      emergencyWarning: false,
      measuredFacts: typeof result.measuredFacts === 'string' ? result.measuredFacts : 'Not enough data.',
      context: typeof result.context === 'string' ? result.context : '',
      dataUsed: Array.isArray(result.dataUsed) && result.dataUsed.length > 0 ? result.dataUsed : dataPointsUsed,
      insufficientData: Boolean(result.insufficientData),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to generate summary right now.';
    res.status(502).json({ error: message });
  }
});

// AI Health Agent (server-side only, consent-gated, code-computed stats, no name/email)
app.post('/api/ai/agent', async (req: Request, res: Response) => {
  const parsed = healthAgentRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid AI Health Agent request payload.' });
    return;
  }

  if (!parsed.data.consentGranted) {
    res.status(403).json({ error: 'Explicit AI Health Agent consent is required before sending data.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, true);
  if (!authResult.authenticated) {
    res.status(401).json({ error: 'Sign in is required to use the AI Health Agent.' });
    return;
  }

  // Emergency guard runs immediately before checking model/quota so 112 notice is never blocked
  const emergencyCheck = detectEmergencySymptomText(
    `${parsed.data.question}\n${parsed.data.symptomsText || ''}`
  );
  if (emergencyCheck.isEmergency) {
    res.json(buildEmergencyAgentResponse(emergencyCheck.matchedTriggers));
    return;
  }

  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({
      error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
    });
    return;
  }

  try {
    const agentReply = await runHealthAgent(ai, parsed.data);
    res.json(agentReply);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to run AI Health Agent right now.';
    res.status(502).json({ error: message });
  }
});

// Prompt 13: Medical Records OCR extraction (server-side Gemini multimodal, consent-gated)
const ocrSchema = z.object({
  consentGranted: z.boolean(),
  demoMode: z.boolean().optional(),
  mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  base64Data: z.string().min(20).max(14_500_000),
  profileName: z.string().max(120).optional(),
});

app.post('/api/ocr/extract', async (req: Request, res: Response) => {
  const parsed = ocrSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid upload payload. Allowed formats: PDF, JPG, PNG up to 10 MB.' });
    return;
  }

  const { consentGranted, mimeType, base64Data, profileName } = parsed.data;
  if (!consentGranted) {
    res.status(403).json({ error: 'Explicit OCR extraction consent is required before scanning a document.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, true);
  if (!authResult.authenticated) {
    res.status(401).json({ error: 'Sign in is required to scan medical records.' });
    return;
  }

  const estimatedBytes = Math.ceil((base64Data.length * 3) / 4);
  if (estimatedBytes > 10 * 1024 * 1024) {
    res.status(413).json({ error: 'File exceeds the 10 MB limit.' });
    return;
  }

  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({
      error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
    });
    return;
  }

  try {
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
      system_instruction: 'You are a careful document transcription assistant. Extract only printed or clearly legible handwritten fields from medical documents. Never guess ambiguous text or numbers. Always flag unclear handwriting.',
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
          required: ['documentType', 'patientName', 'date', 'doctor', 'hospital', 'prescriptionText', 'handwritingWarning', 'tests', 'medications'],
        },
      },
    });

    const extracted = JSON.parse(interaction.output_text?.trim() || '{}');
    const extractedName = typeof extracted.patientName === 'string' ? extracted.patientName.trim() : '';
    const nameMismatch =
      Boolean(profileName && extractedName) &&
      !extractedName.toLowerCase().includes(profileName!.trim().toLowerCase().split(' ')[0]);

    res.json({
      extracted,
      nameMismatch,
      note: 'Review and edit every field carefully before saving to your health records.',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to extract document text.';
    res.status(502).json({ error: message });
  }
});

// Prompt 18 & 15: Fixed-rules deterministic Health Engine (NO AI decisions)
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
  metricType: z.enum(['heart_rate', 'steps', 'sleep', 'weight', 'blood_pressure_systolic', 'blood_pressure_diastolic']),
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

app.post('/api/engine/run', async (req: Request, res: Response) => {
  const parsed = engineRunSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid health engine input.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, true);
  if (!authResult.authenticated) {
    res.status(401).json({ error: 'Sign in required.' });
    return;
  }

  const { records, rules = [] } = parsed.data;
  const nowIso = new Date().toISOString();
  const seenKeys = new Set<string>();
  const qualityUpdates: Array<{ id: string; dataQuality: 'ok' | 'suspicious' | 'flagged' | 'duplicate_ignored'; qualityNote: string }> = [];
  const flagsMap = new Map<string, { flagKey: string; category: string; type: string; message: string; date: string }>();
  const alertsMap = new Map<string, { ruleId: string; eventKey: string; category: string; metricType: string; summary: string; triggeredAt: string }>();

  const validActive = [] as z.infer<typeof engineRecordSchema>[];

  for (const r of records) {
    if (r.deleted) continue;
    const dedupeKey = `${r.sourceApp.toLowerCase()}::${r.externalId.toLowerCase()}`;
    const dayStr = (r.wakeDate || r.endTime || r.startTime).slice(0, 10);

    if (seenKeys.has(dedupeKey)) {
      qualityUpdates.push({ id: r.id, dataQuality: 'duplicate_ignored', qualityNote: 'Duplicate sourceApp + externalId skipped.' });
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
      qualityUpdates.push({ id: r.id, dataQuality: 'flagged', qualityNote: `Unexpected unit "${r.unit}" (expected ${CANONICAL_UNITS[r.metricType]}).` });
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

  // Check missing days in last 7 days
  const todayMs = Date.now();
  const activeDates = new Set(validActive.filter((r) => r.sourceType !== 'sample').map((r) => (r.wakeDate || r.endTime).slice(0, 10)));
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

  // Evaluate user-defined alert rules (NO preset medical limits; ignore deleted, sample, suspicious, and old readings outside window)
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

  res.json({
    status: flagsMap.size > 0 ? 'warning' : 'ok',
    lastRunAt: nowIso,
    processedCount: records.length,
    qualityUpdates,
    flags: Array.from(flagsMap.values()),
    alerts: Array.from(alertsMap.values()),
  });
});

// Prompt 16: WhatsApp Business Platform status & safe template sender
app.get('/api/whatsapp/status', (_req: Request, res: Response) => {
  const configured = Boolean(
    process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID
  );
  res.json({
    configured,
    templateName: process.env.WHATSAPP_TEMPLATE_NAME || 'curenest_alert_notice',
    note: configured
      ? 'WhatsApp Business Platform credentials detected on server.'
      : 'WhatsApp Business credentials are not configured on this server. Recipients can still save opt-in preferences.',
  });
});

const waSendSchema = z.object({
  toPhoneE164: z.string().regex(/^\+[1-9]\d{7,14}$/),
  optedIn: z.boolean(),
});

app.post('/api/whatsapp/send-alert', async (req: Request, res: Response) => {
  const authResult = await verifyRequestAuth(req, false);
  if (!authResult.authenticated) {
    res.status(401).json({ error: 'Sign in required.' });
    return;
  }

  const parsed = waSendSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid E.164 phone number is required.' });
    return;
  }
  if (!parsed.data.optedIn) {
    res.status(403).json({ error: 'Recipient has opted out. No message sent.' });
    return;
  }

  // Rate limit: max 3 alerts per hour per user
  const now = Date.now();
  const key = authResult.uid || req.ip || 'anon';
  const recent = (waRateMap.get(key) || []).filter((ts) => now - ts < 3600000);
  if (recent.length >= 3) {
    res.status(429).json({ error: 'Rate limit reached (max 3 alert notices per hour).' });
    return;
  }

  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const templateName = process.env.WHATSAPP_TEMPLATE_NAME || 'curenest_alert_notice';

  if (!token || !phoneId) {
    res.status(503).json({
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
    const data = await resp.json();
    if (!resp.ok) {
      res.status(502).json({ error: data?.error?.message || 'WhatsApp delivery failed.' });
      return;
    }
    recent.push(now);
    waRateMap.set(key, recent);
    res.json({ sent: true, messageId: data?.messages?.[0]?.id || null });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Network error sending WhatsApp notice.' });
  }
});

// ---- Google Fit OAuth 2.0 & REST API Sync (server-side secrets and tokens only) ----
const GFIT_SESSION_COOKIE_OPTS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const GFIT_STATE_COOKIE_OPTS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

app.get('/api/google-fit/status', async (req: Request, res: Response) => {
  const creds = getGoogleFitCredentials();
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getGoogleFitSession(sid);
  const authResult = await verifyRequestAuth(req, false);

  const ownsSession = Boolean(
    session && authResult.authenticated && authResult.uid && session.uid === authResult.uid
  );

  res.json({
    configured: creds.configured,
    apiKeyConfigured: creds.apiKeyConfigured,
    missingSecrets: creds.missing,
    connected: ownsSession,
    connectedAt: ownsSession ? session!.connectedAt : null,
    lastSyncAt: ownsSession ? session!.lastSyncAt : null,
    lastError: ownsSession ? session!.lastError : null,
    redirectUri: getRedirectUri(),
    jsOrigin: getJsOrigin(),
    scopes: GOOGLE_FIT_SCOPES,
  });
});

app.get('/api/google-fit/auth-url', async (req: Request, res: Response) => {
  const authResult = await verifyRequestAuth(req, false);
  if (!authResult.authenticated || !authResult.uid) {
    res.status(401).json({ error: 'Sign in with your Google account before connecting Google Fit.' });
    return;
  }

  const creds = getGoogleFitCredentials();
  if (!creds.configured) {
    res.status(503).json({
      error: `Missing server secret(s): ${creds.missing.join(', ')}. Add them in Settings > Secrets first.`,
      missingSecrets: creds.missing,
      redirectUri: getRedirectUri(),
    });
    return;
  }

  const { state, nonce } = createOAuthState(authResult.uid);
  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...GFIT_STATE_COOKIE_OPTS,
    maxAge: 10 * 60 * 1000,
  });

  res.json({
    url: buildGoogleFitAuthUrl(creds.clientId, state),
    redirectUri: getRedirectUri(),
  });
});

// Register BOTH /auth/callback and /auth/callback/ so trailing slash changes never 404
app.get(['/auth/callback', '/auth/callback/'], async (req: Request, res: Response) => {
  const oauthError = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const oauthErrorDesc =
    typeof req.query['error_description'] === 'string' ? req.query['error_description'] : undefined;
  const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const cookieNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

  res.clearCookie(STATE_COOKIE_NAME, GFIT_STATE_COOKIE_OPTS);

  if (oauthError) {
    const msg = oauthErrorDesc || `Google returned OAuth error: ${oauthError}`;
    res.status(400).type('html').send(renderOAuthCallbackHtml(false, msg));
    return;
  }

  const consumed = consumeOAuthState(state, cookieNonce);
  if (!code || !consumed.valid || !consumed.uid) {
    res
      .status(400)
      .type('html')
      .send(
        renderOAuthCallbackHtml(
          false,
          'Invalid or expired OAuth state. Make sure third-party cookies are allowed in your browser and try connecting again.'
        )
      );
    return;
  }

  try {
    const tokens = await exchangeCodeForTokens(code);
    const sessionId = createSessionId();
    saveGoogleFitSession(sessionId, {
      uid: consumed.uid,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      tokenExpiresAtMs: Date.now() + tokens.expiresInSec * 1000,
      scope: tokens.scope,
      connectedAt: new Date().toISOString(),
      lastSyncAt: null,
      lastError: null,
      sessionExpiresAt: createSessionTtl(),
    });

    res.cookie(SESSION_COOKIE_NAME, sessionId, {
      ...GFIT_SESSION_COOKIE_OPTS,
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    res.type('html').send(renderOAuthCallbackHtml(true));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Google Fit token exchange failed.';
    console.error('Google Fit callback error:', msg);
    // Do NOT return 502/503/504 from /auth/callback (Nginx intercepts with warmup.html)
    res.status(500).type('html').send(renderOAuthCallbackHtml(false, msg));
  }
});

const gfitSyncBodySchema = z.object({
  timezone: z.string().max(80).optional(),
});

app.post('/api/google-fit/sync', async (req: Request, res: Response) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden request origin.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, false);
  if (!authResult.authenticated || !authResult.uid) {
    res.status(401).json({ error: 'Sign in required to sync Google Fit.' });
    return;
  }

  const parsed = gfitSyncBodySchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid sync request.' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getGoogleFitSession(sid);
  if (!sid || !session || session.uid !== authResult.uid) {
    res.status(401).json({ error: 'Google Fit is not connected for this account. Click "Connect Google Fit" first.' });
    return;
  }

  try {
    const accessToken = await ensureFreshAccessToken(sid, session);
    const result = await syncLast30DaysFromGoogleFit(accessToken, parsed.data.timezone);
    const syncedAt = new Date().toISOString();
    session.lastSyncAt = syncedAt;
    session.lastError = result.warnings.length > 0 ? result.warnings.join(' | ') : null;
    saveGoogleFitSession(sid, session);

    res.json({
      ...result,
      syncedAt,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Google Fit sync failed.';
    session.lastError = msg;
    saveGoogleFitSession(sid, session);
    res.status(500).json({ error: msg });
  }
});

app.post('/api/google-fit/disconnect', async (req: Request, res: Response) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden request origin.' });
    return;
  }

  const authResult = await verifyRequestAuth(req, false);
  if (!authResult.authenticated || !authResult.uid) {
    res.status(401).json({ error: 'Sign in required.' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getGoogleFitSession(sid);
  if (session && session.uid === authResult.uid) {
    await revokeGoogleToken(session.refreshToken || session.accessToken);
    deleteGoogleFitSession(sid);
  }
  res.clearCookie(SESSION_COOKIE_NAME, GFIT_SESSION_COOKIE_OPTS);
  res.json({ ok: true });
});

// Error handler
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Server error:', err.message);
  res.status(500).json({ error: 'Internal server error' });
});

async function startServer() {
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: process.env.DISABLE_HMR !== 'true' },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CureNest server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start CureNest server:', err);
  process.exit(1);
});
