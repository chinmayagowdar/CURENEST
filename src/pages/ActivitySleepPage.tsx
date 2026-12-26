import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ActiveMemberContext, HealthRecord, MemberSettings } from '../types/health';
import { buildDailySeries, filterByPreferredSource } from '../lib/analytics';
import {
  formatLocalShortDate,
  formatLocalTimeOnly,
  formatSleepDuration,
} from '../lib/units';

interface ActivitySleepPageProps {
  member: ActiveMemberContext;
  records: HealthRecord[];
  settings: MemberSettings;
  loading: boolean;
  onUpdateStepGoal: (goal: number) => Promise<void>;
  onAddReading: (metric: 'steps' | 'sleep') => void;
}

export const ActivitySleepPage: React.FC<ActivitySleepPageProps> = ({
  member,
  records,
  settings,
  loading,
  onUpdateStepGoal,
  onAddReading,
}) => {
  const [goalInput, setGoalInput] = useState(String(settings.stepGoal || 8000));
  const [goalSaved, setGoalSaved] = useState(false);
  const tz = settings.timezone;

  const { stepsData, stepsAvg, stepsSource, sleepSessions, sleepChartData, sleepAvg, sleepConsistency, sleepSource } =
    useMemo(() => {
      const sRes = buildDailySeries(records, 'steps', 14, tz, settings.preferredSource.steps);
      const sValid = sRes.points.slice(7).map((p) => p.sum).filter((v): v is number => v !== null);
      const sAvg = sValid.length > 0 ? Math.round(sValid.reduce((a, b) => a + b, 0) / sValid.length) : null;

      const slFilter = filterByPreferredSource(records, 'sleep', settings.preferredSource.sleep);
      const slSeries = buildDailySeries(records, 'sleep', 14, tz, settings.preferredSource.sleep);
      const slRecentVals = slSeries.points.slice(7).map((p) => p.avg).filter((v): v is number => v !== null);
      const slAvg = slRecentVals.length > 0 ? Math.round(slRecentVals.reduce((a, b) => a + b, 0) / slRecentVals.length) : null;

      let consistency: string | null = null;
      if (slRecentVals.length >= 2 && slAvg !== null) {
        const variance = slRecentVals.reduce((acc, v) => acc + Math.pow(v - slAvg, 2), 0) / slRecentVals.length;
        const stdMin = Math.round(Math.sqrt(variance));
        consistency = `±${stdMin} min spread across ${slRecentVals.length} nights`;
      }

      const recentSessions = [...slFilter.records]
        .sort((a, b) => (b.wakeDate || b.endTime).localeCompare(a.wakeDate || a.endTime))
        .slice(0, 14);

      return {
        stepsData: sRes.points.map((p) => ({
          date: formatLocalShortDate(p.date),
          steps: p.sum,
        })),
        stepsAvg: sAvg,
        stepsSource: sRes.selectedSource,
        sleepSessions: recentSessions,
        sleepChartData: slSeries.points.map((p) => ({
          date: formatLocalShortDate(p.date),
          hours: p.avg !== null ? Number((p.avg / 60).toFixed(2)) : null,
        })),
        sleepAvg: slAvg,
        sleepConsistency: consistency,
        sleepSource: slFilter.selectedSource,
      };
    }, [records, tz, settings.preferredSource]);

  const handleSaveGoal = async () => {
    const g = Number(goalInput);
    if (!Number.isFinite(g) || g < 500 || g > 100000) return;
    await onUpdateStepGoal(Math.round(g));
    setGoalSaved(true);
    setTimeout(() => setGoalSaved(false), 2000);
  };

  if (loading) {
    return <div className="h-96 rounded-2xl bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 animate-pulse" />;
  }

  return (
    <div className="space-y-6">
      {/* Steps Section */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Daily steps</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {stepsSource ? `Source: ${stepsSource} (never combined across sources)` : 'No step source yet'}
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>7-day average: {stepsAvg !== null ? `${stepsAvg.toLocaleString()} steps` : 'No data'}</span>
            </p>
          </div>
          {(member.isSelf || member.isDemo) && (
            <div className="flex items-center gap-2">
              <label className="text-xs text-slate-500">Goal:</label>
              <input
                type="number"
                value={goalInput}
                onChange={(e) => setGoalInput(e.target.value)}
                className="w-24 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs tabular-nums"
              />
              <button
                type="button"
                onClick={handleSaveGoal}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {goalSaved ? 'Saved' : 'Save'}
              </button>
            </div>
          )}
        </div>

        {!member.allowedCategories.activity ? (
          <p className="text-sm text-slate-500">Activity data is not shared with you for {member.name}.</p>
        ) : stepsData.some((d) => d.steps !== null) ? (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stepsData}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip
                  formatter={(v: unknown) => [v === null ? 'No data' : `${Number(v).toLocaleString()} steps`, 'Steps']}
                  contentStyle={{ fontSize: '12px', borderRadius: '8px', backgroundColor: '#fff', color: '#0f172a' }}
                />
                {settings.stepGoal && (
                  <ReferenceLine y={settings.stepGoal} stroke="#0f766e" strokeDasharray="4 4" label={{ value: 'Goal', position: 'right', fontSize: 10 }} />
                )}
                <Bar dataKey="steps" fill="#0d9488" radius={[6, 6, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="py-10 text-center space-y-2 text-sm text-slate-500">
            <p>No step readings logged yet.</p>
            {(member.isSelf || member.isDemo) && (
              <button type="button" onClick={() => onAddReading('steps')} className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-medium">
                Log steps
              </button>
            )}
          </div>
        )}
      </section>

      {/* Sleep Section */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">Sleep duration &amp; wake-date log</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {sleepSource ? `Source: ${sleepSource}` : 'No sleep source yet'}
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>7-night avg: {sleepAvg !== null ? formatSleepDuration(sleepAvg) : 'No data'}</span>
              {sleepConsistency && (
                <>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>{sleepConsistency}</span>
                </>
              )}
            </p>
          </div>
          {(member.isSelf || member.isDemo) && (
            <button
              type="button"
              onClick={() => onAddReading('sleep')}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Add sleep
            </button>
          )}
        </div>

        {!member.allowedCategories.sleep ? (
          <p className="text-sm text-slate-500">Sleep data is not shared with you for {member.name}.</p>
        ) : (
          <>
            {sleepChartData.some((d) => d.hours !== null) ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={sleepChartData}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} unit="h" />
                    <Tooltip
                      formatter={(v: unknown) => [v === null ? 'No data' : `${v} hrs`, 'Sleep']}
                      contentStyle={{ fontSize: '12px', borderRadius: '8px', backgroundColor: '#fff', color: '#0f172a' }}
                    />
                    <Bar dataKey="hours" fill="#0284c7" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="py-6 text-sm text-slate-500">No sleep sessions recorded yet.</p>
            )}

            {sleepSessions.length > 0 && (
              <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800 pt-3">
                <table className="w-full text-sm text-left">
                  <thead className="text-xs text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-2 pr-4 font-medium">Wake date</th>
                      <th className="py-2 pr-4 font-medium">Bedtime</th>
                      <th className="py-2 pr-4 font-medium">Wake time</th>
                      <th className="py-2 pr-4 font-medium">Duration</th>
                      <th className="py-2 font-medium">Stages (if provided)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {sleepSessions.map((s) => {
                      const hasStages = Boolean(
                        s.sleepStages &&
                          (s.sleepStages.deep || s.sleepStages.rem || s.sleepStages.light || s.sleepStages.awake)
                      );
                      return (
                        <tr key={s.id}>
                          <td className="py-2.5 pr-4 tabular-nums font-medium whitespace-nowrap">
                            {formatLocalShortDate(s.wakeDate || s.endTime.slice(0, 10))}
                          </td>
                          <td className="py-2.5 pr-4 tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                            {formatLocalTimeOnly(s.startTime, tz)}
                          </td>
                          <td className="py-2.5 pr-4 tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                            {formatLocalTimeOnly(s.endTime, tz)}
                          </td>
                          <td className="py-2.5 pr-4 tabular-nums font-medium whitespace-nowrap">
                            {formatSleepDuration(s.value)}
                          </td>
                          <td className="py-2.5 text-xs text-slate-500 dark:text-slate-400">
                            {hasStages
                              ? `Deep ${s.sleepStages?.deep ?? 0}m · REM ${s.sleepStages?.rem ?? 0}m · Light ${s.sleepStages?.light ?? 0}m · Awake ${s.sleepStages?.awake ?? 0}m`
                              : 'Not provided by source'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
};
