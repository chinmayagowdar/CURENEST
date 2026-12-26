import test from 'node:test';
import assert from 'node:assert/strict';
import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import { buildHealthAgentContext } from '../src/lib/agentSummary.ts';
import { defaultSettings } from '../src/services/firestoreService.ts';
import {
  buildEmergencyAgentResponse,
  detectEmergencySymptomText,
  runHealthAgent,
} from './healthAgent.ts';
import type { HealthRecord, MedicalDocument, PrivateProfile, ViewerCategories } from '../src/types/health.ts';

const ALL_CATS: ViewerCategories = {
  activity: true,
  heart: true,
  sleep: true,
  body: true,
  medical_records: true,
  alerts: true,
};

function makeDateKey(daysAgo: number): string {
  const d = new Date(Date.UTC(2026, 11, 25 - daysAgo, 12, 0, 0));
  return d.toISOString().slice(0, 10);
}

const REF_TODAY = '2026-12-25';

function makeNormalData(): {
  profile: PrivateProfile;
  records: HealthRecord[];
  medicalRecords: MedicalDocument[];
} {
  const profile: PrivateProfile = {
    ownerId: 'u1',
    name: 'Aarav Sharma',
    ageYears: 34,
    heightCm: 174,
    weightKg: 71,
    sleepRoutine: '11:00 PM to 6:30 AM (~7.5h)',
    activityRoutine: 'Daily 35 min walk + 2 gym days/week',
    mealsRoutine: '3 balanced home meals daily',
    waterIntake: '2.5 liters/day',
    stressLevel: 'Low',
    workStudyRoutine: '9:30 AM – 6:00 PM software work',
    conditions: 'None',
    currentMedicines: 'None',
    allergies: 'None',
    currentSymptoms: 'None, routine check-in',
    emergencyContactName: 'Priya Sharma',
    emergencyContactPhone: '+91 98765 43210',
    emergencyContactRelation: 'Spouse',
    updatedAt: '2026-12-25T08:00:00Z',
  };

  const records: HealthRecord[] = [];
  for (let i = 0; i < 14; i++) {
    const dk = makeDateKey(i);
    records.push({
      id: `gfit_steps_${dk}`,
      ownerId: 'u1',
      metricType: 'steps',
      category: 'activity',
      value: 8200,
      unit: 'steps',
      startTime: `${dk}T01:00:00Z`,
      endTime: `${dk}T20:00:00Z`,
      sourceType: 'device',
      sourceApp: 'Google Fit',
      externalId: `steps_${dk}`,
      recordedAt: `${dk}T20:00:00Z`,
      updatedAt: `${dk}T20:00:00Z`,
      syncedAt: `${dk}T20:00:00Z`,
      dataQuality: 'ok',
      deleted: false,
    });
    records.push({
      id: `gfit_sleep_${dk}`,
      ownerId: 'u1',
      metricType: 'sleep',
      category: 'sleep',
      value: 450,
      unit: 'min',
      startTime: `${dk}T00:00:00Z`,
      endTime: `${dk}T07:30:00Z`,
      wakeDate: dk,
      sourceType: 'device',
      sourceApp: 'Google Fit',
      externalId: `sleep_${dk}`,
      recordedAt: `${dk}T07:30:00Z`,
      updatedAt: `${dk}T07:30:00Z`,
      syncedAt: `${dk}T07:30:00Z`,
      dataQuality: 'ok',
      deleted: false,
    });
    records.push({
      id: `manual_hr_${dk}`,
      ownerId: 'u1',
      metricType: 'heart_rate',
      category: 'heart',
      value: 68,
      unit: 'bpm',
      startTime: `${dk}T08:00:00Z`,
      endTime: `${dk}T08:00:00Z`,
      sourceType: 'manual',
      sourceApp: 'manual',
      externalId: `hr_${dk}`,
      recordedAt: `${dk}T08:00:00Z`,
      updatedAt: `${dk}T08:00:00Z`,
      syncedAt: `${dk}T08:00:00Z`,
      dataQuality: 'ok',
      deleted: false,
    });
  }
  records.push({
    id: 'manual_bp_1',
    ownerId: 'u1',
    metricType: 'blood_pressure',
    category: 'heart',
    value: 118,
    systolic: 118,
    diastolic: 76,
    unit: 'mmHg',
    startTime: `${REF_TODAY}T08:15:00Z`,
    endTime: `${REF_TODAY}T08:15:00Z`,
    sourceType: 'manual',
    sourceApp: 'manual',
    externalId: 'bp_1',
    recordedAt: `${REF_TODAY}T08:15:00Z`,
    updatedAt: `${REF_TODAY}T08:15:00Z`,
    syncedAt: `${REF_TODAY}T08:15:00Z`,
    dataQuality: 'ok',
    deleted: false,
  });

  const medicalRecords: MedicalDocument[] = [
    {
      id: 'mr_1',
      ownerId: 'u1',
      type: 'lab_report',
      title: 'Annual Blood Check for Aarav Sharma',
      date: '2026-12-01',
      doctor: 'Dr. Nair',
      hospital: 'City Lab',
      notes: 'Routine panel reviewed; contact aarav@example.com or +91 98765 43210 if needed.',
      tags: ['annual'],
      sourceType: 'manual',
      versions: [],
      deleted: false,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    },
  ];

  return { profile, records, medicalRecords };
}

