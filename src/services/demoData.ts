import { DemoAdult, HealthRecord } from '../types/health';
import { buildRecordId } from '../lib/units';

function seededRand(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function generate60DaysRecords(
  ownerId: string,
  seed: number,
  cfg: {
    baseHr: number;
    baseSteps: number;
    baseSleepMin: number;
    baseWeight: number;
    baseSys: number;
    baseDia: number;
    sourceApp: string;
    includeSleepStages: boolean;
  }
): HealthRecord[] {
  const rand = seededRand(seed);
  const now = new Date();
  const records: HealthRecord[] = [];

  for (let d = 59; d >= 0; d--) {
    const dayDate = new Date(now.getTime() - d * 86400000);
    const dayKey = dayDate.toISOString().slice(0, 10);

    // Deliberately leave missing days so charts show real gaps (gaps stay as gaps!)
    const skipAll = d === 4 || d === 13 || d === 27 || d === 44;
    if (skipAll) continue;

    // Steps (skip a couple extra days)
    if (d !== 9 && d !== 21) {
      const steps = Math.round(cfg.baseSteps + (rand() - 0.45) * 4200);
      const tEnd = `${dayKey}T19:30:00.000Z`;
      const extId = `steps_${dayKey}`;
      records.push({
        id: buildRecordId(cfg.sourceApp, extId),
        ownerId,
        metricType: 'steps',
        category: 'activity',
        value: Math.max(800, steps),
        unit: 'steps',
        startTime: `${dayKey}T01:00:00.000Z`,
        endTime: tEnd,
        sourceType: 'sample',
        sourceApp: cfg.sourceApp,
        sourceDevice: 'Demo Band',
        externalId: extId,
        recordedAt: tEnd,
        updatedAt: tEnd,
        syncedAt: tEnd,
        dataQuality: 'ok',
        deleted: false,
      });
    }

    // Heart rate (2 readings on most days)
    if (d !== 6 && d !== 18) {
      const morningHr = Math.round(cfg.baseHr + (rand() - 0.5) * 14);
      const eveningHr = Math.round(cfg.baseHr + 6 + (rand() - 0.5) * 16);
      for (const [slot, val, timeStr] of [
        ['am', morningHr, `${dayKey}T03:15:00.000Z`],
        ['pm', eveningHr, `${dayKey}T13:45:00.000Z`],
      ] as const) {
        const extId = `hr_${dayKey}_${slot}`;
        records.push({
          id: buildRecordId(cfg.sourceApp, extId),
          ownerId,
          metricType: 'heart_rate',
          category: 'heart',
          value: val,
          unit: 'bpm',
          startTime: timeStr,
          endTime: timeStr,
          sourceType: 'sample',
          sourceApp: cfg.sourceApp,
          sourceDevice: 'Demo Watch',
          externalId: extId,
          recordedAt: timeStr,
          updatedAt: timeStr,
          syncedAt: timeStr,
          dataQuality: 'ok',
          deleted: false,
        });
      }
    }

    // Sleep crossing midnight (belongs to wakeDate!)
    if (d !== 3 && d !== 15 && d !== 33) {
      const prevDay = new Date(dayDate.getTime() - 86400000).toISOString().slice(0, 10);
      const durationMin = Math.round(cfg.baseSleepMin + (rand() - 0.5) * 90);
      const wakeMinOffset = Math.round(rand() * 45);
      const wakeDateObj = new Date(`${dayKey}T01:15:00.000Z`);
      wakeDateObj.setUTCMinutes(wakeDateObj.getUTCMinutes() + wakeMinOffset);
      const bedDateObj = new Date(wakeDateObj.getTime() - durationMin * 60000);
      const extId = `sleep_${dayKey}`;
      records.push({
        id: buildRecordId(cfg.sourceApp, extId),
        ownerId,
        metricType: 'sleep',
        category: 'sleep',
        value: durationMin,
        unit: 'min',
        startTime: bedDateObj.toISOString(),
        endTime: wakeDateObj.toISOString(),
        wakeDate: dayKey,
        sourceType: 'sample',
        sourceApp: cfg.sourceApp,
        sourceDevice: cfg.includeSleepStages ? 'Demo Sleep Watch' : 'Demo Manual Log',
        externalId: extId,
        recordedAt: wakeDateObj.toISOString(),
        updatedAt: wakeDateObj.toISOString(),
        syncedAt: wakeDateObj.toISOString(),
        dataQuality: 'ok',
        deleted: false,
        sleepStages: cfg.includeSleepStages
          ? {
              deep: Math.round(durationMin * 0.19),
              rem: Math.round(durationMin * 0.22),
              light: Math.round(durationMin * 0.52),
              awake: Math.round(durationMin * 0.07),
            }
          : undefined,
        metadata: { crossedMidnight: bedDateObj.toISOString().slice(0, 10) === prevDay },
      });
    }

    // Weight every 3 days
    if (d % 3 === 0) {
      const weight = Number((cfg.baseWeight + Math.sin(d / 10) * 0.9 + (rand() - 0.5) * 0.6).toFixed(1));
      const tEnd = `${dayKey}T02:00:00.000Z`;
      const extId = `weight_${dayKey}`;
      records.push({
        id: buildRecordId('manual', extId),
        ownerId,
        metricType: 'weight',
        category: 'body',
        value: weight,
        unit: 'kg',
        startTime: tEnd,
        endTime: tEnd,
        sourceType: 'sample',
        sourceApp: 'manual',
        sourceDevice: 'Home Scale',
        externalId: extId,
        recordedAt: tEnd,
        updatedAt: tEnd,
        syncedAt: tEnd,
        dataQuality: 'ok',
        deleted: false,
      });
    }

    // Blood pressure every 2 days
    if (d % 2 === 0 && d !== 8) {
      const sys = Math.round(cfg.baseSys + (rand() - 0.5) * 14);
      const dia = Math.round(cfg.baseDia + (rand() - 0.5) * 9);
      const tEnd = `${dayKey}T04:00:00.000Z`;
      const extId = `bp_${dayKey}`;
      records.push({
        id: buildRecordId('manual', extId),
        ownerId,
        metricType: 'blood_pressure',
        category: 'heart',
        value: sys,
        systolic: sys,
        diastolic: dia,
        unit: 'mmHg',
        startTime: tEnd,
        endTime: tEnd,
        sourceType: 'sample',
        sourceApp: 'manual',
        sourceDevice: 'Upper Arm Cuff',
        externalId: extId,
        recordedAt: tEnd,
        updatedAt: tEnd,
        syncedAt: tEnd,
        dataQuality: 'ok',
        deleted: false,
      });
    }
  }

  return records.sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());
}

