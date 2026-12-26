import React, { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Pencil, Trash2 } from 'lucide-react';
import { ActiveMemberContext, HealthRecord, MemberSettings } from '../types/health';
import { buildDailySeries, compare7dVsPrev30d } from '../lib/analytics';
import {
  formatLocalDateTime,
  formatLocalShortDate,
  formatWeight,
  sanitizeSourceLabel,
} from '../lib/units';

type VitalTab = 'heart_rate' | 'weight' | 'blood_pressure';
type RangeTab = 1 | 7 | 30;

interface VitalsPageProps {
  member: ActiveMemberContext;
  records: HealthRecord[];
  settings: MemberSettings;
  loading: boolean;
  onEdit: (record: HealthRecord) => void;
  onDelete: (recordId: string) => void;
  onAddReading: (metric: VitalTab) => void;
}

export const VitalsPage: React.FC<VitalsPageProps> = ({
  member,
  records,
  settings,
  loading,
  onEdit,
  onDelete,
  onAddReading,
}) => {
  const [metric, setMetric] = useState<VitalTab>('heart_rate');
  const [rangeDays, setRangeDays] = useState<RangeTab>(30);
  const tz = settings.timezone;

  const isAllowed =
    metric === 'weight' ? member.allowedCategories.body : member.allowedCategories.heart;

  const { chartData, tableRows, summary, comparison } = useMemo(() => {
    const active = records
      .filter((r) => !r.deleted && r.metricType === metric)
      .sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());

    const { points } = buildDailySeries(
      active,
      metric,
      rangeDays,
      tz,
      settings.preferredSource[metric]
    );

    const convert = (val: number | null) => {
      if (val === null) return null;
      if (metric === 'weight' && settings.unitSystem === 'imperial') {
        return Number(formatWeight(val, 'imperial').value);
      }
      return val;
    };

    const cd = points.map((p) => ({
      date: formatLocalShortDate(p.date),
      rawDate: p.date,
      min: convert(p.min),
      avg: convert(p.avg),
      max: convert(p.max),
      diastolic: p.diastolicAvg,
    }));

    const cutoffMs = Date.now() - rangeDays * 86400000;
    const filteredRows = active.filter((r) => new Date(r.endTime).getTime() >= cutoffMs);
    const vals = filteredRows.map((r) =>
      metric === 'blood_pressure' ? r.systolic ?? r.value : r.value
    );
    const min = vals.length > 0 ? Math.min(...vals) : null;
    const max = vals.length > 0 ? Math.max(...vals) : null;
    const avg = vals.length > 0 ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)) : null;

    const comp = compare7dVsPrev30d(active, metric, tz, settings.preferredSource[metric]);

    return {
      chartData: cd,
      tableRows: filteredRows,
      summary: {
        min: convert(min),
        max: convert(max),
        avg: convert(avg),
        count: filteredRows.length,
      },
      comparison: comp,
    };
  }, [records, metric, rangeDays, tz, settings.preferredSource, settings.unitSystem]);

  const unitLabel =
    metric === 'heart_rate'
      ? 'bpm'
      : metric === 'blood_pressure'
      ? 'mmHg'
      : settings.unitSystem === 'imperial'
      ? 'lb'
      : 'kg';

  if (loading) {
    return <div className="h-96 rounded-2xl bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 animate-pulse" />;
  }

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/70">
          {([
            ['heart_rate', 'Heart rate'],
            ['weight', 'Weight'],
            ['blood_pressure', 'Blood pressure'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMetric(id)}
              className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium whitespace-nowrap transition-colors ${
                metric === id
                  ? 'bg-white dark:bg-[#111C21] text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/70">
          {([
            [1, 'Day'],
            [7, 'Week'],
            [30, 'Month'],
          ] as const).map(([days, label]) => (
            <button
              key={days}
              type="button"
              onClick={() => setRangeDays(days)}
              className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium whitespace-nowrap transition-colors ${
                rangeDays === days
                  ? 'bg-white dark:bg-[#111C21] text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {!isAllowed ? (
        <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-sm text-slate-600 dark:text-slate-400">
          This category is not shared with you for {member.name}.
        </div>
      ) : (
        <>
          {/* Summary KPI strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              ['Minimum', summary.min],
              ['Average', summary.avg],
              ['Maximum', summary.max],
              ['Readings', summary.count],
            ].map(([label, val]) => (
              <div key={label as string} className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
                <p className="text-xs text-slate-500 dark:text-slate-400">{label as string}</p>
                <p className="text-2xl font-semibold tabular-nums mt-1">
                  {val === null ? 'No data' : String(val)}
                  {val !== null && label !== 'Readings' && (
                    <span className="text-xs font-normal text-slate-500 ml-1">{unitLabel}</span>
                  )}
                </p>
              </div>
            ))}
          </div>

          {/* 7-day vs previous 30-day comparison */}
          <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 text-sm">
            <h2 className="font-semibold mb-1">7-day vs previous 30-day average</h2>
            {comparison.hasEnoughData ? (
              <p className="text-slate-600 dark:text-slate-300 tabular-nums">
                Recent 7-day average ({comparison.recent7Avg} {unitLabel}, {comparison.recent7Days} days with data) is{' '}
                <strong className="font-semibold text-slate-900 dark:text-slate-100">
                  {comparison.direction === 'same'
                    ? 'unchanged compared to'
                    : `${Math.abs(comparison.delta ?? 0)} ${unitLabel} ${comparison.direction} than`}
                </strong>{' '}
                the previous 30-day average ({comparison.prev30Avg} {unitLabel}, {comparison.prev30Days} days with data).
              </p>
            ) : (
              <p className="text-slate-500 dark:text-slate-400">
                Not enough data to compare yet. Used {comparison.recent7Days} of 3 required recent days and {comparison.prev30Days} of 10 required previous days.
              </p>
            )}
          </div>

          {/* Chart */}
          <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">
                {metric === 'heart_rate' ? 'Heart rate' : metric === 'weight' ? 'Weight' : 'Blood pressure (systolic & diastolic)'} trend
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Missing days remain blank gaps
              </span>
            </div>

            {chartData.some((d) => d.avg !== null) ? (
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} domain={['auto', 'auto']} />
                    <Tooltip
                      contentStyle={{
                        fontSize: '12px',
                        borderRadius: '8px',
                        border: '1px solid #cbd5e1',
                        backgroundColor: '#ffffff',
                        color: '#0f172a',
                      }}
                    />
                    <Line type="monotone" dataKey="max" name="Max" stroke="#94a3b8" strokeDasharray="4 4" dot={false} connectNulls={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="avg" name={metric === 'blood_pressure' ? 'Systolic avg' : 'Average'} stroke="#0d9488" strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="min" name="Min" stroke="#64748b" strokeDasharray="4 4" dot={false} connectNulls={false} isAnimationActive={false} />
                    {metric === 'blood_pressure' && (
                      <Line type="monotone" dataKey="diastolic" name="Diastolic avg" stroke="#0284c7" strokeWidth={2} dot={{ r: 2.5 }} connectNulls={false} isAnimationActive={false} />
                    )}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="h-48 flex flex-col items-center justify-center gap-3 text-sm text-slate-500">
                <p>No readings in this period.</p>
                {(member.isSelf || member.isDemo) && (
                  <button
                    type="button"
                    onClick={() => onAddReading(metric)}
                    className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium"
                  >
                    Add first reading
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Readings Table */}
          <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-semibold">Recorded readings</h2>
              <span className="text-xs text-slate-500 tabular-nums">{tableRows.length} entries</span>
            </div>
            {tableRows.length === 0 ? (
              <p className="p-5 text-sm text-slate-500">No readings found for this range.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 text-xs text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-5 py-3 font-medium">Date &amp; time</th>
                      <th className="px-5 py-3 font-medium">Value</th>
                      <th className="px-5 py-3 font-medium">Source</th>
                      <th className="px-5 py-3 font-medium">Quality</th>
                      {(member.isSelf || member.isDemo) && <th className="px-5 py-3 font-medium text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {tableRows.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="px-5 py-3 tabular-nums whitespace-nowrap">{formatLocalDateTime(r.endTime, tz)}</td>
                        <td className="px-5 py-3 font-medium tabular-nums whitespace-nowrap">
                          {metric === 'blood_pressure'
                            ? `${r.systolic ?? r.value}/${r.diastolic ?? 0} mmHg`
                            : metric === 'weight'
                            ? `${formatWeight(r.value, settings.unitSystem).value} ${unitLabel}`
                            : `${r.value} ${unitLabel}`}
                        </td>
                        <td className="px-5 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {sanitizeSourceLabel(r.sourceType, r.sourceApp)}
                        </td>
                        <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {r.dataQuality === 'ok' ? 'OK' : r.dataQuality}
                        </td>
                        {(member.isSelf || member.isDemo) && (
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => onEdit(r)}
                              aria-label="Edit reading"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-teal-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDelete(r.id)}
                              aria-label="Delete reading"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30 ml-1"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
