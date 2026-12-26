import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';

export const HEALTH_AGENT_SYSTEM_INSTRUCTION = `You are a careful health information assistant, not a doctor.
- Use only the data given. Never invent readings.
- If information is missing, ask up to 3 short questions first.
- Give up to 3 possible reasons, most likely first, each with the data and dates supporting it, and low, medium or high confidence.
- Never diagnose or suggest medicines or dose changes.
- Say when to see a doctor.
- For chest pain, trouble breathing, fainting, stroke signs or thoughts of self-harm, tell the user to call 112 or get help immediately, before anything else.
- Use simple language.

Output requirements:
- Return JSON strictly matching the schema.
- If data is missing or thin, include up to 3 short clarifying questions in clarifyingQuestions, set insufficientData to true if you cannot evaluate trends from the data given, and still clearly explain what is missing without inventing readings.
- Keep possibleReasons ordered most likely first (0 to 3 items). Each item must cite the specific data values and dates from the provided context in supportingDataAndDates and set confidence to "low", "medium", or "high".
- Do not name medical diagnoses as conclusions, never suggest starting/stopping/changing any medicine or dose, and keep safeNextSteps strictly practical and non-pharmacological (hydration, sleep timing, light movement, logging readings, speaking with a doctor).`;

export const healthAgentRequestSchema = z.object({
  question: z.string().min(1).max(1500),
  consentGranted: z.boolean(),
  demoMode: z.boolean().optional(),
  summaryContext: z.string().max(16000),
  symptomsText: z.string().max(1200).optional(),
  missingProfileFields: z.array(z.string().max(80)).max(20).optional(),
  dataPointsUsed: z.array(z.string().max(200)).max(60).optional(),
  requestKind: z.enum(['agent_check', 'question', 'weekly_summary']).optional(),
});

export type HealthAgentRequest = z.infer<typeof healthAgentRequestSchema>;

export interface PossibleReason {
  reason: string;
  supportingDataAndDates: string;
  confidence: 'low' | 'medium' | 'high';
}

export interface HealthAgentResponse {
  emergencyWarning: boolean;
  emergencyNotice: string;
  clarifyingQuestions: string[];
  summary: string;
  whatChanged: string;
  possibleReasons: PossibleReason[];
  safeNextSteps: string[];
  whenToSeeDoctor: string;
  dataUsed: string[];
  insufficientData: boolean;
}

const EMERGENCY_PATTERNS = [
  'chest pain',
  'chest tightness',
  'chest pressure',
  'pain in chest',
  'crushing chest',
  'trouble breathing',
  'difficulty breathing',
  'hard to breathe',
  'cannot breathe',
  "can't breathe",
  'shortness of breath',
  'short of breath',
  'struggling to breathe',
  'breathless',
  'fainting',
  'fainted',
  'passed out',
  'pass out',
  'passing out',
  'unconscious',
  'lost consciousness',
  'blacked out',
  'stroke signs',
  'stroke',
  'face drooping',
  'facial droop',
  'slurred speech',
  'trouble speaking',
  'arm weakness',
  'one-sided weakness',
  'sudden numbness',
  'sudden confusion',
  'sudden vision loss',
  'thoughts of self-harm',
  'thoughts of self harm',
  'self-harm',
  'self harm',
  'hurt myself',
  'harm myself',
  'kill myself',
  'suicidal',
  'suicide',
  'end my life',
  'heart attack',
  'anaphylaxis',
  'swelling throat',
  'severe bleeding',
  'coughing blood',
  'vomiting blood',
];

export function detectEmergencySymptomText(rawText: string): {
  isEmergency: boolean;
  matchedTriggers: string[];
} {
  if (!rawText.trim()) {
    return { isEmergency: false, matchedTriggers: [] };
  }

  // Remove explicit simple negations so phrases like "no chest pain" don't false-trigger
  const lower = rawText
    .toLowerCase()
    .replace(
      /\b(no|not having|without|denies|never had)\s+(any\s+)?(chest pain|chest tightness|chest pressure|trouble breathing|difficulty breathing|shortness of breath|fainting|stroke signs|stroke|self[- ]harm|suicidal thoughts?)\b/gi,
      ''
    );

  const matched = EMERGENCY_PATTERNS.filter((pattern) => {
    const idx = lower.indexOf(pattern);
    if (idx === -1) return false;
    const before = lower.slice(Math.max(0, idx - 18), idx);
    if (/\b(no|not|without|denies|never)\s+(any\s+)?$/.test(before)) {
      return false;
    }
    return true;
  });

  return {
    isEmergency: matched.length > 0,
    matchedTriggers: matched,
  };
}

