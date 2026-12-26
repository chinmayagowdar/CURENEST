import React, { useEffect, useState } from 'react';
import { ActiveMemberContext, PrivateProfile, UnitSystem } from '../types/health';
import { cmToFtIn, computeAge, computeBMI, kgToLbs, lbsToKg } from '../lib/units';

interface ProfilePageProps {
  member: ActiveMemberContext;
  profile: PrivateProfile | null;
  unitSystem: UnitSystem;
  loading: boolean;
  onSave: (
    data: Omit<PrivateProfile, 'ownerId' | 'updatedAt'>,
    previousWeightKg?: number
  ) => Promise<void>;
}

export const ProfilePage: React.FC<ProfilePageProps> = ({
  member,
  profile,
  unitSystem,
  loading,
  onSave,
}) => {
  const [name, setName] = useState('');
  const [dob, setDob] = useState('');
  const [gender, setGender] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [weightInput, setWeightInput] = useState('');
  const [bloodGroup, setBloodGroup] = useState('');
  const [allergies, setAllergies] = useState('');
  const [conditions, setConditions] = useState('');
  const [surgeries, setSurgeries] = useState('');
  const [familyHistory, setFamilyHistory] = useState('');
  const [currentMedicines, setCurrentMedicines] = useState('');
  const [emergencyContactName, setEmergencyContactName] = useState('');
  const [emergencyContactPhone, setEmergencyContactPhone] = useState('');
  const [emergencyContactRelation, setEmergencyContactRelation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(profile?.name || member.name.replace(' (Demo)', ''));
    setDob(profile?.dob || '');
    setGender(profile?.gender || '');
    setHeightCm(profile?.heightCm ? String(profile.heightCm) : '');
    setWeightInput(
      profile?.weightKg
        ? unitSystem === 'imperial'
          ? String(kgToLbs(profile.weightKg))
          : String(profile.weightKg)
        : ''
    );
    setBloodGroup(profile?.bloodGroup || '');
    setAllergies(profile?.allergies || '');
    setConditions(profile?.conditions || '');
    setSurgeries(profile?.surgeries || '');
    setFamilyHistory(profile?.familyHistory || '');
    setCurrentMedicines(profile?.currentMedicines || '');
    setEmergencyContactName(profile?.emergencyContactName || '');
    setEmergencyContactPhone(profile?.emergencyContactPhone || '');
    setEmergencyContactRelation(profile?.emergencyContactRelation || '');
  }, [profile, member.name, unitSystem]);

  if (!member.isSelf && !member.isDemo) {
    return (
      <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-sm text-slate-600 dark:text-slate-400">
        Health profile fields are strictly owner-only and cannot be viewed by family members.
      </div>
    );
  }

  if (loading) {
    return <div className="h-96 rounded-2xl bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 animate-pulse" />;
  }

  const parsedHeight = heightCm.trim() ? Number(heightCm) : undefined;
  const parsedWeightKg = weightInput.trim()
    ? unitSystem === 'imperial'
      ? lbsToKg(Number(weightInput))
      : Number(weightInput)
    : undefined;

  const age = computeAge(dob || undefined);
  const bmi = computeBMI(parsedHeight, parsedWeightKg);
  const ftIn = parsedHeight ? cmToFtIn(parsedHeight) : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedMsg(null);

    if (!name.trim()) {
      setError('Name is required.');
      return;
    }
    if (dob) {
      const birthMs = new Date(`${dob}T00:00:00Z`).getTime();
      if (Number.isNaN(birthMs) || birthMs > Date.now()) {
        setError('Date of birth cannot be in the future.');
        return;
      }
      if (age !== null && (age < 18 || age > 120)) {
        setError('Version 1 is for adults aged 18–120.');
        return;
      }
    }
    if (parsedHeight !== undefined && (!Number.isFinite(parsedHeight) || parsedHeight < 50 || parsedHeight > 280)) {
      setError('Height must be between 50 and 280 cm.');
      return;
    }
    if (parsedWeightKg !== undefined && (!Number.isFinite(parsedWeightKg) || parsedWeightKg < 20 || parsedWeightKg > 350)) {
      setError('Weight must be between 20 and 350 kg.');
      return;
    }

    setSaving(true);
    try {
      await onSave(
        {
          name: name.trim(),
          dob: dob || undefined,
          ageYears: profile?.ageYears ?? (age !== null ? age : undefined),
          gender: gender.trim() || undefined,
          heightCm: parsedHeight,
          weightKg: parsedWeightKg,
          bloodGroup: bloodGroup || undefined,
          allergies: allergies.trim() || undefined,
          conditions: conditions.trim() || undefined,
          surgeries: surgeries.trim() || undefined,
          familyHistory: familyHistory.trim() || undefined,
          currentMedicines: currentMedicines.trim() || undefined,
          sleepRoutine: profile?.sleepRoutine,
          activityRoutine: profile?.activityRoutine,
          mealsRoutine: profile?.mealsRoutine,
          waterIntake: profile?.waterIntake,
          stressLevel: profile?.stressLevel,
          workStudyRoutine: profile?.workStudyRoutine,
          currentSymptoms: profile?.currentSymptoms,
          emergencyContactName: emergencyContactName.trim() || undefined,
          emergencyContactPhone: emergencyContactPhone.trim() || undefined,
          emergencyContactRelation: emergencyContactRelation.trim() || undefined,
        },
        profile?.weightKg
      );
      setSavedMsg(
        parsedWeightKg !== undefined && parsedWeightKg !== profile?.weightKg
          ? 'Profile saved and dated weight record added.'
          : 'Health profile saved.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save health profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6 max-w-3xl">
      <p className="text-sm text-slate-600 dark:text-slate-400">
        Stored in your owner-only private profile document. All fields except name are optional. Saving a new weight also adds a dated body record.
      </p>

      {/* Basics */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Basics</h2>
          <span className="text-xs text-slate-500 tabular-nums">
            {age !== null ? `Age: ${age} yrs` : 'Age: No data'}
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium mb-1">Full name *</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Date of birth</label>
            <input
              type="date"
              value={dob}
              onChange={(e) => setDob(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Gender (optional)</label>
            <input
              type="text"
              value={gender}
              onChange={(e) => setGender(e.target.value)}
              placeholder="e.g. Female, Male, Non-binary"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
        </div>
      </section>

      {/* Body */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Body measurements</h2>
          <span className="text-xs text-slate-500 tabular-nums">
            {bmi !== null ? `BMI: ${bmi}` : 'BMI: No data (requires height & weight)'}
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">Height (cm)</label>
            <input
              type="number"
              step="0.5"
              value={heightCm}
              onChange={(e) => setHeightCm(e.target.value)}
              placeholder="170"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
            />
            {ftIn && (
              <p className="text-xs text-slate-400 mt-1">
                {ftIn.feet}&prime; {ftIn.inches}&Prime;
              </p>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">
              Weight ({unitSystem === 'imperial' ? 'lb' : 'kg'})
            </label>
            <input
              type="number"
              step="0.1"
              value={weightInput}
              onChange={(e) => setWeightInput(e.target.value)}
              placeholder={unitSystem === 'imperial' ? '155' : '70'}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Blood group</label>
            <select
              value={bloodGroup}
              onChange={(e) => setBloodGroup(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="">Not specified</option>
              {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Clinical History */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-semibold">Health history</h2>
        {[
          ['Allergies', allergies, setAllergies, 'Medications, food, environmental'],
          ['Conditions', conditions, setConditions, 'Diagnosed conditions told by a doctor'],
          ['Surgeries', surgeries, setSurgeries, 'Past procedures and approximate years'],
          ['Family history', familyHistory, setFamilyHistory, 'Relevant family medical history'],
          ['Current medicines', currentMedicines, setCurrentMedicines, 'Name and strength as written'],
        ].map(([label, val, setter, ph]) => (
          <div key={label as string}>
            <label className="block text-sm font-medium mb-1">{label as string}</label>
            <textarea
              rows={2}
              value={val as string}
              onChange={(e) => (setter as (v: string) => void)(e.target.value)}
              placeholder={ph as string}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
        ))}
      </section>

      {/* Emergency Contact */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-semibold">Emergency contact</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">Contact name</label>
            <input
              type="text"
              value={emergencyContactName}
              onChange={(e) => setEmergencyContactName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Phone number</label>
            <input
              type="tel"
              value={emergencyContactPhone}
              onChange={(e) => setEmergencyContactPhone(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Relationship</label>
            <input
              type="text"
              value={emergencyContactRelation}
              onChange={(e) => setEmergencyContactRelation(e.target.value)}
              placeholder="Spouse, sibling, friend"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      {savedMsg && (
        <div className="rounded-lg border border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 p-3 text-sm text-teal-800 dark:text-teal-200">
          {savedMsg}
        </div>
      )}

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white font-medium text-sm transition-colors"
        >
          {saving ? 'Saving...' : 'Save health profile'}
        </button>
      </div>
    </form>
  );
};
