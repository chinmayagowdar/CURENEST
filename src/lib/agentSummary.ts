import {
  HealthRecord,
  MedicalDocument,
  Medication,
  MemberSettings,
  PrivateProfile,
  ViewerCategories,
} from '../types/health';
import {
  computeWeeklyReport,
  getRecordDateKey,
} from './analytics';
import {
  computeAge,
  computeBMI,
  formatSleepDuration,
  getTodayKey,
  shiftDateKey,
} from './units';

export interface ProfileChecklistItem {
  key:
    | 'age'
    | 'height'
    | 'weight'
    | 'sleep'
    | 'activity'
    | 'meals'
    | 'water'
    | 'stress'
    | 'workStudyRoutine'
    | 'conditions'
    | 'medicines'
    | 'allergies'
    | 'symptoms';
  label: string;
  filled: boolean;
  valueSummary: string | null;
}

export interface AgentSummaryResult {
  generatedForDate: string;
  timezone: string;
  profileChecklist: ProfileChecklistItem[];
  filledProfileCount: number;
  missingProfileFields: string[];
  hasSufficientData: boolean;
  dataSources: {
    googleFitCount: number;
    googleFitDateRange: string | null;
    manualAndDeviceCount: number;
    manualAndDeviceDateRange: string | null;
    medicalRecordsCount: number;
    medicationsCount: number;
  };
  metrics: {
    steps: {
      googleFit7dAvg: number | null;
      googleFitPrev7dAvg: number | null;
      googleFit7dChange: number | null;
      googleFit30dAvg: number | null;
      googleFitDays30d: number;
      other7dAvg: number | null;
      otherDays30d: number;
      preferred7dAvg: number | null;
      preferredDays7d: number;
    };
    sleep: {
      last7AvgMin: number | null;
      last7Nights: number;
      prev7AvgMin: number | null;
      changeMin: number | null;
      last30AvgMin: number | null;
      last30Nights: number;
      shortSleepNights30d: Array<{ date: string; minutes: number; sourceApp: string }>;
      recentNights: Array<{ date: string; minutes: number; sourceApp: string }>;
    };
    heartRate: {
      last7Avg: number | null;
      last7Min: number | null;
      last7Max: number | null;
      last7Days: number;
      prev7Avg: number | null;
      changeBpm: number | null;
      last30Avg: number | null;
      last30Days: number;
      latest: { value: number; date: string; sourceApp: string } | null;
    };
    weight: {
      latest: { valueKg: number; date: string; sourceApp: string } | null;
      change30dKg: number | null;
      count30d: number;
    };
    bloodPressure: {
      latest: { systolic: number; diastolic: number; date: string; sourceApp: string } | null;
      avg30d: { systolic: number; diastolic: number; count: number } | null;
    };
  };
  promptSummaryText: string;
  dataPointsUsed: string[];
}

export function scrubPersonalIdentifiers(raw: string, personName?: string): string {
  let out = raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/\+?\d[\d\s\-()]{7,}\d/g, '[redacted-phone]');

  if (personName) {
    const tokens = personName
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3);
    for (const token of tokens) {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), '[member]');
    }
  }
  return out.trim();
}

function dateSpanLabel(records: HealthRecord[], timezone: string): string | null {
  if (records.length === 0) return null;
  const dates = records.map((r) => getRecordDateKey(r, timezone)).sort();
  return dates[0] === dates[dates.length - 1] ? dates[0] : `${dates[0]} to ${dates[dates.length - 1]}`;
}

function average(nums: number[]): number | null {
  if (nums.length === 0) return null;
  return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(1));
}