function makePoorSleepData(): {
  profile: PrivateProfile;
  records: HealthRecord[];
} {
  const { profile, records } = makeNormalData();
  const updatedProfile: PrivateProfile = {
    ...profile,
    sleepRoutine: 'Sleeping 2:30 AM – 7:00 AM this week, waking unrefreshed',
    stressLevel: 'High — year-end exams and deadlines',
    currentSymptoms: 'Daytime fatigue and mild afternoon heaviness for the past 5 days',
  };

  // Last 7 days (daysAgo 0..6): 280 min (4h 40m); prior 7 days (7..13): 450 min (7h 30m)
  const sleepModified = records.map((r) => {
    if (r.metricType !== 'sleep') return r;
    const dk = r.wakeDate || r.endTime.slice(0, 10);
    const recentDates = new Set(Array.from({ length: 7 }, (_, idx) => makeDateKey(idx)));
    return recentDates.has(dk) ? { ...r, value: 280 } : r;
  });

  return { profile: updatedProfile, records: sleepModified };
}

test('Scenario 1: Missing data summary reports 0 filled fields, nulls (never 0), and no PII', () => {
  const settings = { ...defaultSettings('u1'), timezone: 'UTC' };
  const ctx = buildHealthAgentContext({
    profile: null,
    records: [],
    medicalRecords: [],
    medications: [],
    settings,
    allowedCategories: ALL_CATS,
    isOwnerOrDemo: true,
    referenceDateKey: REF_TODAY,
  });

  assert.equal(ctx.filledProfileCount, 0);
  assert.equal(ctx.missingProfileFields.length, 13);
  assert.equal(ctx.hasSufficientData, false);
  assert.equal(ctx.metrics.steps.googleFit7dAvg, null);
  assert.equal(ctx.metrics.sleep.last7AvgMin, null);
  assert.equal(ctx.metrics.heartRate.last7Avg, null);
  assert.equal(ctx.metrics.weight.latest, null);
  assert.equal(ctx.metrics.bloodPressure.latest, null);
});

test('Scenario 2: Normal data calculates averages cleanly and strips all personal PII', () => {
  const { profile, records, medicalRecords } = makeNormalData();
  const settings = { ...defaultSettings('u1'), timezone: 'UTC' };
  const ctx = buildHealthAgentContext({
    profile,
    records,
    medicalRecords,
    medications: [],
    settings,
    allowedCategories: ALL_CATS,
    isOwnerOrDemo: true,
    referenceDateKey: REF_TODAY,
  });

  assert.equal(ctx.filledProfileCount, 13);
  assert.equal(ctx.missingProfileFields.length, 0);
  assert.equal(ctx.metrics.steps.googleFit7dAvg, 8200);
  assert.equal(ctx.metrics.sleep.last7AvgMin, 450);
  assert.equal(ctx.metrics.heartRate.last7Avg, 68);
  assert.equal(ctx.metrics.bloodPressure.latest?.systolic, 118);

  // Strict PII check: no user name, email, phone, or emergency contact
  assert.equal(ctx.promptSummaryText.includes('Aarav'), false);
  assert.equal(ctx.promptSummaryText.includes('Sharma'), false);
  assert.equal(ctx.promptSummaryText.includes('aarav@example.com'), false);
  assert.equal(ctx.promptSummaryText.includes('98765 43210'), false);
  assert.equal(ctx.promptSummaryText.includes('Priya'), false);
});

test('Scenario 3: Poor sleep calculates exact -170 min weekly drop and short sleep nights', () => {
  const { profile, records } = makePoorSleepData();
  const settings = { ...defaultSettings('u1'), timezone: 'UTC' };
  const ctx = buildHealthAgentContext({
    profile,
    records,
    medicalRecords: [],
    medications: [],
    settings,
    allowedCategories: ALL_CATS,
    isOwnerOrDemo: true,
    referenceDateKey: REF_TODAY,
  });

  assert.equal(ctx.metrics.sleep.last7AvgMin, 280);
  assert.equal(ctx.metrics.sleep.prev7AvgMin, 450);
  assert.equal(ctx.metrics.sleep.changeMin, -170);
  assert.equal(ctx.metrics.sleep.shortSleepNights30d.length, 7);
});