/** Generates 3 made-up adult profiles in memory ONLY — never written to Firestore. */
export function buildDemoAdults(): DemoAdult[] {
  const now = new Date().toISOString();
  const nextWeek = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const today = now.slice(0, 10);

  return [
    {
      uid: 'demo-arjun',
      name: 'Arjun Mehta (Demo)',
      email: 'arjun.demo@example.invalid',
      stepGoal: 8500,
      profile: {
        ownerId: 'demo-arjun',
        name: 'Arjun Mehta',
        dob: '1988-05-14',
        gender: 'Male',
        heightCm: 175,
        weightKg: 74.2,
        bloodGroup: 'O+',
        allergies: 'Dust mites (seasonal)',
        conditions: 'None reported',
        surgeries: 'Appendectomy (2012)',
        familyHistory: 'Father: elevated blood pressure',
        currentMedicines: 'Vitamin D3 weekly',
        emergencyContactName: 'Priya Nair',
        emergencyContactPhone: '+91 90000 00001',
        emergencyContactRelation: 'Spouse',
        updatedAt: now,
      },
      records: generate60DaysRecords('demo-arjun', 101, {
        baseHr: 68,
        baseSteps: 7900,
        baseSleepMin: 430,
        baseWeight: 74.2,
        baseSys: 121,
        baseDia: 79,
        sourceApp: 'demo_watch_a',
        includeSleepStages: true,
      }),
      medicalRecords: [
        {
          id: 'demo-mr-1',
          ownerId: 'demo-arjun',
          type: 'lab_report',
          title: 'Annual Routine Blood Panel (Demo)',
          date: new Date(Date.now() - 25 * 86400000).toISOString().slice(0, 10),
          doctor: 'Dr. Kavita Rao',
          hospital: 'City Care Diagnostics',
          notes: 'Demo record showing annual lab tracking with follow-up reminder.',
          tags: ['annual', 'blood'],
          followUpDate: nextWeek,
          sourceType: 'manual',
          versions: [],
          deleted: false,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'demo-mr-2',
          ownerId: 'demo-arjun',
          type: 'vaccination',
          title: 'Seasonal Flu Vaccine (Demo)',
          date: new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10),
          doctor: 'Dr. S. Kulkarni',
          hospital: 'Neighborhood Clinic',
          notes: 'Logged for personal immunization history.',
          tags: ['vaccine'],
          sourceType: 'manual',
          versions: [],
          deleted: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      medications: [
        {
          id: 'demo-med-1',
          ownerId: 'demo-arjun',
          name: 'Cholecalciferol (Vitamin D3)',
          strength: '60,000 IU',
          dose: '1 capsule as written by doctor',
          times: ['09:00'],
          startDate: new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10),
          notes: 'Demo entry only.',
          sourceType: 'manual',
          createdAt: now,
          updatedAt: now,
        },
      ],
      medicationLogs: [
        {
          id: 'demo-ml-1',
          ownerId: 'demo-arjun',
          medicationId: 'demo-med-1',
          medicationName: 'Cholecalciferol (Vitamin D3)',
          scheduledDate: today,
          scheduledTime: '09:00',
          status: 'taken',
          recordedAt: now,
        },
      ],
      alertRules: [],
      alerts: [],
      flags: [
        {
          id: 'demo-flag-1',
          ownerId: 'demo-arjun',
          flagKey: 'demo_missing_4',
          category: 'system',
          type: 'missing_data',
          message: 'No readings recorded 4 days ago (gap preserved in charts).',
          date: new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10),
          createdAt: now,
        },
      ],
      auditLog: [
        {
          id: 'demo-aud-1',
          ownerId: 'demo-arjun',
          action: 'demo_mode',
          detail: 'Demo mode active. Data is generated in memory and never saved to Firestore.',
          timestamp: now,
        },
      ],
      deviceHistory: [],
    },
    {
      uid: 'demo-priya',
      name: 'Priya Nair (Demo)',
      email: 'priya.demo@example.invalid',
      stepGoal: 9500,
      profile: {
        ownerId: 'demo-priya',
        name: 'Priya Nair',
        dob: '1991-09-22',
        gender: 'Female',
        heightCm: 163,
        weightKg: 60.4,
        bloodGroup: 'A+',
        allergies: 'None reported',
        conditions: 'None reported',
        surgeries: '',
        familyHistory: '',
        currentMedicines: 'Multivitamin daily',
        emergencyContactName: 'Arjun Mehta',
        emergencyContactPhone: '+91 90000 00002',
        emergencyContactRelation: 'Spouse',
        updatedAt: now,
      },
      records: generate60DaysRecords('demo-priya', 202, {
        baseHr: 72,
        baseSteps: 9100,
        baseSleepMin: 455,
        baseWeight: 60.4,
        baseSys: 114,
        baseDia: 74,
        sourceApp: 'demo_watch_b',
        includeSleepStages: false,
      }),
      medicalRecords: [
        {
          id: 'demo-mr-3',
          ownerId: 'demo-priya',
          type: 'visit',
          title: 'Dental Checkup (Demo)',
          date: new Date(Date.now() - 18 * 86400000).toISOString().slice(0, 10),
          doctor: 'Dr. Ananya Sen',
          hospital: 'BrightSmile Clinic',
          notes: 'Routine cleaning logged.',
          tags: ['dental', 'visit'],
          sourceType: 'manual',
          versions: [],
          deleted: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      medications: [],
      medicationLogs: [],
      alertRules: [],
      alerts: [],
      flags: [],
      auditLog: [],
      deviceHistory: [],
    },
    {
      uid: 'demo-rajesh',
      name: 'Rajesh Kapoor (Demo)',
      email: 'rajesh.demo@example.invalid',
      stepGoal: 6000,
      profile: {
        ownerId: 'demo-rajesh',
        name: 'Rajesh Kapoor',
        dob: '1960-02-08',
        gender: 'Male',
        heightCm: 170,
        weightKg: 78.6,
        bloodGroup: 'B+',
        allergies: 'Penicillin (reported)',
        conditions: 'Tracking blood pressure logs',
        surgeries: 'Knee arthroscopy (2018)',
        familyHistory: '',
        currentMedicines: 'Logged with physician',
        emergencyContactName: 'Arjun Mehta',
        emergencyContactPhone: '+91 90000 00003',
        emergencyContactRelation: 'Family',
        updatedAt: now,
      },
      records: generate60DaysRecords('demo-rajesh', 303, {
        baseHr: 74,
        baseSteps: 5200,
        baseSleepMin: 395,
        baseWeight: 78.6,
        baseSys: 132,
        baseDia: 84,
        sourceApp: 'manual',
        includeSleepStages: false,
      }),
      medicalRecords: [
        {
          id: 'demo-mr-4',
          ownerId: 'demo-rajesh',
          type: 'prescription',
          title: 'Follow-up Prescription (Demo)',
          date: new Date(Date.now() - 12 * 86400000).toISOString().slice(0, 10),
          doctor: 'Dr. M. Verma',
          hospital: 'Metro Health Clinic',
          notes: 'Demo prescription record.',
          tags: ['prescription'],
          followUpDate: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
          sourceType: 'manual',
          versions: [],
          deleted: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      medications: [],
      medicationLogs: [],
      alertRules: [],
      alerts: [],
      flags: [],
      auditLog: [],
      deviceHistory: [],
    },
  ];
}
