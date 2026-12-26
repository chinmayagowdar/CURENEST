import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Edit3,
  HeartPulse,
  HelpCircle,
  Send,
  ShieldCheck,
  Sparkles,
  Stethoscope,
} from 'lucide-react';
import {
  ActiveMemberContext,
  HealthRecord,
  MedicalDocument,
  Medication,
  MemberSettings,
  PrivateProfile,
} from '../types/health';
import { buildHealthAgentContext } from '../lib/agentSummary';
import {
  computeAge,
  formatSleepDuration,
  getTodayKey,
  kgToLbs,
  lbsToKg,
} from '../lib/units';
import { getIdTokenOrNull } from '../services/firebase';

const DAILY_LIMIT = 15;

interface PossibleReason {
  reason: string;
  supportingDataAndDates: string;
  confidence: 'low' | 'medium' | 'high';
}

interface HealthAgentReply {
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

interface AssistantPageProps {
  member: ActiveMemberContext;
  profile: PrivateProfile | null;
  records: HealthRecord[];
  medicalRecords: MedicalDocument[];
  medications: Medication[];
  settings: MemberSettings;
  demoMode: boolean;
  loading: boolean;
  onSaveProfile: (
    data: Omit<PrivateProfile, 'ownerId' | 'updatedAt'>,
    previousWeightKg?: number
  ) => Promise<void>;
  onSetConsent: (granted: boolean) => Promise<void>;
  onIncrementUsage: () => Promise<void>;
}

export const AssistantPage: React.FC<AssistantPageProps> = ({
  member,
  profile,
  records,
  medicalRecords,
  medications,
  settings,
  demoMode,
  loading,
  onSaveProfile,
  onSetConsent,
  onIncrementUsage,
}) => {
  const canEditProfile = member.isSelf || member.isDemo;
  const unitSystem = settings.unitSystem;
  const consentGranted = Boolean(settings.consents?.aiAssistant?.granted);
  const today = getTodayKey(settings.timezone);
  const usedToday = settings.aiUsageDate === today ? settings.aiUsageCount || 0 : 0;

  // Profile form state (all 13 requested items)
  const [ageYears, setAgeYears] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [weightInput, setWeightInput] = useState('');
  const [sleepRoutine, setSleepRoutine] = useState('');
  const [activityRoutine, setActivityRoutine] = useState('');
  const [mealsRoutine, setMealsRoutine] = useState('');
  const [waterIntake, setWaterIntake] = useState('');
  const [stressLevel, setStressLevel] = useState('');
  const [workStudyRoutine, setWorkStudyRoutine] = useState('');
  const [conditions, setConditions] = useState('');
  const [currentMedicines, setCurrentMedicines] = useState('');
  const [allergies, setAllergies] = useState('');
  const [currentSymptoms, setCurrentSymptoms] = useState('');

  const [profileOpen, setProfileOpen] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSavedMsg, setProfileSavedMsg] = useState<string | null>(null);

  // Agent query state
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [reply, setReply] = useState<HealthAgentReply | null>(null);

  useEffect(() => {
    const derivedAge = profile?.ageYears ?? computeAge(profile?.dob);
    setAgeYears(derivedAge !== null ? String(derivedAge) : '');
    setHeightCm(profile?.heightCm ? String(profile.heightCm) : '');
    setWeightInput(
      profile?.weightKg
        ? unitSystem === 'imperial'
          ? String(kgToLbs(profile.weightKg))
          : String(profile.weightKg)
        : ''
    );
    setSleepRoutine(profile?.sleepRoutine || '');
    setActivityRoutine(profile?.activityRoutine || '');
    setMealsRoutine(profile?.mealsRoutine || '');
    setWaterIntake(profile?.waterIntake || '');
    setStressLevel(profile?.stressLevel || '');
    setWorkStudyRoutine(profile?.workStudyRoutine || '');
    setConditions(profile?.conditions || '');
    setCurrentMedicines(profile?.currentMedicines || '');
    setAllergies(profile?.allergies || '');
    setCurrentSymptoms(profile?.currentSymptoms || '');
  }, [profile, unitSystem]);

