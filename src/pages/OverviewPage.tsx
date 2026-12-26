import React, { useMemo } from 'react';
import { Line, LineChart, ResponsiveContainer, Tooltip } from 'recharts';
import { AlertCircle, ArrowRight, Play } from 'lucide-react';
import {
  ActiveMemberContext,
  AlertEvent,
  EngineStatusDoc,
  HealthFlag,
  HealthRecord,
  MemberSettings,
  MetricType,
  NavPage,
} from '../types/health';
import { buildDailySeries, filterByPreferredSource } from '../lib/analytics';
import {
  formatLocalDateTime,
  formatLocalShortDate,
  formatSleepDuration,
  formatWeight,
  getTodayKey,
  isIsoReadingOld,
  sanitizeSourceLabel,
} from '../lib/units';

interface OverviewPageProps {
  member: ActiveMemberContext;
  records: HealthRecord[];
  flags: HealthFlag[];
  alerts: AlertEvent[];
  engineStatus: EngineStatusDoc | null;
  settings: MemberSettings;
  loading: boolean;
  onAddReading: (metric?: MetricType) => void;
  onNavigate: (page: NavPage) => void;
  onRunEngine: () => void;
  engineRunning: boolean;
}

export const OverviewPage: React.FC<OverviewPageProps> = ({
  member,
  records,
  flags,
  alerts,
  engineStatus,
  settings,
  loading,
  onAddReading,
  onNavigate,
  onRunEngine,
  engineRunning,
}) => {
  const tz = settings.timezone;
  const today = getTodayKey(tz);

  const cards = useMemo(() => {
    const allowed = member.allowedCategories;

    const makeCard = (
      key: MetricType,
      title: string,
      permitted: boolean,
      targetPage: NavPage
    ) => {
      if (!permitted) {
        return { key, title, permitted: false, value: 'Not shared', unit: '', subtitle: 'Access not enabled for your account', series: [], isOld: false, targetPage };
      }

      const { records: scoped, selectedSource } = filterByPreferredSource(
        records,
        key,
        settings.preferredSource[key]
      );
      const { points } = buildDailySeries(
        records,
        key,
        7,
        tz,
        settings.preferredSource[key],
        today
      );

      if (scoped.length === 0) {
        return {
          key,
          title,
          permitted: true,
          value: 'No data',
          unit: '',
          subtitle: 'No readings yet',
          source: null,
          series: points.map((p) => ({ date: formatLocalShortDate(p.date), val: key === 'steps' ? p.sum : p.avg })),
          isOld: false,
          targetPage,
        };
      }

      const sorted = [...scoped].sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());
      const latest = sorted[0];

      if (key === 'steps') {
        const todayStepsRecs = scoped.filter((r) => r.endTime.slice(0, 10) === today || new Date(r.endTime).toLocaleDateString('en-CA', { timeZone: tz }) === today);
        const rec = todayStepsRecs[0] || latest;
        const isOld = todayStepsRecs.length === 0;
        return {
          key,
          title,
          permitted: true,
          value: rec.value.toLocaleString(),
          unit: 'steps',
          subtitle: isOld
            ? `From ${formatLocalShortDate(new Date(rec.endTime).toLocaleDateString('en-CA', { timeZone: tz }))} · ${sanitizeSourceLabel(rec.sourceType, selectedSource || rec.sourceApp)}`
            : `Today · ${formatLocalDateTime(rec.endTime, tz)} · ${sanitizeSourceLabel(rec.sourceType, selectedSource || rec.sourceApp)}`,
          series: points.map((p) => ({ date: formatLocalShortDate(p.date), val: p.sum })),
          isOld,
          targetPage,
        };
      }

      if (key === 'sleep') {
        const isOld = latest.wakeDate !== today;
        return {
          key,
          title,
          permitted: true,
          value: formatSleepDuration(latest.value),
          unit: '',
          subtitle: `${isOld ? `Woke ${formatLocalShortDate(latest.wakeDate || latest.endTime.slice(0, 10))}` : `Woke today`} · ${sanitizeSourceLabel(latest.sourceType, selectedSource || latest.sourceApp)}`,
          series: points.map((p) => ({ date: formatLocalShortDate(p.date), val: p.avg })),
          isOld,
          targetPage,
        };
      }

      if (key === 'weight') {
        const fw = formatWeight(latest.value, settings.unitSystem);
        const old = isIsoReadingOld(latest.endTime, tz);
        return {
          key,
          title,
          permitted: true,
          value: fw.value,
          unit: fw.unit,
          subtitle: `${old ? `Recorded ${formatLocalDateTime(latest.endTime, tz)}` : formatLocalDateTime(latest.endTime, tz)} · ${sanitizeSourceLabel(latest.sourceType, latest.sourceApp)}`,
          series: points.map((p) => ({ date: formatLocalShortDate(p.date), val: p.avg !== null ? Number(formatWeight(p.avg, settings.unitSystem).value) : null })),
          isOld: old,
          targetPage,
        };
      }

      if (key === 'blood_pressure') {
        const sys = latest.systolic ?? latest.value;
        const dia = latest.diastolic ?? 0;
        const old = isIsoReadingOld(latest.endTime, tz);
        return {
          key,
          title,
          permitted: true,
          value: `${sys}/${dia}`,
          unit: 'mmHg',
          subtitle: `${old ? `Recorded ${formatLocalDateTime(latest.endTime, tz)}` : formatLocalDateTime(latest.endTime, tz)} · ${sanitizeSourceLabel(latest.sourceType, latest.sourceApp)}`,
          series: points.map((p) => ({ date: formatLocalShortDate(p.date), val: p.avg })),
          isOld: old,
          targetPage,
        };
      }

      const old = isIsoReadingOld(latest.endTime, tz);
      return {
        key,
        title,
        permitted: true,
        value: String(Math.round(latest.value)),
        unit: 'bpm',
        subtitle: `${old ? `Recorded ${formatLocalDateTime(latest.endTime, tz)}` : formatLocalDateTime(latest.endTime, tz)} · ${sanitizeSourceLabel(latest.sourceType, latest.sourceApp)}`,
        series: points.map((p) => ({ date: formatLocalShortDate(p.date), val: p.avg })),
        isOld: old,
        targetPage,
      };
    };

    return [
      makeCard('steps', 'Steps today', allowed.activity, 'activity'),
      makeCard('heart_rate', 'Latest heart rate', allowed.heart, 'vitals'),
      makeCard('sleep', "Last night's sleep", allowed.sleep, 'activity'),
      makeCard('weight', 'Latest weight', allowed.body, 'vitals'),
      makeCard('blood_pressure', 'Latest blood pressure', allowed.heart, 'vitals'),
    ];
  }, [member, records, settings, tz, today]);

  if (loading) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-44 rounded-2xl bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 animate-pulse p-5" />
        ))}
      </div>
    );
  }

  const lastReadingIso = records.filter((r) => !r.deleted).sort((a, b) => b.endTime.localeCompare(a.endTime))[0]?.endTime;
  const openAlerts = alerts.filter((a) => !a.acknowledged);

  return (
    <div className="space-y-6">
      {/* Quiet summary line */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        <div>
          <span>{member.name}</span>
          <span className="mx-2" aria-hidden="true">·</span>
          <span>
            {lastReadingIso ? `Last reading ${formatLocalDateTime(lastReadingIso, tz)}` : 'No readings yet'}
          </span>
          <span className="mx-2" aria-hidden="true">·</span>
          <span>Times shown in {tz}</span>
        </div>
        {(member.isSelf || member.isDemo) && (
          <button
            type="button"
            onClick={() => onAddReading()}
            className="text-teal-700 dark:text-teal-400 font-medium hover:underline"
          >
            Log a reading
          </button>
        )}
      </div>

      {/* 5 Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {cards.map((card) => (
          <div
            key={card.key}
            className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-col justify-between gap-4"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-slate-600 dark:text-slate-400">{card.title}</h2>
                {card.permitted && (
                  <button
                    type="button"
                    onClick={() => onNavigate(card.targetPage)}
                    aria-label={`Open ${card.title}`}
                    className="text-slate-400 hover:text-teal-600 dark:hover:text-teal-400"
                  >
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="flex items-baseline gap-1.5">
                <span className="text-3xl font-semibold tracking-tight tabular-nums text-slate-900 dark:text-slate-100">
                  {card.value}
                </span>
                {card.unit && (
                  <span className="text-sm text-slate-500 dark:text-slate-400">{card.unit}</span>
                )}
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {card.isOld && <span className="font-medium text-amber-700 dark:text-amber-400">Older reading · </span>}
                {card.subtitle}
              </p>
            </div>

            {card.permitted && (
              <div className="h-14 w-full">
                {card.series.some((s) => s.val !== null) ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={card.series}>
                      <Tooltip
                        formatter={(val: unknown) => [val === null ? 'No data' : String(val), card.title]}
                        contentStyle={{
                          fontSize: '12px',
                          borderRadius: '8px',
                          border: '1px solid #cbd5e1',
                          backgroundColor: '#ffffff',
                          color: '#0f172a',
                        }}
                      />
                      <Line
                        type="monotone"
                        dataKey="val"
                        stroke="#0d9488"
                        strokeWidth={2}
                        dot={{ r: 2, fill: '#0d9488' }}
                        connectNulls={false}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center text-xs text-slate-400">
                    No 7-day history yet
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Health Engine Summary & Open Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Health engine checks</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Fixed rules only (no AI) · Checks ranges, duplicates, and missing days.
              </p>
            </div>
            {(member.isSelf || member.isDemo) && (
              <button
                type="button"
                onClick={onRunEngine}
                disabled={engineRunning}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                {engineRunning ? 'Running...' : 'Run check'}
              </button>
            )}
          </div>

          <div className="text-xs text-slate-600 dark:text-slate-400">
            {engineStatus ? (
              <>
                Last run {formatLocalDateTime(engineStatus.lastRunAt, tz)} · {engineStatus.processedCount} readings checked · {flags.length} notices
              </>
            ) : (
              'Engine check has not run yet for this member.'
            )}
          </div>

          {flags.length > 0 ? (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {flags.slice(0, 4).map((f) => (
                <li key={f.id} className="py-2 text-sm text-slate-700 dark:text-slate-300 flex items-start justify-between gap-3">
                  <span>{f.message}</span>
                  <span className="text-xs text-slate-400 whitespace-nowrap tabular-nums">{f.date}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500 dark:text-slate-400">No data quality flags.</p>
          )}
        </section>

        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Alerts &amp; reminders</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Rule-based notices only. This is not an emergency monitoring service.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('alerts')}
              className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline whitespace-nowrap"
            >
              Manage rules
            </button>
          </div>

          {openAlerts.length > 0 ? (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {openAlerts.slice(0, 4).map((a) => (
                <li key={a.id} className="py-2 flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-300">
                  <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p>{a.summary}</p>
                    <p className="text-xs text-slate-400 mt-0.5">{formatLocalDateTime(a.triggeredAt, tz)}</p>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              No unacknowledged alerts. You can configure personal rules on the Alerts page.
            </p>
          )}
        </section>
      </div>
    </div>
  );
};