export function buildHealthAgentContext(params: {
  profile: PrivateProfile | null;
  records: HealthRecord[];
  medicalRecords: MedicalDocument[];
  medications: Medication[];
  settings: MemberSettings;
  allowedCategories: ViewerCategories;
  isOwnerOrDemo: boolean;
  referenceDateKey?: string;
}): AgentSummaryResult {
  const { profile, records, medicalRecords, medications, settings, allowedCategories, isOwnerOrDemo } = params;
  const tz = settings.timezone || 'UTC';
  const today = params.referenceDateKey || getTodayKey(tz);
  const start7d = shiftDateKey(today, -6);
  const startPrev7d = shiftDateKey(today, -13);
  const endPrev7d = shiftDateKey(today, -7);
  const start30d = shiftDateKey(today, -29);

  const personName = profile?.name;
  const scrub = (s?: string) => (s && s.trim() ? scrubPersonalIdentifiers(s, personName) : null);

  // 1. Profile checklist (13 items)
  const resolvedAge =
    typeof profile?.ageYears === 'number' && Number.isFinite(profile.ageYears)
      ? Math.round(profile.ageYears)
      : computeAge(profile?.dob);
  const heightCm = typeof profile?.heightCm === 'number' ? profile.heightCm : undefined;
  const weightKg = typeof profile?.weightKg === 'number' ? profile.weightKg : undefined;
  const bmi = computeBMI(heightCm, weightKg);

  const profileChecklist: ProfileChecklistItem[] = isOwnerOrDemo
    ? [
        { key: 'age', label: 'Age', filled: resolvedAge !== null, valueSummary: resolvedAge !== null ? `${resolvedAge} years` : null },
        { key: 'height', label: 'Height', filled: typeof heightCm === 'number', valueSummary: typeof heightCm === 'number' ? `${heightCm} cm` : null },
        { key: 'weight', label: 'Weight', filled: typeof weightKg === 'number', valueSummary: typeof weightKg === 'number' ? `${weightKg} kg${bmi ? ` (BMI ${bmi})` : ''}` : null },
        { key: 'sleep', label: 'Sleep routine', filled: Boolean(scrub(profile?.sleepRoutine)), valueSummary: scrub(profile?.sleepRoutine) },
        { key: 'activity', label: 'Activity routine', filled: Boolean(scrub(profile?.activityRoutine)), valueSummary: scrub(profile?.activityRoutine) },
        { key: 'meals', label: 'Meals routine', filled: Boolean(scrub(profile?.mealsRoutine)), valueSummary: scrub(profile?.mealsRoutine) },
        { key: 'water', label: 'Water intake', filled: Boolean(scrub(profile?.waterIntake)), valueSummary: scrub(profile?.waterIntake) },
        { key: 'stress', label: 'Stress level', filled: Boolean(scrub(profile?.stressLevel)), valueSummary: scrub(profile?.stressLevel) },
        { key: 'workStudyRoutine', label: 'Work / study routine', filled: Boolean(scrub(profile?.workStudyRoutine)), valueSummary: scrub(profile?.workStudyRoutine) },
        { key: 'conditions', label: 'Known conditions', filled: Boolean(scrub(profile?.conditions)), valueSummary: scrub(profile?.conditions) },
        { key: 'medicines', label: 'Medicines', filled: Boolean(scrub(profile?.currentMedicines)), valueSummary: scrub(profile?.currentMedicines) },
        { key: 'allergies', label: 'Allergies', filled: Boolean(scrub(profile?.allergies)), valueSummary: scrub(profile?.allergies) },
        { key: 'symptoms', label: 'Current symptoms', filled: Boolean(scrub(profile?.currentSymptoms)), valueSummary: scrub(profile?.currentSymptoms) },
      ]
    : [];

  const missingProfileFields = profileChecklist.filter((item) => !item.filled).map((item) => item.label);
  const filledProfileCount = profileChecklist.filter((item) => item.filled).length;

  // 2. Active records scoped by category & date window (30d)
  const activeRecords = records.filter((r) => {
    if (r.deleted || r.dataQuality === 'duplicate_ignored') return false;
    if (r.category === 'activity' && !allowedCategories.activity) return false;
    if (r.category === 'heart' && !allowedCategories.heart) return false;
    if (r.category === 'sleep' && !allowedCategories.sleep) return false;
    if (r.category === 'body' && !allowedCategories.body) return false;
    const dk = getRecordDateKey(r, tz);
    return dk >= start30d && dk <= today;
  });

  const gfitRecords = activeRecords.filter((r) => r.sourceApp === 'Google Fit');
  const nonGfitRecords = activeRecords.filter((r) => r.sourceApp !== 'Google Fit');

  // Helper to group daily sums/avgs for a metric & predicate
  const dailyStepsMap = (recs: HealthRecord[]) => {
    const byDay = new Map<string, number>();
    for (const r of recs) {
      const dk = getRecordDateKey(r, tz);
      const prev = byDay.get(dk) ?? 0;
      byDay.set(dk, Math.max(prev, r.value));
    }
    return byDay;
  };

  // Steps (Google Fit kept separate from manual/other sources!)
  const gfitSteps = gfitRecords.filter((r) => r.metricType === 'steps');
  const otherSteps = nonGfitRecords.filter((r) => r.metricType === 'steps');
  const gfitDailySteps = dailyStepsMap(gfitSteps);
  const otherDailySteps = dailyStepsMap(otherSteps);

  const gfit7dVals = Array.from(gfitDailySteps.entries())
    .filter(([dk]) => dk >= start7d && dk <= today)
    .map(([, v]) => v);
  const gfitPrev7dVals = Array.from(gfitDailySteps.entries())
    .filter(([dk]) => dk >= startPrev7d && dk <= endPrev7d)
    .map(([, v]) => v);
  const gfit30dVals = Array.from(gfitDailySteps.values());
  const other7dVals = Array.from(otherDailySteps.entries())
    .filter(([dk]) => dk >= start7d && dk <= today)
    .map(([, v]) => v);

  const gfit7Avg = average(gfit7dVals);
  const gfitPrev7Avg = average(gfitPrev7dVals);
  const gfit7Change =
    gfit7Avg !== null && gfitPrev7Avg !== null ? Math.round(gfit7Avg - gfitPrev7Avg) : null;

  const weekly = computeWeeklyReport(activeRecords, today, tz, settings.preferredSource, 0, []);

  // Sleep (by wakeDate)
  const sleepRecords = activeRecords
    .filter((r) => r.metricType === 'sleep')
    .sort((a, b) => getRecordDateKey(b, tz).localeCompare(getRecordDateKey(a, tz)));

  // Deduplicate by date keeping preferred source if set, else Google Fit / latest
  const sleepByDay = new Map<string, { date: string; minutes: number; sourceApp: string }>();
  const prefSleepSource = settings.preferredSource?.sleep;
  for (const r of sleepRecords) {
    const dk = getRecordDateKey(r, tz);
    const existing = sleepByDay.get(dk);
    if (!existing) {
      sleepByDay.set(dk, { date: dk, minutes: Math.round(r.value), sourceApp: r.sourceApp });
    } else if (prefSleepSource && prefSleepSource !== 'auto' && r.sourceApp === prefSleepSource && existing.sourceApp !== prefSleepSource) {
      sleepByDay.set(dk, { date: dk, minutes: Math.round(r.value), sourceApp: r.sourceApp });
    }
  }
  const allSleepDays = Array.from(sleepByDay.values()).sort((a, b) => b.date.localeCompare(a.date));
  const sleep7d = allSleepDays.filter((s) => s.date >= start7d && s.date <= today);
  const sleepPrev7d = allSleepDays.filter((s) => s.date >= startPrev7d && s.date <= endPrev7d);
  const last7AvgMin = average(sleep7d.map((s) => s.minutes));
  const prev7AvgMin = average(sleepPrev7d.map((s) => s.minutes));
  const changeMin =
    last7AvgMin !== null && prev7AvgMin !== null ? Math.round(last7AvgMin - prev7AvgMin) : null;
  const last30AvgMin = average(allSleepDays.map((s) => s.minutes));
  const shortSleepNights30d = allSleepDays.filter((s) => s.minutes < 360);

  // Heart rate
  const hrRecords = activeRecords
    .filter((r) => r.metricType === 'heart_rate')
    .sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());
  const hr7d = hrRecords.filter((r) => {
    const dk = getRecordDateKey(r, tz);
    return dk >= start7d && dk <= today;
  });
  const hrPrev7d = hrRecords.filter((r) => {
    const dk = getRecordDateKey(r, tz);
    return dk >= startPrev7d && dk <= endPrev7d;
  });
  const hr7Vals = hr7d.map((r) => r.value);
  const hr7Avg = average(hr7Vals);
  const hrPrev7Avg = average(hrPrev7d.map((r) => r.value));
  const hrChange = hr7Avg !== null && hrPrev7Avg !== null ? Number((hr7Avg - hrPrev7Avg).toFixed(1)) : null;

  // Weight
  const weightRecords = activeRecords
    .filter((r) => r.metricType === 'weight')
    .sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());
  const latestWeight = weightRecords[0]
    ? {
        valueKg: Number(weightRecords[0].value.toFixed(1)),
        date: getRecordDateKey(weightRecords[0], tz),
        sourceApp: weightRecords[0].sourceApp,
      }
    : null;
  const earliestWeight = weightRecords.length > 1 ? weightRecords[weightRecords.length - 1] : null;
  const change30dKg =
    latestWeight && earliestWeight
      ? Number((latestWeight.valueKg - earliestWeight.value).toFixed(1))
      : null;

  // Blood pressure
  const bpRecords = activeRecords
    .filter((r) => r.metricType === 'blood_pressure')
    .sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());
  const latestBp = bpRecords[0]
    ? {
        systolic: Math.round(bpRecords[0].systolic ?? bpRecords[0].value),
        diastolic: Math.round(bpRecords[0].diastolic ?? 0),
        date: getRecordDateKey(bpRecords[0], tz),
        sourceApp: bpRecords[0].sourceApp,
      }
    : null;
  const avg30dBp =
    bpRecords.length > 0
      ? {
          systolic: Math.round(bpRecords.reduce((a, r) => a + (r.systolic ?? r.value), 0) / bpRecords.length),
          diastolic: Math.round(bpRecords.reduce((a, r) => a + (r.diastolic ?? 0), 0) / bpRecords.length),
          count: bpRecords.length,
        }
      : null;

  // 3. Medical records (active only, scrubbed of PII)
  const activeMedDocs =
    allowedCategories.medical_records || isOwnerOrDemo
      ? medicalRecords
          .filter((m) => !m.deleted)
          .sort((a, b) => b.date.localeCompare(a.date))
          .slice(0, 10)
      : [];

  const activeMeds = isOwnerOrDemo
    ? medications.filter((m) => !m.endDate || m.endDate >= today).slice(0, 15)
    : [];

  // 4. Build strictly PII-free prompt summary text
  const lines: string[] = [];
  const dataPointsUsed: string[] = [];

  lines.push(`Reference date (user timezone ${tz}): ${today}`);
  if (isOwnerOrDemo) {
    lines.push(`Health Profile (${filledProfileCount}/13 items provided; NO name/email sent):`);
    for (const item of profileChecklist) {
      lines.push(`- ${item.label}: ${item.valueSummary || 'Missing'}`);
    }
    if (filledProfileCount > 0) {
      dataPointsUsed.push(`Health Profile (${filledProfileCount}/13 fields)`);
    }
  } else {
    lines.push('Viewing shared family member categories only (private profile hidden).');
  }

  lines.push('');
  lines.push('Calculated Activity & Vitals (last 30 days, computed in code):');

  if (allowedCategories.activity) {
    if (gfit7Avg !== null || gfit30dVals.length > 0) {
      lines.push(
        `- Google Fit Steps: 7d avg ${gfit7Avg !== null ? Math.round(gfit7Avg) : 'No data'} steps/day (${gfit7dVals.length}d); 30d avg ${gfit30dVals.length > 0 ? Math.round(average(gfit30dVals)!) : 'No data'} steps/day (${gfitDailySteps.size}d)${gfit7Change !== null ? `; change vs prior 7d: ${gfit7Change >= 0 ? '+' : ''}${gfit7Change} steps/day` : ''}.`
      );
      dataPointsUsed.push(`Google Fit steps (${gfitDailySteps.size} days, ${dateSpanLabel(gfitSteps, tz)})`);
    }
    if (otherDailySteps.size > 0) {
      lines.push(
        `- Manual/Other Steps (separate source): 7d avg ${other7dVals.length > 0 ? Math.round(average(other7dVals)!) : 'No data'} steps/day across ${otherDailySteps.size}d (${dateSpanLabel(otherSteps, tz)}).`
      );
      dataPointsUsed.push(`Manual/other steps (${otherDailySteps.size} days)`);
    }
    if (gfitDailySteps.size === 0 && otherDailySteps.size === 0) {
      lines.push('- Steps: No saved step readings in the last 30 days.');
    }
  }

  if (allowedCategories.sleep) {
    if (allSleepDays.length > 0) {
      const recentList = sleep7d
        .slice(0, 7)
        .map((n) => `${n.date}: ${formatSleepDuration(n.minutes)} (${n.sourceApp})`)
        .join('; ');
      const shortList = shortSleepNights30d
        .slice(0, 8)
        .map((n) => `${n.date}: ${formatSleepDuration(n.minutes)}`)
        .join('; ');
      lines.push(
        `- Sleep (wake-date): last 7 nights avg ${last7AvgMin !== null ? formatSleepDuration(last7AvgMin) : 'No data'} (${sleep7d.length} nights); 30d avg ${last30AvgMin !== null ? formatSleepDuration(last30AvgMin) : 'No data'} (${allSleepDays.length} nights)${changeMin !== null ? `; change vs prior 7 nights: ${changeMin >= 0 ? '+' : ''}${changeMin} min` : ''}.`
      );
      if (recentList) lines.push(`  Recent nights: ${recentList}`);
      if (shortSleepNights30d.length > 0) {
        lines.push(`  Short sleep nights (<6h) in 30d (${shortSleepNights30d.length}): ${shortList}`);
      }
      dataPointsUsed.push(`Sleep (${allSleepDays.length} nights, ${allSleepDays[allSleepDays.length - 1].date} to ${allSleepDays[0].date})`);
    } else {
      lines.push('- Sleep: No saved sleep sessions in the last 30 days.');
    }
  }

  if (allowedCategories.heart) {
    if (hrRecords.length > 0) {
      const hr7Days = new Set(hr7d.map((r) => getRecordDateKey(r, tz))).size;
      const hr30Days = new Set(hrRecords.map((r) => getRecordDateKey(r, tz))).size;
      lines.push(
        `- Heart rate: last 7d avg ${hr7Avg ?? 'No data'} bpm (min ${hr7Vals.length ? Math.min(...hr7Vals) : '-'}, max ${hr7Vals.length ? Math.max(...hr7Vals) : '-'} across ${hr7Days}d)${hrChange !== null ? `; change vs prior 7d: ${hrChange >= 0 ? '+' : ''}${hrChange} bpm` : ''}; 30d avg ${average(hrRecords.map((r) => r.value)) ?? 'No data'} bpm (${hr30Days}d). Latest: ${hrRecords[0].value} bpm on ${getRecordDateKey(hrRecords[0], tz)} (${hrRecords[0].sourceApp}).`
      );
      dataPointsUsed.push(`Heart rate (${hrRecords.length} readings, ${dateSpanLabel(hrRecords, tz)})`);
    } else {
      lines.push('- Heart rate: No saved heart rate readings in the last 30 days.');
    }

    if (latestBp) {
      lines.push(
        `- Blood pressure: latest ${latestBp.systolic}/${latestBp.diastolic} mmHg on ${latestBp.date} (${latestBp.sourceApp}); 30d avg ${avg30dBp?.systolic}/${avg30dBp?.diastolic} mmHg (${avg30dBp?.count} readings).`
      );
      dataPointsUsed.push(`Blood pressure (${bpRecords.length} readings)`);
    } else {
      lines.push('- Blood pressure: No saved BP readings in the last 30 days.');
    }
  }

  if (allowedCategories.body) {
    if (latestWeight) {
      lines.push(
        `- Weight: latest ${latestWeight.valueKg} kg on ${latestWeight.date} (${latestWeight.sourceApp})${change30dKg !== null ? `; 30d change: ${change30dKg >= 0 ? '+' : ''}${change30dKg} kg` : ''}.`
      );
      dataPointsUsed.push(`Weight (${weightRecords.length} readings)`);
    } else {
      lines.push('- Weight readings: No saved weight records in the last 30 days.');
    }
  }

  if (activeMeds.length > 0) {
    lines.push('');
    lines.push('Active logged medications (from Medications tracker):');
    for (const m of activeMeds) {
      lines.push(`- ${m.name}${m.strength ? ` (${m.strength})` : ''}: ${m.dose}`);
    }
    dataPointsUsed.push(`Medications list (${activeMeds.length})`);
  }

  if (activeMedDocs.length > 0) {
    lines.push('');
    lines.push('Saved Medical Records (anonymized, names/contacts stripped):');
    for (const doc of activeMedDocs) {
      const notesClean = scrub(doc.notes);
      const tests = doc.extractedData?.tests?.slice(0, 8) || [];
      const testStr =
        tests.length > 0
          ? ` | Extracted tests: ${tests.map((t) => `${t.name}: ${t.value} ${t.unit}${t.referenceRange ? ` (ref ${t.referenceRange})` : ''}`).join(', ')}`
          : '';
      lines.push(`- [${doc.date}] (${doc.type}) ${scrub(doc.title) || doc.type}${notesClean ? `: ${notesClean.slice(0, 220)}` : ''}${testStr}`);
    }
    dataPointsUsed.push(`Medical records (${activeMedDocs.length})`);
  }

  const hasSufficientData =
    filledProfileCount >= 3 ||
    activeRecords.length > 0 ||
    activeMedDocs.length > 0;

  return {
    generatedForDate: today,
    timezone: tz,
    profileChecklist,
    filledProfileCount,
    missingProfileFields,
    hasSufficientData,
    dataSources: {
      googleFitCount: gfitRecords.length,
      googleFitDateRange: dateSpanLabel(gfitSteps.length ? gfitRecords : gfitRecords, tz),
      manualAndDeviceCount: nonGfitRecords.length,
      manualAndDeviceDateRange: dateSpanLabel(nonGfitRecords, tz),
      medicalRecordsCount: activeMedDocs.length,
      medicationsCount: activeMeds.length,
    },
    metrics: {
      steps: {
        googleFit7dAvg: gfit7Avg !== null ? Math.round(gfit7Avg) : null,
        googleFitPrev7dAvg: gfitPrev7Avg !== null ? Math.round(gfitPrev7Avg) : null,
        googleFit7dChange: gfit7Change,
        googleFit30dAvg: gfit30dVals.length > 0 ? Math.round(average(gfit30dVals)!) : null,
        googleFitDays30d: gfitDailySteps.size,
        other7dAvg: other7dVals.length > 0 ? Math.round(average(other7dVals)!) : null,
        otherDays30d: otherDailySteps.size,
        preferred7dAvg: weekly.steps.avg !== null ? Math.round(weekly.steps.avg) : null,
        preferredDays7d: weekly.steps.days,
      },
      sleep: {
        last7AvgMin: last7AvgMin !== null ? Math.round(last7AvgMin) : null,
        last7Nights: sleep7d.length,
        prev7AvgMin: prev7AvgMin !== null ? Math.round(prev7AvgMin) : null,
        changeMin,
        last30AvgMin: last30AvgMin !== null ? Math.round(last30AvgMin) : null,
        last30Nights: allSleepDays.length,
        shortSleepNights30d,
        recentNights: allSleepDays.slice(0, 7),
      },
      heartRate: {
        last7Avg: hr7Avg,
        last7Min: hr7Vals.length ? Math.min(...hr7Vals) : null,
        last7Max: hr7Vals.length ? Math.max(...hr7Vals) : null,
        last7Days: new Set(hr7d.map((r) => getRecordDateKey(r, tz))).size,
        prev7Avg: hrPrev7Avg,
        changeBpm: hrChange,
        last30Avg: average(hrRecords.map((r) => r.value)),
        last30Days: new Set(hrRecords.map((r) => getRecordDateKey(r, tz))).size,
        latest: hrRecords[0]
          ? {
              value: hrRecords[0].value,
              date: getRecordDateKey(hrRecords[0], tz),
              sourceApp: hrRecords[0].sourceApp,
            }
          : null,
      },
      weight: {
        latest: latestWeight,
        change30dKg,
        count30d: weightRecords.length,
      },
      bloodPressure: {
        latest: latestBp,
        avg30d: avg30dBp,
      },
    },
    promptSummaryText: lines.join('\n'),
    dataPointsUsed,
  };
}