  // Code-calculated summary (NO name, email, or phone sent to server)
  const agentContext = useMemo(
    () =>
      buildHealthAgentContext({
        profile: canEditProfile ? profile : null,
        records,
        medicalRecords,
        medications: canEditProfile ? medications : [],
        settings,
        allowedCategories: member.allowedCategories,
        isOwnerOrDemo: canEditProfile,
        referenceDateKey: today,
      }),
    [canEditProfile, profile, records, medicalRecords, medications, settings, member.allowedCategories, today]
  );

  // Keep profile card expanded until core lifestyle profile has been started, then allow easy toggle
  useEffect(() => {
    if (!canEditProfile) {
      setProfileOpen(false);
    } else if (agentContext.filledProfileCount >= 10) {
      setProfileOpen(false);
    } else {
      setProfileOpen(true);
    }
  }, [canEditProfile, member.uid]); // only auto-adjust on member switch

  const handleSaveAgentProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError(null);
    setProfileSavedMsg(null);

    const parsedAge = ageYears.trim() ? Number(ageYears) : undefined;
    if (parsedAge !== undefined && (!Number.isFinite(parsedAge) || parsedAge < 18 || parsedAge > 120)) {
      setProfileError('Age must be between 18 and 120 years.');
      return;
    }

    const parsedHeight = heightCm.trim() ? Number(heightCm) : undefined;
    if (parsedHeight !== undefined && (!Number.isFinite(parsedHeight) || parsedHeight < 50 || parsedHeight > 280)) {
      setProfileError('Height must be between 50 and 280 cm.');
      return;
    }

    const parsedWeightKg = weightInput.trim()
      ? unitSystem === 'imperial'
        ? lbsToKg(Number(weightInput))
        : Number(weightInput)
      : undefined;
    if (parsedWeightKg !== undefined && (!Number.isFinite(parsedWeightKg) || parsedWeightKg < 20 || parsedWeightKg > 350)) {
      setProfileError('Weight must be between 20 and 350 kg.');
      return;
    }

    const fallbackName =
      profile?.name ||
      member.name
        .replace(' (Me)', '')
        .replace(' (Demo)', '')
        .trim() ||
      'Member';

