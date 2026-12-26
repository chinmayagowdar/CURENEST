import { HealthRecord, MetricType } from '../types/health';
import { formatLocalDateKey, getTodayKey, shiftDateKey } from './units';

export interface DailySeriesPoint {
  date: string;
  min: number | null;
  max: number | null;
  avg: number | null;
  sum: number | null;
  count: number;
  diastolicAvg: number | null;
  sourceApp: string | null;
}

export interface ComparisonResult {
  hasEnoughData: boolean;
  recent7Avg: number | null;
  recent7Days: number;
  prev30Avg: number | null;
  prev30Days: number;
  delta: number | null;
  direction: 'higher' | 'lower' | 'same' | null;
}

/**
 * Returns unique sourceApp values present for a metric.
 */
export function getSourcesForMetric(records: HealthRecord[], metricType: MetricType): string[] {
  const set = new Set<string>();
  for (const r of records) {
    if (!r.deleted && r.metricType === metricType) {
      set.add(r.sourceApp);
    }
  }
  return Array.from(set).sort();
}

/**
 * Selects records for a metric from the preferred source ONLY (never merges steps or sleep across sources).
 * If no preferred source is set, picks the source with the most recent reading.
 */
export function filterByPreferredSource(
  records: HealthRecord[],
  metricType: MetricType,
  preferredSource?: string
): { records: HealthRecord[]; selectedSource: string | null } {
  const active = records.filter((r) => !r.deleted && r.metricType === metricType && r.dataQuality !== 'duplicate_ignored');
  if (active.length === 0) return { records: [], selectedSource: null };

  if (preferredSource && preferredSource !== 'auto') {
    const matched = active.filter((r) => r.sourceApp === preferredSource);
    if (matched.length > 0) return { records: matched, selectedSource: preferredSource };
  }

  const sorted = [...active].sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());
  const topSource = sorted[0].sourceApp;
  if (metricType === 'steps' || metricType === 'sleep') {
    return { records: active.filter((r) => r.sourceApp === topSource), selectedSource: topSource };
  }
  return { records: sorted, selectedSource: preferredSource && preferredSource !== 'auto' ? preferredSource : 'All sources' };
}

/** Returns the date key a record belongs to (sleep strictly belongs to wakeDate!). */
export function getRecordDateKey(record: HealthRecord, timezone?: string): string {
  if (record.metricType === 'sleep') {
    return record.wakeDate || formatLocalDateKey(record.endTime, timezone);
  }
  return formatLocalDateKey(record.endTime, timezone);
}

/** Builds a continuous date axis where missing days explicitly have null (gaps stay as gaps). */
export function buildDailySeries(
  records: HealthRecord[],
  metricType: MetricType,
  days: number,
  timezone?: string,
  preferredSource?: string,
  endDateKey?: string
): { points: DailySeriesPoint[]; selectedSource: string | null } {
  const endKey = endDateKey || getTodayKey(timezone);
  const { records: scoped, selectedSource } = filterByPreferredSource(records, metricType, preferredSource);
  const grouped = new Map<string, HealthRecord[]>();

  for (const r of scoped) {
    const dk = getRecordDateKey(r, timezone);
    const list = grouped.get(dk) || [];
    list.push(r);
    grouped.set(dk, list);
  }

  const points: DailySeriesPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = shiftDateKey(endKey, -i);
    const dayRecords = grouped.get(date) || [];
    if (dayRecords.length === 0) {
      points.push({ date, min: null, max: null, avg: null, sum: null, count: 0, diastolicAvg: null, sourceApp: null });
      continue;
    }

    const vals = dayRecords.map((r) => (r.metricType === 'blood_pressure' ? r.systolic ?? r.value : r.value));
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const sum = vals.reduce((a, b) => a + b, 0);
    const avg = Number((sum / vals.length).toFixed(1));

    let diastolicAvg: number | null = null;
    if (metricType === 'blood_pressure') {
      const dias = dayRecords.map((r) => r.diastolic).filter((v): v is number => typeof v === 'number');
      if (dias.length > 0) {
        diastolicAvg = Number((dias.reduce((a, b) => a + b, 0) / dias.length).toFixed(1));
      }
    }

    points.push({
      date,
      min,
      max,
      avg,
      sum: metricType === 'steps' ? Math.max(...vals) : Number(sum.toFixed(1)),
      count: dayRecords.length,
      diastolicAvg,
      sourceApp: dayRecords[0].sourceApp,
    });
  }

  return { points, selectedSource };
}