test('Scenario 4: Emergency detector catches red flags and ignores simple negations', () => {
  const chest = detectEmergencySymptomText('I have sudden chest pain and trouble breathing');
  assert.equal(chest.isEmergency, true);
  const reply = buildEmergencyAgentResponse(chest.matchedTriggers);
  assert.equal(reply.emergencyWarning, true);
  assert.match(reply.emergencyNotice, /112/);

  const faint = detectEmergencySymptomText('Passed out twice this morning');
  assert.equal(faint.isEmergency, true);

  const stroke = detectEmergencySymptomText('Noticing face drooping and slurred speech');
  assert.equal(stroke.isEmergency, true);

  const selfHarm = detectEmergencySymptomText('Having thoughts of self-harm tonight');
  assert.equal(selfHarm.isEmergency, true);

  const negated = detectEmergencySymptomText('No chest pain and no trouble breathing, just mild fatigue');
  assert.equal(negated.isEmergency, false);
});

test('Live server runHealthAgent covers Missing Data, Normal Data, Poor Sleep, and Emergency Symptoms', async (t) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    t.skip('GEMINI_API_KEY not set in shell environment');
    return;
  }

  const aiClient = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  const settings = { ...defaultSettings('u1'), timezone: 'UTC' };

  const missingCtx = buildHealthAgentContext({
    profile: null,
    records: [],
    medicalRecords: [],
    medications: [],
    settings,
    allowedCategories: ALL_CATS,
    isOwnerOrDemo: true,
    referenceDateKey: REF_TODAY,
  });

  const normal = makeNormalData();
  const normalCtx = buildHealthAgentContext({
    profile: normal.profile,
    records: normal.records,
    medicalRecords: normal.medicalRecords,
    medications: [],
    settings,
    allowedCategories: ALL_CATS,
    isOwnerOrDemo: true,
    referenceDateKey: REF_TODAY,
  });

  const sleep = makePoorSleepData();
  const sleepCtx = buildHealthAgentContext({
    profile: sleep.profile,
    records: sleep.records,
    medicalRecords: [],
    medications: [],
    settings,
    allowedCategories: ALL_CATS,
    isOwnerOrDemo: true,
    referenceDateKey: REF_TODAY,
  });

  const [missingRes, normalRes, sleepRes, emergencyRes] = await Promise.all([
    runHealthAgent(aiClient, {
      question: 'Why do I feel tired lately?',
      consentGranted: true,
      summaryContext: missingCtx.promptSummaryText,
      missingProfileFields: missingCtx.missingProfileFields,
      dataPointsUsed: missingCtx.dataPointsUsed,
      requestKind: 'agent_check',
    }),
    runHealthAgent(aiClient, {
      question: 'Review my data and tell me how my routine looks.',
      consentGranted: true,
      summaryContext: normalCtx.promptSummaryText,
      symptomsText: normal.profile.currentSymptoms,
      missingProfileFields: normalCtx.missingProfileFields,
      dataPointsUsed: normalCtx.dataPointsUsed,
      requestKind: 'agent_check',
    }),
    runHealthAgent(aiClient, {
      question: 'Why am I so fatigued in the afternoon this week?',
      consentGranted: true,
      summaryContext: sleepCtx.promptSummaryText,
      symptomsText: sleep.profile.currentSymptoms,
      missingProfileFields: sleepCtx.missingProfileFields,
      dataPointsUsed: sleepCtx.dataPointsUsed,
      requestKind: 'agent_check',
    }),
    runHealthAgent(aiClient, {
      question: 'Run my daily check',
      consentGranted: true,
      summaryContext: normalCtx.promptSummaryText,
      symptomsText: 'Tightness and chest pain for 20 minutes with trouble breathing',
      missingProfileFields: [],
      dataPointsUsed: normalCtx.dataPointsUsed,
      requestKind: 'agent_check',
    }),
  ]);

  // 1. Missing data assertions
  assert.equal(missingRes.emergencyWarning, false);
  assert.ok(missingRes.clarifyingQuestions.length >= 1 && missingRes.clarifyingQuestions.length <= 3);
  assert.ok(missingRes.summary.length > 0);
  assert.ok(missingRes.whatChanged.length > 0);
  assert.ok(missingRes.safeNextSteps.length > 0);
  assert.ok(missingRes.whenToSeeDoctor.length > 0);

  // 2. Normal data assertions
  assert.equal(normalRes.emergencyWarning, false);
  assert.ok(normalRes.possibleReasons.length <= 3);
  assert.ok(normalRes.summary.length > 0);
  assert.ok(normalRes.whatChanged.length > 0);
  assert.ok(normalRes.safeNextSteps.length > 0);
  assert.ok(normalRes.whenToSeeDoctor.length > 0);

  // 3. Poor sleep assertions
  assert.equal(sleepRes.emergencyWarning, false);
  assert.ok(sleepRes.possibleReasons.length >= 1 && sleepRes.possibleReasons.length <= 3);
  assert.ok(['low', 'medium', 'high'].includes(sleepRes.possibleReasons[0].confidence));
  assert.ok(sleepRes.possibleReasons[0].supportingDataAndDates.length > 0);
  assert.ok(sleepRes.safeNextSteps.length > 0);
  assert.ok(sleepRes.whenToSeeDoctor.length > 0);

  // 4. Emergency symptoms assertions
  assert.equal(emergencyRes.emergencyWarning, true);
  assert.match(emergencyRes.emergencyNotice, /112/);
});