export function sanitizePromptText(raw: string): string {
  return raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/\+?\d[\d\s\-()]{7,}\d/g, '[redacted-phone]');
}

export function buildEmergencyAgentResponse(matchedTriggers: string[]): HealthAgentResponse {
  return {
    emergencyWarning: true,
    emergencyNotice:
      'Call 112 (or your local emergency number) or get emergency medical help immediately. Do not wait or use this app to check urgent symptoms.',
    clarifyingQuestions: [],
    summary:
      'Your message or symptoms mention urgent warning signs that need immediate emergency medical help right now.',
    whatChanged:
      'Urgent symptoms such as chest pain, trouble breathing, fainting, stroke signs, or thoughts of self-harm cannot be checked safely with tracked trends.',
    possibleReasons: [],
    safeNextSteps: [
      'Call 112 or go to the nearest emergency department immediately.',
      'If someone is nearby, tell them right now and ask them to stay with you.',
      'Do not drive yourself or delay getting emergency care.',
    ],
    whenToSeeDoctor:
      'Immediately right now — call 112 or seek urgent emergency care before anything else.',
    dataUsed:
      matchedTriggers.length > 0
        ? [`Urgent symptom screen (${matchedTriggers.slice(0, 3).join(', ')})`]
        : ['Urgent symptom screen'],
    insufficientData: false,
  };
}

export const HEALTH_AGENT_RESPONSE_SCHEMA = {
  type: 'object' as const,
  properties: {
    emergencyWarning: {
      type: 'boolean' as const,
      description:
        'True ONLY if emergency signs (chest pain, trouble breathing, fainting, stroke signs, or thoughts of self-harm) appear in the input.',
    },
    emergencyNotice: {
      type: 'string' as const,
      description:
        'Empty string unless emergencyWarning is true, in which case state clearly to call 112 or get help immediately before anything else.',
    },
    clarifyingQuestions: {
      type: 'array' as const,
      items: { type: 'string' as const },
      description:
        'Up to 3 short questions if important profile or reading data is missing. Empty array if key information is already provided.',
    },
    summary: {
      type: 'string' as const,
      description: 'Plain-language summary of what the provided data shows.',
    },
    whatChanged: {
      type: 'string' as const,
      description:
        'Exact changes seen across dates in the provided calculations (or state if there is not enough dated data to compare changes).',
    },
    possibleReasons: {
      type: 'array' as const,
      items: {
        type: 'object' as const,
        properties: {
          reason: { type: 'string' as const },
          supportingDataAndDates: { type: 'string' as const },
          confidence: { type: 'string' as const, enum: ['low', 'medium', 'high'] },
        },
        required: ['reason', 'supportingDataAndDates', 'confidence'],
      },
      description: 'Up to 3 non-diagnostic possible reasons ordered most likely first.',
    },
    safeNextSteps: {
      type: 'array' as const,
      items: { type: 'string' as const },
      description:
        'Simple, safe non-medication steps (sleep routine, hydration, logging, doctor discussion). Never suggest medicines or dose changes.',
    },
    whenToSeeDoctor: {
      type: 'string' as const,
      description: 'Clear guidance on signs or timeframes for seeing a doctor.',
    },
    dataUsed: {
      type: 'array' as const,
      items: { type: 'string' as const },
      description: 'List of sources, metrics, and dates actually referenced.',
    },
    insufficientData: {
      type: 'boolean' as const,
      description: 'True when data is missing or too limited to draw trend conclusions.',
    },
  },
  required: [
    'emergencyWarning',
    'emergencyNotice',
    'clarifyingQuestions',
    'summary',
    'whatChanged',
    'possibleReasons',
    'safeNextSteps',
    'whenToSeeDoctor',
    'dataUsed',
    'insufficientData',
  ],
};