/**
 * Compares the last 7 days with the previous 30-day average ONLY when enough days exist.
 * Strictly describes change as 'higher', 'lower', or 'same' (never good/bad/dangerous).
 */
export function compare7dVsPrev30d(
  records: HealthRecord[],
  metricType: MetricType,
  timezone?: string,
  preferredSource?: string
): ComparisonResult {
  const today = getTodayKey(timezone);
  const { points } = buildDailySeries(records, metricType, 37, timezone, preferredSource, today);

  const prev30Slice = points.slice(0, 30).filter((p) => p.avg !== null);
  const recent7Slice = points.slice(30, 37).filter((p) => p.avg !== null);

  const MIN_RECENT_DAYS = 3;
  const MIN_PREV_DAYS = 10;

  if (recent7Slice.length < MIN_RECENT_DAYS || prev30Slice.length < MIN_PREV_DAYS) {
    return {
      hasEnoughData: false,
      recent7Avg: recent7Slice.length > 0 ? Number((recent7Slice.reduce((a, p) => a + (p.avg ?? 0), 0) / recent7Slice.length).toFixed(1)) : null,
      recent7Days: recent7Slice.length,
      prev30Avg: prev30Slice.length > 0 ? Number((prev30Slice.reduce((a, p) => a + (p.avg ?? 0), 0) / prev30Slice.length).toFixed(1)) : null,
      prev30Days: prev30Slice.length,
      delta: null,
      direction: null,
    };
  }

  const rAvg = recent7Slice.reduce((a, p) => a + (p.avg ?? 0), 0) / recent7Slice.length;
  const pAvg = prev30Slice.reduce((a, p) => a + (p.avg ?? 0), 0) / prev30Slice.length;
  const delta = Number((rAvg - pAvg).toFixed(1));

  return {
    hasEnoughData: true,
    recent7Avg: Number(rAvg.toFixed(1)),
    recent7Days: recent7Slice.length,
    prev30Avg: Number(pAvg.toFixed(1)),
    prev30Days: prev30Slice.length,
    delta,
    direction: delta > 0.1 ? 'higher' : delta < -0.1 ? 'lower' : 'same',
  };
}

export function computeDailyReport(
  records: HealthRecord[],
  dateKey: string,
  timezone: string,
  preferredSource: Partial<Record<MetricType, string>>,
  flagsCount: number
) {
  const active = records.filter((r) => !r.deleted && getRecordDateKey(r, timezone) === dateKey);

  const stepsRes = filterByPreferredSource(active, 'steps', preferredSource.steps);
  const stepsToday = stepsRes.records.length > 0 ? Math.max(...stepsRes.records.map((r) => r.value)) : null;

  const hrRecords = active.filter((r) => r.metricType === 'heart_rate');
  const hrVals = hrRecords.map((r) => r.value);
  const hrStats =
    hrVals.length > 0
      ? {
          min: Math.min(...hrVals),
          avg: Number((hrVals.reduce((a, b) => a + b, 0) / hrVals.length).toFixed(1)),
          max: Math.max(...hrVals),
          count: hrVals.length,
        }
      : null;

  const sleepRes = filterByPreferredSource(active, 'sleep', preferredSource.sleep);
  const sleepMinutes = sleepRes.records.length > 0 ? sleepRes.records[0].value : null;

  const bpRecords = active.filter((r) => r.metricType === 'blood_pressure');
  const weightRecords = active.filter((r) => r.metricType === 'weight');

  const missing: string[] = [];
  if (stepsToday === null) missing.push('Steps');
  if (hrStats === null) missing.push('Heart rate');
  if (sleepMinutes === null) missing.push('Sleep');

  return {
    dateKey,
    steps: stepsToday,
    heartRate: hrStats,
    sleepMinutes,
    weightKg: weightRecords.length > 0 ? weightRecords[0].value : null,
    bloodPressure:
      bpRecords.length > 0
        ? { systolic: bpRecords[0].systolic ?? bpRecords[0].value, diastolic: bpRecords[0].diastolic ?? 0 }
        : null,
    readingsAdded: active.length,
    flagsCount,
    missing,
  };
}