    setSavingProfile(true);
    try {
      await onSaveProfile(
        {
          name: fallbackName.slice(0, 120),
          dob: profile?.dob,
          ageYears: parsedAge !== undefined ? Math.round(parsedAge) : undefined,
          gender: profile?.gender,
          heightCm: parsedHeight,
          weightKg: parsedWeightKg,
          bloodGroup: profile?.bloodGroup,
          allergies: allergies.trim().slice(0, 1000) || undefined,
          conditions: conditions.trim().slice(0, 1000) || undefined,
          surgeries: profile?.surgeries,
          familyHistory: profile?.familyHistory,
          currentMedicines: currentMedicines.trim().slice(0, 1000) || undefined,
          sleepRoutine: sleepRoutine.trim().slice(0, 400) || undefined,
          activityRoutine: activityRoutine.trim().slice(0, 400) || undefined,
          mealsRoutine: mealsRoutine.trim().slice(0, 400) || undefined,
          waterIntake: waterIntake.trim().slice(0, 200) || undefined,
          stressLevel: stressLevel.trim().slice(0, 200) || undefined,
          workStudyRoutine: workStudyRoutine.trim().slice(0, 400) || undefined,
          currentSymptoms: currentSymptoms.trim().slice(0, 1000) || undefined,
          emergencyContactName: profile?.emergencyContactName,
          emergencyContactPhone: profile?.emergencyContactPhone,
          emergencyContactRelation: profile?.emergencyContactRelation,
        },
        profile?.weightKg
      );
      setProfileSavedMsg('Health profile saved. You can edit it anytime.');
      setProfileOpen(false);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Unable to save health profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const runAgent = async (
    q: string,
    requestKind: 'agent_check' | 'question' | 'weekly_summary'
  ) => {
    setAgentError(null);
    setReply(null);

    if (!consentGranted) {
      setAgentError('Turn on AI Health Agent consent first before sending data.');
      return;
    }
    if (usedToday >= DAILY_LIMIT) {
      setAgentError(`Daily request limit reached (${DAILY_LIMIT}/${DAILY_LIMIT}). Try again tomorrow.`);
      return;
    }

    setAsking(true);
    try {
      const token = await getIdTokenOrNull();
      const resp = await fetch('/api/ai/agent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          question: q,
          consentGranted: true,
          demoMode,
          summaryContext: agentContext.promptSummaryText,
          symptomsText: canEditProfile ? (profile?.currentSymptoms || currentSymptoms || '') : '',
          missingProfileFields: agentContext.missingProfileFields,
          dataPointsUsed: agentContext.dataPointsUsed,
          requestKind,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as Partial<HealthAgentReply> & { error?: string };
      if (!resp.ok) throw new Error(data.error || `AI Health Agent request failed (HTTP ${resp.status}).`);
      setReply(data as HealthAgentReply);
      await onIncrementUsage();
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : 'Unable to reach AI Health Agent.');
    } finally {
      setAsking(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4 max-w-4xl">
        <div className="h-44 rounded-2xl bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 animate-pulse" />
        <div className="h-56 rounded-2xl bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 animate-pulse" />
      </div>
    );
  }

  const confidenceBadgeClass = (c: PossibleReason['confidence']) => {
    if (c === 'high') {
      return 'border-teal-300 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-200';
    }
    if (c === 'medium') {
      return 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200';
    }
    return 'border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300';
  };

  return (
    <div className="space-y-6 max-w-4xl">
      {/* 1. Health Profile (First Ask & Editable Anytime) */}
      {canEditProfile ? (
        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">1. Your health profile</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Tell the AI Health Agent your baseline habits and symptoms. Saved privately to your health profile ({agentContext.filledProfileCount}/13 filled).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setProfileOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>{profileOpen ? 'Hide form' : 'Edit health profile'}</span>
              {profileOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>

          {!profileOpen && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs pt-1">
              <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 p-3">
                <div className="text-slate-500">Age / Body</div>
                <div className="mt-1 font-medium text-slate-800 dark:text-slate-200">
                  {ageYears ? `${ageYears} yrs` : 'No data'} · {heightCm ? `${heightCm} cm` : 'No data'} ·{' '}
                  {weightInput ? `${weightInput} ${unitSystem === 'imperial' ? 'lb' : 'kg'}` : 'No data'}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 p-3">
                <div className="text-slate-500">Sleep & Activity</div>
                <div className="mt-1 font-medium text-slate-800 dark:text-slate-200 truncate">
                  {sleepRoutine || 'Sleep: No data'}
                </div>
                <div className="text-slate-500 truncate">{activityRoutine || 'Activity: No data'}</div>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 p-3">
                <div className="text-slate-500">Meals, Water, Stress</div>
                <div className="mt-1 font-medium text-slate-800 dark:text-slate-200 truncate">
                  {stressLevel ? `Stress: ${stressLevel}` : 'Stress: No data'}
                </div>
                <div className="text-slate-500 truncate">{waterIntake || 'Water: No data'}</div>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 p-3">
                <div className="text-slate-500">Current symptoms</div>
                <div className="mt-1 font-medium text-slate-800 dark:text-slate-200 truncate">
                  {currentSymptoms || 'None entered'}
                </div>
              </div>
            </div>
          )}

          {profileOpen && (
            <form onSubmit={handleSaveAgentProfile} className="space-y-4 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1">Age (years)</label>
                  <input
                    type="number"
                    min={18}
                    max={120}
                    value={ageYears}
                    onChange={(e) => setAgeYears(e.target.value)}
                    placeholder="e.g. 34"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Height (cm)</label>
                  <input
                    type="number"
                    step="0.5"
                    min={50}
                    max={280}
                    value={heightCm}
                    onChange={(e) => setHeightCm(e.target.value)}
                    placeholder="e.g. 170"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    Weight ({unitSystem === 'imperial' ? 'lb' : 'kg'})
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min={20}
                    max={400}
                    value={weightInput}
                    onChange={(e) => setWeightInput(e.target.value)}
                    placeholder={unitSystem === 'imperial' ? 'e.g. 155' : 'e.g. 70'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1">Sleep routine</label>
                  <input
                    type="text"
                    maxLength={400}
                    value={sleepRoutine}
                    onChange={(e) => setSleepRoutine(e.target.value)}
                    placeholder="e.g. Sleep 11:30 PM – 6:30 AM (~7h), wake tired"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Activity routine</label>
                  <input
                    type="text"
                    maxLength={400}
                    value={activityRoutine}
                    onChange={(e) => setActivityRoutine(e.target.value)}
                    placeholder="e.g. 30 min walk 4 days/week, mostly sitting"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Meals & eating pattern</label>
                  <input
                    type="text"
                    maxLength={400}
                    value={mealsRoutine}
                    onChange={(e) => setMealsRoutine(e.target.value)}
                    placeholder="e.g. 3 meals/day, light breakfast, late dinner 9:30 PM"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Water intake</label>
                  <input
                    type="text"
                    maxLength={200}
                    value={waterIntake}
                    onChange={(e) => setWaterIntake(e.target.value)}
                    placeholder="e.g. ~2 liters / 8 glasses per day"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Stress level</label>
                  <input
                    type="text"
                    maxLength={200}
                    value={stressLevel}
                    onChange={(e) => setStressLevel(e.target.value)}
                    placeholder="e.g. Moderate — tight deadlines this week"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Work / study routine</label>
                  <input
                    type="text"
                    maxLength={400}
                    value={workStudyRoutine}
                    onChange={(e) => setWorkStudyRoutine(e.target.value)}
                    placeholder="e.g. 9 AM – 6:30 PM desk screen work"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1">Known conditions</label>
                  <textarea
                    rows={2}
                    maxLength={1000}
                    value={conditions}
                    onChange={(e) => setConditions(e.target.value)}
                    placeholder="e.g. None, or doctor-diagnosed conditions"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Current medicines</label>
                  <textarea
                    rows={2}
                    maxLength={1000}
                    value={currentMedicines}
                    onChange={(e) => setCurrentMedicines(e.target.value)}
                    placeholder="e.g. Vitamin D3, or None"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Allergies</label>
                  <textarea
                    rows={2}
                    maxLength={1000}
                    value={allergies}
                    onChange={(e) => setAllergies(e.target.value)}
                    placeholder="e.g. Penicillin, dust, or None"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium mb-1">Current symptoms (if any)</label>
                <textarea
                  rows={2}
                  maxLength={1000}
                  value={currentSymptoms}
                  onChange={(e) => setCurrentSymptoms(e.target.value)}
                  placeholder="Describe what you feel, when it started, or write None"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              </div>

              {profileError && (
                <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300">
                  {profileError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-500">
                  Saved to your owner-only health profile. Weight changes also log a body record.
                </span>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-xs font-medium transition-colors"
                >
                  {savingProfile ? 'Saving...' : 'Save health profile'}
                </button>
              </div>
            </form>
          )}

          {profileSavedMsg && (
            <div className="rounded-lg border border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 p-2.5 text-xs text-teal-800 dark:text-teal-200">
              {profileSavedMsg}
            </div>
          )}
        </section>
      ) : (
        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 text-xs text-slate-600 dark:text-slate-400">
          Viewing shared family member data. Their private health profile and personal identifiers remain hidden; only permitted metric categories are included.
        </section>
      )}

      {/* 2. Consent & Calculated Data Summary */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-teal-600" />
              <span>2. Data & consent</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Averages and changes are calculated locally in code. Your name, email, phone, and emergency contact are never sent to AI.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onSetConsent(!consentGranted)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
              consentGranted
                ? 'border-teal-300 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-200 hover:bg-teal-100 dark:hover:bg-teal-950/70'
                : 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-950/70'
            }`}
          >
            {consentGranted ? 'Consent granted · Withdraw' : 'Grant AI Health Agent consent'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1">
            <div className="text-slate-500">Google Fit (30d)</div>
            <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {agentContext.dataSources.googleFitCount > 0
                ? `${agentContext.dataSources.googleFitCount} readings`
                : 'No data'}
            </div>
            <div className="text-slate-500 truncate">
              {agentContext.metrics.steps.googleFit7dAvg !== null
                ? `7d avg: ${agentContext.metrics.steps.googleFit7dAvg.toLocaleString()} steps`
                : agentContext.dataSources.googleFitDateRange || 'Not synced'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1">
            <div className="text-slate-500">Sleep (last 7 nights)</div>
            <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {agentContext.metrics.sleep.last7AvgMin !== null
                ? formatSleepDuration(agentContext.metrics.sleep.last7AvgMin)
                : 'No data'}
            </div>
            <div className="text-slate-500 truncate">
              {agentContext.metrics.sleep.last7Nights > 0
                ? `${agentContext.metrics.sleep.last7Nights} nights${
                    agentContext.metrics.sleep.changeMin !== null
                      ? ` (${agentContext.metrics.sleep.changeMin >= 0 ? '+' : ''}${agentContext.metrics.sleep.changeMin}m vs prev 7d)`
                      : ''
                  }`
                : 'No sleep sessions'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1">
            <div className="text-slate-500">Manual & device readings</div>
            <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {agentContext.dataSources.manualAndDeviceCount > 0
                ? `${agentContext.dataSources.manualAndDeviceCount} readings`
                : 'No data'}
            </div>
            <div className="text-slate-500 truncate">
              {agentContext.metrics.heartRate.latest
                ? `Latest HR: ${agentContext.metrics.heartRate.latest.value} bpm`
                : agentContext.metrics.bloodPressure.latest
                ? `BP: ${agentContext.metrics.bloodPressure.latest.systolic}/${agentContext.metrics.bloodPressure.latest.diastolic} mmHg`
                : 'Add readings on Vitals or Overview'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1">
            <div className="text-slate-500">Medical records</div>
            <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {agentContext.dataSources.medicalRecordsCount > 0
                ? `${agentContext.dataSources.medicalRecordsCount} records`
                : 'No data'}
            </div>
            <div className="text-slate-500 truncate">
              {canEditProfile
                ? `${agentContext.dataSources.medicationsCount} active medications`
                : 'Names & attachments excluded'}
            </div>
          </div>
        </div>
      </section>

      {/* 3. Ask AI Health Agent */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">3. Ask AI Health Agent</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Careful health information assistant — never diagnoses or prescribes medicine or dose changes. Uses GEMINI_API_KEY on the server only.
            </p>
          </div>
          <span className="text-xs text-slate-500 tabular-nums whitespace-nowrap">
            {usedToday}/{DAILY_LIMIT} today
          </span>
        </div>

        {!consentGranted ? (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-3 text-sm">
            <p className="text-amber-900 dark:text-amber-200">
              AI Health Agent requests are blocked until you grant consent above. Only code-calculated summaries and scrubbed profile details (without name or email) are sent.
            </p>
            <button
              type="button"
              onClick={() => onSetConsent(true)}
              className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium"
            >
              Grant consent and continue
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  runAgent(
                    'Review my health profile, Google Fit data, manual readings, and saved medical records. Summarize what changed, possible reasons, safe next steps, and when to see a doctor.',
                    'agent_check'
                  )
                }
                disabled={asking || usedToday >= DAILY_LIMIT}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-medium"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Run health check
              </button>
              <button
                type="button"
                onClick={() =>
                  runAgent(
                    'Give me a simple weekly summary of my saved activity, sleep, heart rate, weight, and blood pressure data.',
                    'weekly_summary'
                  )
                }
                disabled={asking || usedToday >= DAILY_LIMIT}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-teal-300 dark:border-teal-800 text-teal-800 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 text-xs font-medium"
              >
                <Activity className="w-3.5 h-3.5" />
                Weekly summary
              </button>
              <button
                type="button"
                onClick={() =>
                  runAgent(
                    'Look closely at my sleep duration, bedtime routine, stress, and energy or symptoms across my recent dates.',
                    'question'
                  )
                }
                disabled={asking || usedToday >= DAILY_LIMIT}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium"
              >
                <HeartPulse className="w-3.5 h-3.5" />
                Check sleep & fatigue
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!question.trim()) return;
                runAgent(question.trim(), 'question');
              }}
              className="flex flex-col sm:flex-row gap-2"
            >
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={1500}
                placeholder="Describe how you feel or ask a question about your saved trends..."
                className="flex-1 px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <button
                type="submit"
                disabled={asking || !question.trim() || usedToday >= DAILY_LIMIT}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-sm font-medium shrink-0"
              >
                <Send className="w-4 h-4" />
                <span>Ask Agent</span>
              </button>
            </form>
          </div>
        )}

        {agentError && (
          <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
            {agentError}
          </div>
        )}

        {asking && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40 p-4 text-sm text-slate-600 dark:text-slate-300 animate-pulse">
            Reviewing your calculated summaries and saved profile securely on the server...
          </div>
        )}

        {!asking && !reply && !agentError && consentGranted && (
          <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-4 text-xs text-slate-500 dark:text-slate-400">
            Click <strong>Run health check</strong> or ask a question above. Responses always show Summary, What changed, Possible reasons, Safe next steps, and When to see a doctor.
          </div>
        )}

        {reply && (
          <div className="space-y-4 pt-2">
            {/* Emergency Callout FIRST — before anything else */}
            {reply.emergencyWarning && (
              <div
                role="alert"
                className="rounded-xl border-2 border-red-500 dark:border-red-600 bg-red-50 dark:bg-red-950/60 p-4 space-y-2 text-sm text-red-900 dark:text-red-100"
              >
                <div className="flex items-start gap-2.5 font-bold text-base text-red-800 dark:text-red-200">
                  <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                  <span>Call 112 or get emergency help immediately</span>
                </div>
                <p className="leading-relaxed font-medium">{reply.emergencyNotice}</p>
              </div>
            )}

            {/* Up to 3 short clarifying questions FIRST when data is missing */}
            {reply.clarifyingQuestions.length > 0 && (
              <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-4 space-y-2 text-sm">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                  <HelpCircle className="w-3.5 h-3.5" />
                  <span>Quick questions to fill missing information</span>
                </h3>
                <ol className="list-decimal list-inside space-y-1 text-slate-800 dark:text-slate-200">
                  {reply.clarifyingQuestions.slice(0, 3).map((q, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {q}
                    </li>
                  ))}
                </ol>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/40 p-4 sm:p-5 space-y-4 text-sm">
              {/* Summary */}
              <div>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Summary</h3>
                <p className="mt-1 text-slate-900 dark:text-slate-100 leading-relaxed">{reply.summary}</p>
              </div>

              {/* What changed */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide">What changed</h3>
                <p className="mt-1 text-slate-800 dark:text-slate-200 leading-relaxed">{reply.whatChanged}</p>
              </div>

              {/* Possible reasons */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Possible reasons</h3>
                {reply.possibleReasons.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Not enough non-urgent trend data to list possible reasons yet.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {reply.possibleReasons.slice(0, 3).map((item, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C21] p-3 space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-slate-900 dark:text-slate-100">
                            {idx + 1}. {item.reason}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md border text-[11px] font-medium capitalize ${confidenceBadgeClass(
                              item.confidence
                            )}`}
                          >
                            {item.confidence} confidence
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                          Supporting data &amp; dates: {item.supportingDataAndDates}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Safe next steps */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Safe next steps</h3>
                <ul className="mt-1.5 list-disc list-inside space-y-1 text-slate-800 dark:text-slate-200">
                  {reply.safeNextSteps.map((step, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {step}
                    </li>
                  ))}
                </ul>
              </div>

              {/* When to see a doctor */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide flex items-center gap-1.5">
                  <Stethoscope className="w-3.5 h-3.5 text-teal-600" />
                  <span>When to see a doctor</span>
                </h3>
                <p className="mt-1 text-slate-800 dark:text-slate-200 leading-relaxed">{reply.whenToSeeDoctor}</p>
              </div>

              {/* Data used */}
              {reply.dataUsed.length > 0 && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  <span className="font-medium">Data &amp; dates referenced:</span> {reply.dataUsed.join(' · ')}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
