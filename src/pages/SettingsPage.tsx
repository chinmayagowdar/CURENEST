import React, { useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import {
  ConsentKey,
  HealthRecord,
  MedicalDocument,
  Medication,
  MemberSettings,
  PrivateProfile,
  ThemePreference,
  UnitSystem,
} from '../types/health';
import { formatLocalDateTime, listTimezones } from '../lib/units';
import { recordsToCsv, triggerFileDownload } from '../lib/analytics';

const CONSENT_ITEMS: Array<{ key: ConsentKey; title: string; desc: string }> = [
  {
    key: 'aiAssistant',
    title: 'AI Assistant summaries',
    desc: 'Allows sending anonymized calculated summaries (no name, email, or phone) to the CureNest server.',
  },
  {
    key: 'ocrExtraction',
    title: 'Medical record OCR extraction',
    desc: 'Allows scanning uploaded PDF, JPG, or PNG files on the server to pre-fill editable fields.',
  },
  {
    key: 'analytics',
    title: 'Personal trend comparisons',
    desc: 'Computes 7-day vs 30-day higher/lower comparisons locally in your account.',
  },
  {
    key: 'whatsappAlerts',
    title: 'WhatsApp alert notices',
    desc: 'Optional alert notices without health values when WhatsApp Business credentials are configured.',
  },
];

interface SettingsPageProps {
  demoMode: boolean;
  settings: MemberSettings;
  profile: PrivateProfile | null;
  records: HealthRecord[];
  medicalRecords: MedicalDocument[];
  medications: Medication[];
  onUpdateSettings: (next: MemberSettings) => Promise<void>;
  onDeleteAccount: (password?: string) => Promise<void>;
  usesPasswordAuth?: boolean;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  demoMode,
  settings,
  profile,
  records,
  medicalRecords,
  medications,
  onUpdateSettings,
  onDeleteAccount,
  usesPasswordAuth = false,
}) => {
  const [deleteText, setDeleteText] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timezones = listTimezones();

  const handleConsentToggle = async (key: ConsentKey, granted: boolean) => {
    const next: MemberSettings = {
      ...settings,
      consents: {
        ...settings.consents,
        [key]: { granted, updatedAt: new Date().toISOString() },
      },
    };
    await onUpdateSettings(next);
  };

  const handleExportJson = () => {
    const bundle = {
      exportedAt: new Date().toISOString(),
      profile,
      settings,
      records,
      medicalRecords,
      medications,
    };
    triggerFileDownload(
      `curenest-export-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(bundle, null, 2),
      'application/json'
    );
  };

  const handleExportCsv = () => {
    triggerFileDownload(
      `curenest-records-${new Date().toISOString().slice(0, 10)}.csv`,
      recordsToCsv(records),
      'text/csv;charset=utf-8'
    );
  };

  const handleDelete = async () => {
    setError(null);
    if (deleteText !== 'DELETE') {
      setError('Type DELETE in capital letters to confirm.');
      return;
    }
    if (usesPasswordAuth && !deletePassword) {
      setError('Enter your current password to confirm account deletion.');
      return;
    }
    setDeleting(true);
    try {
      await onDeleteAccount(usesPasswordAuth ? deletePassword : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete account.');
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Preferences */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-semibold">Appearance, units &amp; timezone</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">Theme</label>
            <select
              value={settings.theme}
              onChange={(e) => onUpdateSettings({ ...settings, theme: e.target.value as ThemePreference })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="system">System</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Units</label>
            <select
              value={settings.unitSystem}
              onChange={(e) => onUpdateSettings({ ...settings, unitSystem: e.target.value as UnitSystem })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            >
              <option value="metric">Metric (kg, cm)</option>
              <option value="imperial">Imperial (lb, ft/in)</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Timezone</label>
            <select
              value={settings.timezone}
              onChange={(e) => onUpdateSettings({ ...settings, timezone: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            >
              {timezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Consents */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold">Consent controls</h2>
          <p className="text-xs text-slate-500">Withdrawing consent is as easy as granting it. Every change stores a UTC timestamp.</p>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {CONSENT_ITEMS.map(({ key, title, desc }) => {
            const entry = settings.consents?.[key];
            const granted = Boolean(entry?.granted);
            return (
              <div key={key} className="py-3 flex items-start justify-between gap-4">
                <div className="text-sm">
                  <p className="font-medium">{title}</p>
                  <p className="text-xs text-slate-500 mt-0.5">{desc}</p>
                  {entry?.updatedAt && (
                    <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
                      {granted ? 'Granted' : 'Withdrawn'} · {formatLocalDateTime(entry.updatedAt, settings.timezone)}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={granted}
                  onClick={() => handleConsentToggle(key, !granted)}
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors ${
                    granted ? 'bg-teal-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white transition ${
                      granted ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Plain-language Privacy Notice */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Plain-language privacy notice</h2>
        <p><strong>What is collected:</strong> Your Google account name, email, optional health profile details, vitals/activity/sleep entries, medical records, medications, and consent timestamps.</p>
        <p><strong>Why:</strong> Strictly to display your personal trends, generate your own daily/weekly reports, and let you share chosen categories with adults you explicitly invite.</p>
        <p><strong>Who sees it:</strong> Only you by default. Your private profile, settings, medications, and logs are owner-only. Family viewers see only categories you turn on, enforced by Firestore security rules. Before opening CureNest to real external users in India, review compliance duties under India&apos;s DPDP Rules.</p>
      </section>

      {/* Export Data */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-3">
        <h2 className="text-base font-semibold">Export all my data</h2>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium"
          >
            <Download className="w-4 h-4" />
            Download JSON
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium"
          >
            <Download className="w-4 h-4" />
            Download CSV
          </button>
        </div>
      </section>

      {/* Delete Account */}
      {!demoMode && (
        <section className="bg-white dark:bg-[#111C21] border border-red-200 dark:border-red-900/60 rounded-2xl p-6 space-y-3">
          <h2 className="text-base font-semibold text-red-700 dark:text-red-400">Delete my account</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            This permanently deletes all your Firestore records, medical records, medications, invites, sharing links, and asks you to reauthenticate {usesPasswordAuth ? 'with your password' : 'with Google'} to delete your sign-in account.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={deleteText}
              onChange={(e) => setDeleteText(e.target.value)}
              placeholder="Type DELETE to confirm"
              className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
            {usesPasswordAuth && (
              <input
                type="password"
                autoComplete="current-password"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Current password"
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            )}
            <button
              type="button"
              disabled={deleting || deleteText !== 'DELETE' || (usesPasswordAuth && !deletePassword)}
              onClick={handleDelete}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-sm font-medium"
            >
              <Trash2 className="w-4 h-4" />
              {deleting ? 'Deleting...' : 'Delete permanently'}
            </button>
          </div>
          {error && <p className="text-xs text-red-600">{error}</p>}
        </section>
      )}
    </div>
  );
};