export function computeWeeklyReport(
  records: HealthRecord[],
  endDateKey: string,
  timezone: string,
  preferredSource: Partial<Record<MetricType, string>>,
  flagsCount: number,
  followUpsDue: Array<{ title: string; date: string }>
) {
  const stepSeries = buildDailySeries(records, 'steps', 14, timezone, preferredSource.steps, endDateKey).points;
  const hrSeries = buildDailySeries(records, 'heart_rate', 14, timezone, preferredSource.heart_rate, endDateKey).points;
  const sleepSeries = buildDailySeries(records, 'sleep', 14, timezone, preferredSource.sleep, endDateKey).points;
  const weightSeries = buildDailySeries(records, 'weight', 14, timezone, preferredSource.weight, endDateKey).points;

  const avgOf = (arr: DailySeriesPoint[], useSum = false) => {
    const valid = arr.map((p) => (useSum ? p.sum : p.avg)).filter((v): v is number => v !== null);
    if (valid.length === 0) return { avg: null, days: 0, best: null, lowest: null };
    const avg = Number((valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(1));
    const withDates = arr
      .map((p) => ({ date: p.date, val: useSum ? p.sum : p.avg }))
      .filter((x): x is { date: string; val: number } => x.val !== null)
      .sort((a, b) => b.val - a.val);
    return {
      avg,
      days: valid.length,
      best: withDates[0] || null,
      lowest: withDates[withDates.length - 1] || null,
    };
  };

  const currSteps = avgOf(stepSeries.slice(7, 14), true);
  const prevSteps = avgOf(stepSeries.slice(0, 7), true);
  const currHr = avgOf(hrSeries.slice(7, 14));
  const prevHr = avgOf(hrSeries.slice(0, 7));
  const currSleep = avgOf(sleepSeries.slice(7, 14));
  const prevSleep = avgOf(sleepSeries.slice(0, 7));
  const currWeight = avgOf(weightSeries.slice(7, 14));
  const prevWeight = avgOf(weightSeries.slice(0, 7));

  const trend = (curr: number | null, prev: number | null) => {
    if (curr === null || prev === null) return null;
    const diff = Number((curr - prev).toFixed(1));
    return { diff, direction: diff > 0.1 ? 'higher' : diff < -0.1 ? 'lower' : 'same' };
  };

  return {
    startDateKey: shiftDateKey(endDateKey, -6),
    endDateKey,
    steps: { ...currSteps, trend: trend(currSteps.avg, prevSteps.avg) },
    heartRate: { ...currHr, trend: trend(currHr.avg, prevHr.avg) },
    sleep: { ...currSleep, trend: trend(currSleep.avg, prevSleep.avg) },
    weight: { ...currWeight, trend: trend(currWeight.avg, prevWeight.avg) },
    flagsCount,
    followUpsDue,
  };
}

export function triggerFileDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function recordsToCsv(records: HealthRecord[]): string {
  const headers = [
    'id',
    'metricType',
    'category',
    'value',
    'systolic',
    'diastolic',
    'unit',
    'startTime',
    'endTime',
    'wakeDate',
    'sourceType',
    'sourceApp',
    'sourceDevice',
    'dataQuality',
    'recordedAt',
  ];
  const esc = (v: unknown) => {
    const s = v === undefined || v === null ? '' : String(v);
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = records.map((r) => headers.map((h) => esc((r as unknown as Record<string, unknown>)[h])).join(','));
  return [headers.join(','), ...rows].join('\n');
}
