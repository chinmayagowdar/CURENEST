import { CanonicalUnit, HealthCategory, MetricType, UnitSystem } from '../types/health';

export const METRIC_META: Record<
  MetricType,
  {
    label: string;
    shortLabel: string;
    category: HealthCategory;
    canonicalUnit: CanonicalUnit;
    min: number;
    max: number;
  }
> = {
  heart_rate: {
    label: 'Heart rate',
    shortLabel: 'HR',
    category: 'heart',
    canonicalUnit: 'bpm',
    min: 25,
    max: 240,
  },
  steps: {
    label: 'Steps',
    shortLabel: 'Steps',
    category: 'activity',
    canonicalUnit: 'steps',
    min: 0,
    max: 120000,
  },
  sleep: {
    label: 'Sleep',
    shortLabel: 'Sleep',
    category: 'sleep',
    canonicalUnit: 'min',
    min: 1,
    max: 1440,
  },
  weight: {
    label: 'Weight',
    shortLabel: 'Weight',
    category: 'body',
    canonicalUnit: 'kg',
    min: 20,
    max: 350,
  },
  blood_pressure: {
    label: 'Blood pressure',
    shortLabel: 'BP',
    category: 'heart',
    canonicalUnit: 'mmHg',
    min: 40,
    max: 300,
  },
};

export function sanitizeIdSegment(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 56) || 'item';
}

/** Deterministic ID built from sourceApp + externalId so the same reading is never saved twice */
export function buildRecordId(sourceApp: string, externalId: string): string {
  const s = sanitizeIdSegment(sourceApp);
  const e = sanitizeIdSegment(externalId);
  return `${s}_${e}`.slice(0, 120);
}

// Weight conversions (canonical: kg)
export function kgToLbs(kg: number): number {
  return Number((kg * 2.20462).toFixed(1));
}
export function lbsToKg(lbs: number): number {
  return Number((lbs / 2.20462).toFixed(2));
}

// Height conversions (canonical: cm)
export function cmToFtIn(cm: number): { feet: number; inches: number } {
  const totalIn = cm / 2.54;
  const feet = Math.floor(totalIn / 12);
  const inches = Math.round(totalIn - feet * 12);
  return inches === 12 ? { feet: feet + 1, inches: 0 } : { feet, inches };
}

export function formatWeight(kg: number, unitSystem: UnitSystem): { value: string; unit: string } {
  if (unitSystem === 'imperial') {
    return { value: kgToLbs(kg).toFixed(1), unit: 'lb' };
  }
  return { value: kg.toFixed(1), unit: 'kg' };
}

export function formatSleepDuration(minutes: number): string {
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h}h ${m.toString().padStart(2, '0')}m`;
}

export function formatLocalDateKey(isoUtc: string, timezone?: string): string {
  try {
    const d = new Date(isoUtc);
    if (Number.isNaN(d.getTime())) return isoUtc.slice(0, 10);
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return fmt.format(d);
  } catch {
    return isoUtc.slice(0, 10);
  }
}

export function formatLocalDateTime(isoUtc: string, timezone?: string): string {
  try {
    const d = new Date(isoUtc);
    if (Number.isNaN(d.getTime())) return isoUtc;
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return isoUtc;
  }
}

export function formatLocalTimeOnly(isoUtc: string, timezone?: string): string {
  try {
    const d = new Date(isoUtc);
    if (Number.isNaN(d.getTime())) return isoUtc;
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return isoUtc;
  }
}

export function formatLocalShortDate(dateKey: string): string {
  try {
    const [y, m, d] = dateKey.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'short',
    }).format(dt);
  } catch {
    return dateKey;
  }
}

export function getTodayKey(timezone?: string): string {
  return formatLocalDateKey(new Date().toISOString(), timezone);
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

export function computeAge(dob?: string): number | null {
  if (!dob) return null;
  const birth = new Date(`${dob}T00:00:00Z`);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const mDiff = now.getUTCMonth() - birth.getUTCMonth();
  if (mDiff < 0 || (mDiff === 0 && now.getUTCDate() < birth.getUTCDate())) {
    age--;
  }
  return age >= 0 && age <= 130 ? age : null;
}

export function computeBMI(heightCm?: number, weightKg?: number): number | null {
  if (!heightCm || !weightKg || heightCm < 50 || heightCm > 280 || weightKg < 10 || weightKg > 400) {
    return null;
  }
  const hm = heightCm / 100;
  return Number((weightKg / (hm * hm)).toFixed(1));
}

export function validateManualReading(input: {
  metricType: MetricType;
  value?: number;
  systolic?: number;
  diastolic?: number;
  startTime: string;
  endTime: string;
}): string | null {
  const start = new Date(input.startTime).getTime();
  const end = new Date(input.endTime).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return 'Choose a valid date and time.';
  if (end < start) return 'End time must be after start time.';
  if (end > Date.now() + 3600000) return 'Reading time cannot be in the future.';

  if (input.metricType === 'blood_pressure') {
    const sys = input.systolic ?? NaN;
    const dia = input.diastolic ?? NaN;
    if (!Number.isFinite(sys) || sys < 50 || sys > 280) {
      return 'Systolic value must be between 50 and 280 mmHg.';
    }
    if (!Number.isFinite(dia) || dia < 30 || dia > 190) {
      return 'Diastolic value must be between 30 and 190 mmHg.';
    }
    if (sys <= dia) {
      return 'Systolic must be higher than diastolic.';
    }
    return null;
  }

  const meta = METRIC_META[input.metricType];
  if (input.value === undefined || !Number.isFinite(input.value)) {
    return `Enter a valid ${meta.label.toLowerCase()} value.`;
  }
  if (input.value < meta.min || input.value > meta.max) {
    return `${meta.label} must be between ${meta.min} and ${meta.max} ${meta.canonicalUnit}.`;
  }
  return null;
}

export function isIsoReadingOld(isoUtc: string, timezone?: string): boolean {
  return formatLocalDateKey(isoUtc, timezone) !== getTodayKey(timezone);
}

export function listTimezones(): string[] {
  const defaults = [
    'Asia/Kolkata',
    'UTC',
    'America/New_York',
    'America/Chicago',
    'America/Denver',
    'America/Los_Angeles',
    'Europe/London',
    'Europe/Berlin',
    'Asia/Singapore',
    'Asia/Tokyo',
    'Australia/Sydney',
  ];
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return Array.from(new Set([local, ...defaults])).filter(Boolean);
}

export function sanitizeSourceLabel(sourceType: string, sourceApp: string): string {
  if (sourceType === 'bluetooth') return 'Bluetooth watch';
  if (sourceType === 'ai_extracted') return 'OCR extracted';
  if (sourceType === 'manual') return 'Manual entry';
  if (sourceType === 'sample') return sourceApp || 'Demo watch';
  return sourceApp || 'Device';
}
