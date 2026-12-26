import React, { useMemo, useState } from 'react';
import { Printer, RefreshCw } from 'lucide-react';
import {
  ActiveMemberContext,
  HealthFlag,
  HealthRecord,
  MedicalDocument,
  MemberSettings,
  ReportDoc,
} from '../types/health';
import { computeDailyReport, computeWeeklyReport } from '../lib/analytics';
import {
  formatLocalDateTime,
  formatLocalShortDate,
  formatSleepDuration,
  formatWeight,
  getTodayKey,
} from '../lib/units';

interface ReportsPageProps {
  member: ActiveMemberContext;
  records: HealthRecord[];
  flags: HealthFlag[];
  medicalRecords: MedicalDocument[];
  settings: MemberSettings;
  savedReports: ReportDoc[];
  onSaveReport: (kind: 'daily' | 'weekly', periodKey: string, sections: Record<string, unknown>) => Promise<void>;
}

export const ReportsPage: React.FC<ReportsPageProps> = ({
  member,
  records,
  flags,
  medicalRecords,
  settings,
  savedReports,
  onSaveReport,
}) => {
  const tz = settings.timezone;
  const [kind, setKind] = useState<'daily' | 'weekly'>('daily');
  const [dateKey, setDateKey] = useState(getTodayKey(tz));
  const [saving, setSaving] = useState(false);

  const followUpsDue = useMemo(() => {
    if (!member.allowedCategories.medical_records && !member.isSelf && !member.isDemo) return [];
    const today = getTodayKey(tz);
    return medicalRecords
      .filter((m) => !m.deleted && m.followUpDate && m.followUpDate >= today)
      .sort((a, b) => (a.followUpDate || '').localeCompare(b.followUpDate || ''))
      .slice(0, 5)
      .map((m) => ({ title: m.title, date: m.followUpDate || '' }));
  }, [medicalRecords, member, tz]);

  const daily = useMemo(
    () =>
      computeDailyReport(
        records,
        dateKey,
        tz,
        settings.preferredSource,
        flags.filter((f) => f.date === dateKey).length
      ),
    [records, dateKey, tz, settings.preferredSource, flags]
  );

  const weekly = useMemo(
    () =>
      computeWeeklyReport(
        records,
        dateKey,
        tz,
        settings.preferredSource,
        flags.length,
        followUpsDue
      ),
    [records, dateKey, tz, settings.preferredSource, flags.length, followUpsDue]
  );

  const existingSaved = savedReports.find((r) => r.kind === kind && r.periodKey === dateKey);

  const handleRegenerate = async () => {
    if (!member.isSelf && !member.isDemo) return;
    setSaving(true);
    try {
      await onSaveReport(kind, dateKey, (kind === 'daily' ? daily : weekly) as unknown as Record<string, unknown>);
    } finally {
      setSaving(false);
    }
  };

  const renderTrendText = (t: { diff: number; direction: string } | null, unit: string) => {
    if (!t) return 'Not enough previous-week data to compare.';
    if (t.direction === 'same') return 'Same as previous week.';
    return `${Math.abs(t.diff)} ${unit} ${t.direction} than previous week.`;
  };

  return (
    <div className="space-y-6 print-container">
      {/* Controls */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/70">
          {(['daily', 'weekly'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium capitalize ${
                kind === k
                  ? 'bg-white dark:bg-[#111C21] text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {k}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Report date"
            value={dateKey}
            onChange={(e) => setDateKey(e.target.value)}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
          />
          {(member.isSelf || member.isDemo) && (
            <button
              type="button"
              onClick={handleRegenerate}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs sm:text-sm font-medium"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${saving ? 'animate-spin' : ''}`} />
              {saving ? 'Updating...' : 'Regenerate'}
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs sm:text-sm font-medium"
          >
            <Printer className="w-3.5 h-3.5" />
            Print / PDF
          </button>
        </div>
      </div>

      {/* Report Body */}
      <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-6">
        <div className="border-b border-slate-100 dark:border-slate-800 pb-4">
          <h2 className="text-xl font-semibold">
            {kind === 'daily' ? `Daily report — ${formatLocalShortDate(dateKey)}` : `Weekly report — ${formatLocalShortDate(weekly.startDateKey)} to ${formatLocalShortDate(weekly.endDateKey)}`}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {member.name} · Plain-language summary (no diagnosis or health score) · Timezone: {tz}
            {existingSaved && ` · Last updated ${formatLocalDateTime(existingSaved.generatedAt, tz)}`}
          </p>
        </div>

        {kind === 'daily' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {member.allowedCategories.activity && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60">
                <p className="text-xs text-slate-500">Steps</p>
                <p className="text-2xl font-semibold tabular-nums mt-1">
                  {daily.steps !== null ? daily.steps.toLocaleString() : 'No data'}
                </p>
              </div>
            )}
            {member.allowedCategories.heart && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60">
                <p className="text-xs text-slate-500">Heart rate (min / avg / max)</p>
                <p className="text-xl font-semibold tabular-nums mt-1">
                  {daily.heartRate
                    ? `${daily.heartRate.min} / ${daily.heartRate.avg} / ${daily.heartRate.max} bpm`
                    : 'No data'}
                </p>
              </div>
            )}
            {member.allowedCategories.sleep && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60">
                <p className="text-xs text-slate-500">Sleep (wake date)</p>
                <p className="text-2xl font-semibold tabular-nums mt-1">
                  {daily.sleepMinutes !== null ? formatSleepDuration(daily.sleepMinutes) : 'No data'}
                </p>
              </div>
            )}
            {member.allowedCategories.body && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60">
                <p className="text-xs text-slate-500">Weight</p>
                <p className="text-2xl font-semibold tabular-nums mt-1">
                  {daily.weightKg !== null
                    ? `${formatWeight(daily.weightKg, settings.unitSystem).value} ${formatWeight(daily.weightKg, settings.unitSystem).unit}`
                    : 'No data'}
                </p>
              </div>
            )}
            {member.allowedCategories.heart && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60">
                <p className="text-xs text-slate-500">Blood pressure</p>
                <p className="text-2xl font-semibold tabular-nums mt-1">
                  {daily.bloodPressure
                    ? `${daily.bloodPressure.systolic}/${daily.bloodPressure.diastolic} mmHg`
                    : 'No data'}
                </p>
              </div>
            )}
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60">
              <p className="text-xs text-slate-500">Readings added / flags</p>
              <p className="text-xl font-semibold tabular-nums mt-1">
                {daily.readingsAdded} readings · {daily.flagsCount} flags
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {member.allowedCategories.activity && (
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 space-y-1">
                  <p className="text-xs text-slate-500">Steps weekly average ({weekly.steps.days} days)</p>
                  <p className="text-2xl font-semibold tabular-nums">
                    {weekly.steps.avg !== null ? `${Math.round(weekly.steps.avg).toLocaleString()} steps` : 'No data'}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{renderTrendText(weekly.steps.trend, 'steps')}</p>
                  {weekly.steps.best && weekly.steps.lowest && (
                    <p className="text-xs text-slate-500 tabular-nums">
                      Highest: {formatLocalShortDate(weekly.steps.best.date)} ({weekly.steps.best.val.toLocaleString()}) · Lowest: {formatLocalShortDate(weekly.steps.lowest.date)} ({weekly.steps.lowest.val.toLocaleString()})
                    </p>
                  )}
                </div>
              )}
              {member.allowedCategories.heart && (
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 space-y-1">
                  <p className="text-xs text-slate-500">Heart rate average ({weekly.heartRate.days} days)</p>
                  <p className="text-2xl font-semibold tabular-nums">
                    {weekly.heartRate.avg !== null ? `${weekly.heartRate.avg} bpm` : 'No data'}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{renderTrendText(weekly.heartRate.trend, 'bpm')}</p>
                </div>
              )}
              {member.allowedCategories.sleep && (
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 space-y-1">
                  <p className="text-xs text-slate-500">Sleep average ({weekly.sleep.days} nights)</p>
                  <p className="text-2xl font-semibold tabular-nums">
                    {weekly.sleep.avg !== null ? formatSleepDuration(weekly.sleep.avg) : 'No data'}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{renderTrendText(weekly.sleep.trend, 'min')}</p>
                </div>
              )}
              {member.allowedCategories.body && (
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 space-y-1">
                  <p className="text-xs text-slate-500">Weight average ({weekly.weight.days} days)</p>
                  <p className="text-2xl font-semibold tabular-nums">
                    {weekly.weight.avg !== null
                      ? `${formatWeight(weekly.weight.avg, settings.unitSystem).value} ${formatWeight(weekly.weight.avg, settings.unitSystem).unit}`
                      : 'No data'}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{renderTrendText(weekly.weight.trend, 'kg')}</p>
                </div>
              )}
            </div>

            {followUpsDue.length > 0 && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                <h3 className="text-sm font-semibold mb-2">Upcoming follow-ups</h3>
                <ul className="space-y-1 text-sm text-slate-700 dark:text-slate-300">
                  {followUpsDue.map((f, idx) => (
                    <li key={idx} className="tabular-nums">
                      {formatLocalShortDate(f.date)} · {f.title}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {kind === 'daily' && daily.missing.length > 0 && (
          <p className="text-xs text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 pt-3">
            Missing on this date: {daily.missing.join(', ')}.
          </p>
        )}
      </div>

      {/* History */}
      {savedReports.length > 0 && (member.isSelf || member.isDemo) && (
        <div className="no-print bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-semibold">Saved report snapshots</h3>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            {savedReports.slice(0, 10).map((r) => (
              <li key={r.id} className="py-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setKind(r.kind);
                    setDateKey(r.periodKey);
                  }}
                  className="text-teal-700 dark:text-teal-400 hover:underline capitalize font-medium"
                >
                  {r.kind} · {r.periodKey}
                </button>
                <span className="text-xs text-slate-400 tabular-nums">
                  Updated {formatLocalDateTime(r.generatedAt, tz)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