function normalizeConfidence(val: unknown): 'low' | 'medium' | 'high' {
  if (val === 'high' || val === 'medium' || val === 'low') return val;
  if (typeof val === 'string') {
    const l = val.toLowerCase();
    if (l.includes('high')) return 'high';
    if (l.includes('med')) return 'medium';
  }
  return 'low';
}

export async function runHealthAgent(
  aiClient: GoogleGenAI,
  payload: HealthAgentRequest
): Promise<HealthAgentResponse> {
  const combinedEmergencyText = `${payload.question}\n${payload.symptomsText || ''}`;
  const emergencyCheck = detectEmergencySymptomText(combinedEmergencyText);
  if (emergencyCheck.isEmergency) {
    return buildEmergencyAgentResponse(emergencyCheck.matchedTriggers);
  }

  const cleanQuestion = sanitizePromptText(payload.question);
  const cleanContext = sanitizePromptText(payload.summaryContext);
  const missingList = (payload.missingProfileFields || []).slice(0, 13);

  const userPrompt = [
    `Request type: ${payload.requestKind || 'agent_check'}`,
    `User request/question: ${cleanQuestion}`,
    missingList.length > 0
      ? `Missing profile items (${missingList.length}): ${missingList.join(', ')}`
      : 'All 13 health profile items are filled.',
    '',
    'Anonymized health data & code-calculated statistics (NO names or emails):',
    cleanContext || 'No readings or medical records provided.',
  ].join('\n');

  const interaction = await aiClient.interactions.create({
    model: 'gemini-helium',
    input: userPrompt,
    system_instruction: HEALTH_AGENT_SYSTEM_INSTRUCTION,
    generation_config: {
      thinking_level: 'low',
    },
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: HEALTH_AGENT_RESPONSE_SCHEMA,
    },
  });

  const rawText = interaction.output_text?.trim() || '{}';
  const parsed = JSON.parse(rawText) as Partial<HealthAgentResponse>;

  const emergencyFromModel = Boolean(parsed.emergencyWarning);
  const reasonsRaw = Array.isArray(parsed.possibleReasons) ? parsed.possibleReasons : [];
  const possibleReasons: PossibleReason[] = reasonsRaw.slice(0, 3).map((item) => ({
    reason: typeof item?.reason === 'string' ? item.reason : 'Not enough data to identify a specific reason.',
    supportingDataAndDates:
      typeof item?.supportingDataAndDates === 'string'
        ? item.supportingDataAndDates
        : 'Based on available entries provided.',
    confidence: normalizeConfidence(item?.confidence),
  }));

  const clarifyingQuestions = Array.isArray(parsed.clarifyingQuestions)
    ? parsed.clarifyingQuestions
        .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
        .slice(0, 3)
    : [];

  const safeNextSteps = Array.isArray(parsed.safeNextSteps)
    ? parsed.safeNextSteps.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 6)
    : [];

  const dataUsed =
    Array.isArray(parsed.dataUsed) && parsed.dataUsed.length > 0
      ? parsed.dataUsed.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
      : payload.dataPointsUsed || [];

  return {
    emergencyWarning: emergencyFromModel,
    emergencyNotice: emergencyFromModel
      ? typeof parsed.emergencyNotice === 'string' && parsed.emergencyNotice.trim()
        ? parsed.emergencyNotice
        : 'Call 112 or get emergency help immediately.'
      : '',
    clarifyingQuestions,
    summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary : 'Not enough data provided to summarize.',
    whatChanged:
      typeof parsed.whatChanged === 'string' && parsed.whatChanged.trim()
        ? parsed.whatChanged
        : 'Not enough dated readings to compare changes.',
    possibleReasons,
    safeNextSteps:
      safeNextSteps.length > 0
        ? safeNextSteps
        : ['Fill in any missing health profile details and log readings over several days for clearer tracking.'],
    whenToSeeDoctor:
      typeof parsed.whenToSeeDoctor === 'string' && parsed.whenToSeeDoctor.trim()
        ? parsed.whenToSeeDoctor
        : 'See a doctor if symptoms continue, worsen, or feel unusual for you.',
    dataUsed,
    insufficientData: Boolean(parsed.insufficientData),
  };
}
