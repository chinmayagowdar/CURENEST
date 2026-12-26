import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  ActiveMemberContext,
  AlertEvent,
  AlertRule,
  AuditLogEntry,
  DemoAdult,
  DeviceHistoryEntry,
  EngineStatusDoc,
  FamilyInvite,
  HealthFlag,
  HealthRecord,
  MedicalDocument,
  Medication,
  MedicationLog,
  MemberDoc,
  MemberSettings,
  MetricType,
  NavPage,
  PrivateProfile,
  ReportDoc,
  ViewerCategories,
  WhatsappPref,
} from './types/health';
import {
  auth,
  deleteCurrentAuthUser,
  getIdTokenOrNull,
  isPasswordOnlyUser,
  reauthenticateCurrentUser,
  reloadCurrentUser,
  signOutUser,
  testConnection,
} from './services/firebase';
import {
  acceptFamilyInvite,
  acknowledgeAlert,
  addDeviceHistory,
  createFamilyInvite,
  defaultSettings,
  deleteAlertRule,
  deleteAllUserFirestoreData,
  deleteHealthRecord,
  deleteMedication,
  deleteWhatsappPref,
  ensureMemberInitialized,
  getEngineStatus,
  getPrivateProfile,
  listAlertRules,
  listAlerts,
  listAuditLog,
  listDeviceHistory,
  listFlags,
  listHealthRecords,
  listIncomingInvites,
  listMedicalRecords,
  listMedicationLogs,
  listMedications,
  listMembersSharedWithMe,
  listReports,
  listSentInvites,
  listWhatsappPrefs,
  logMedicationDose,
  permanentlyDeleteMedicalRecord,
  persistEngineResults,
  removeViewerAccess,
  revokeInvite,
  saveAlertRule,
  saveHealthRecord,
  saveHealthRecordsBatch,
  saveMedicalRecord,
  saveMedication,
  savePrivateProfile,
  saveReport,
  saveSettings,
  saveWhatsappPref,
  softDeleteOrRestoreMedicalRecord,
  upsertViewerPermissions,
} from './services/firestoreService';
import { buildDemoAdults } from './services/demoData';
import { buildRecordId, getTodayKey } from './lib/units';
import { Layout } from './components/Layout';
import { ReadingModal } from './components/ReadingModal';
import { EmailVerificationGate, SignInPage } from './pages/SignInPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProfilePage } from './pages/ProfilePage';
import { VitalsPage } from './pages/VitalsPage';
import { ActivitySleepPage } from './pages/ActivitySleepPage';
import { ReportsPage } from './pages/ReportsPage';
import { MedicalRecordsPage } from './pages/MedicalRecordsPage';
import { MedicationsPage } from './pages/MedicationsPage';
import { AssistantPage } from './pages/AssistantPage';
import { FamilyPage } from './pages/FamilyPage';
import { DevicesPage } from './pages/DevicesPage';
import { AlertsPage } from './pages/AlertsPage';
import { SettingsPage } from './pages/SettingsPage';

const ALL_TRUE_CATS: ViewerCategories = {
  activity: true,
  heart: true,
  sleep: true,
  body: true,
  medical_records: true,
  alerts: true,
};

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [emailVerifiedFlag, setEmailVerifiedFlag] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [demoAdults, setDemoAdults] = useState<DemoAdult[]>([]);
  const [demoSettings, setDemoSettings] = useState<MemberSettings>(() => defaultSettings('demo-user'));

  const [activePage, setActivePage] = useState<NavPage>('overview');
  const [selectedUid, setSelectedUid] = useState<string>('');
  const [loadingData, setLoadingData] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [engineRunning, setEngineRunning] = useState(false);

  // Real Firestore state
  const [selfMember, setSelfMember] = useState<MemberDoc | null>(null);
  const [sharedMembers, setSharedMembers] = useState<MemberDoc[]>([]);
  const [settings, setSettings] = useState<MemberSettings>(() => defaultSettings('anon'));
  const [profile, setProfile] = useState<PrivateProfile | null>(null);
  const [records, setRecords] = useState<HealthRecord[]>([]);
  const [medicalRecords, setMedicalRecords] = useState<MedicalDocument[]>([]);
  const [medications, setMedications] = useState<Medication[]>([]);
  const [medLogs, setMedLogs] = useState<MedicationLog[]>([]);
  const [alertRules, setAlertRules] = useState<AlertRule[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [flags, setFlags] = useState<HealthFlag[]>([]);
  const [savedReports, setSavedReports] = useState<ReportDoc[]>([]);
  const [engineStatus, setEngineStatus] = useState<EngineStatusDoc | null>(null);
  const [sentInvites, setSentInvites] = useState<FamilyInvite[]>([]);
  const [incomingInvites, setIncomingInvites] = useState<FamilyInvite[]>([]);
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>([]);
  const [deviceHistory, setDeviceHistory] = useState<DeviceHistoryEntry[]>([]);
  const [whatsappPrefs, setWhatsappPrefs] = useState<WhatsappPref[]>([]);

  // Modal state
  const [readingModalOpen, setReadingModalOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<HealthRecord | null>(null);
  const [defaultMetric, setDefaultMetric] = useState<MetricType>('heart_rate');

  // Active settings (demo vs real)
  const effectiveSettings = demoMode ? demoSettings : settings;

  // Apply light/dark/system theme to <html>
  const darkMode = useMemo(() => {
    if (effectiveSettings.theme === 'dark') return true;
    if (effectiveSettings.theme === 'light') return false;
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  }, [effectiveSettings.theme]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  // Boot Firebase connection check + auth listener
  useEffect(() => {
    testConnection();
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      setEmailVerifiedFlag(Boolean(u?.emailVerified));
      setAuthReady(true);
      if (u) {
        setDemoMode(false);
        setSelectedUid(u.uid);
      }
    });
    return unsub;
  }, []);

  // Enter / exit demo mode (strictly in-memory)
  const enterDemo = useCallback(() => {
    const adults = buildDemoAdults();
    setDemoAdults(adults);
    setDemoSettings(defaultSettings('demo-user'));
    setSelectedUid(adults[0].uid);
    setDemoMode(true);
    setGlobalError(null);
    setActivePage('overview');
  }, []);

  const exitDemo = useCallback(() => {
    setDemoMode(false);
    setDemoAdults([]);
    if (user) {
      setSelectedUid(user.uid);
    } else {
      setSelectedUid('');
    }
    setActivePage('overview');
  }, [user]);

  const toggleDemo = useCallback(() => {
    if (demoMode) exitDemo();
    else enterDemo();
  }, [demoMode, exitDemo, enterDemo]);

  // Bootstrap real user's Firestore doc + shared members + invites (only when email is verified)
  useEffect(() => {
    if (!authReady || !user || !emailVerifiedFlag || demoMode) return;
    let cancelled = false;
    (async () => {
      setLoadingData(true);
      setGlobalError(null);
      try {
        const [{ member, settings: s }, shared, sent, incoming, aud, devH, wa, eng] =
          await Promise.all([
            ensureMemberInitialized(user),
            listMembersSharedWithMe(user.uid),
            listSentInvites(user.uid),
            user.email ? listIncomingInvites(user.email) : Promise.resolve([]),
            listAuditLog(user.uid),
            listDeviceHistory(user.uid),
            listWhatsappPrefs(user.uid),
            getEngineStatus(user.uid),
          ]);
        if (cancelled) return;
        setSelfMember(member);
        setSettings(s);
        setSharedMembers(shared);
        setSentInvites(sent);
        setIncomingInvites(incoming);
        setAuditLog(aud);
        setDeviceHistory(devH);
        setWhatsappPrefs(wa);
        setEngineStatus(eng);
        setSelectedUid((prev) => prev || user.uid);
      } catch (err) {
        if (!cancelled) {
          setGlobalError(err instanceof Error ? err.message : 'Unable to load account data.');
        }
      } finally {
        if (!cancelled) setLoadingData(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authReady, user, emailVerifiedFlag, demoMode]);

  // Available members for switcher
  const membersList = useMemo<ActiveMemberContext[]>(() => {
    if (demoMode) {
      return demoAdults.map((a) => ({
        uid: a.uid,
        name: a.name,
        email: a.email,
        isSelf: false,
        isDemo: true,
        allowedCategories: { ...ALL_TRUE_CATS },
      }));
    }
    const list: ActiveMemberContext[] = [];
    if (user && selfMember) {
      list.push({
        uid: user.uid,
        name: `${selfMember.name} (Me)`,
        email: selfMember.email,
        isSelf: true,
        isDemo: false,
        allowedCategories: { ...ALL_TRUE_CATS },
      });
    }
    for (const sm of sharedMembers) {
      const entry = user ? sm.viewers?.[user.uid] : undefined;
      if (!entry) continue;
      const anyEnabled = Object.values(entry.categories || {}).some(Boolean);
      if (!anyEnabled) continue;
      list.push({
        uid: sm.uid,
        name: sm.name,
        email: sm.email,
        isSelf: false,
        isDemo: false,
        allowedCategories: entry.categories,
      });
    }
    return list;
  }, [demoMode, demoAdults, user, selfMember, sharedMembers]);

  const activeMember = useMemo<ActiveMemberContext>(() => {
    return (
      membersList.find((m) => m.uid === selectedUid) ||
      membersList[0] || {
        uid: '',
        name: 'Member',
        email: '',
        isSelf: true,
        isDemo: false,
        allowedCategories: { ...ALL_TRUE_CATS },
      }
    );
  }, [membersList, selectedUid]);

  // Load selected member's scoped data (Firestore mode)
  useEffect(() => {
    if (!authReady || !user || !emailVerifiedFlag || demoMode || !activeMember.uid) return;
    let cancelled = false;
    (async () => {
      setLoadingData(true);
      setGlobalError(null);
      try {
        const isSelf = activeMember.isSelf;
        const allowed = activeMember.allowedCategories;
        const [recs, medRecs, alts, flgs] = await Promise.all([
          listHealthRecords(activeMember.uid, isSelf, allowed),
          listMedicalRecords(activeMember.uid, isSelf, Boolean(allowed.medical_records)),
          listAlerts(activeMember.uid, isSelf, allowed),
          listFlags(activeMember.uid, isSelf, allowed),
        ]);
        if (cancelled) return;
        setRecords(recs);
        setMedicalRecords(medRecs);
        setAlerts(alts);
        setFlags(flgs);

        if (isSelf) {
          const [prof, meds, mLogs, rules, reps] = await Promise.all([
            getPrivateProfile(activeMember.uid),
            listMedications(activeMember.uid),
            listMedicationLogs(activeMember.uid),
            listAlertRules(activeMember.uid),
            listReports(activeMember.uid),
          ]);
          if (cancelled) return;
          setProfile(prof);
          setMedications(meds);
          setMedLogs(mLogs);
          setAlertRules(rules);
          setSavedReports(reps);
        } else {
          setProfile(null);
          setMedications([]);
          setMedLogs([]);
          setAlertRules([]);
          setSavedReports([]);
        }
      } catch (err) {
        if (!cancelled) {
          setGlobalError(err instanceof Error ? err.message : 'Unable to load member data.');
        }
      } finally {
        if (!cancelled) setLoadingData(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authReady, user, demoMode, activeMember.uid, activeMember.isSelf, activeMember.allowedCategories]);

  // Active Demo adult data helper
  const activeDemo = useMemo(
    () => (demoMode ? demoAdults.find((d) => d.uid === activeMember.uid) || demoAdults[0] : null),
    [demoMode, demoAdults, activeMember.uid]
  );

  const updateDemoAdult = (updater: (a: DemoAdult) => DemoAdult) => {
    setDemoAdults((prev) =>
      prev.map((a) => (a.uid === activeDemo?.uid ? updater(a) : a))
    );
  };

  // Resolved data for active view
  const viewProfile = demoMode ? activeDemo?.profile || null : profile;
  const viewRecords = demoMode ? activeDemo?.records || [] : records;
  const viewMedicalRecords = demoMode ? activeDemo?.medicalRecords || [] : medicalRecords;
  const viewMedications = demoMode ? activeDemo?.medications || [] : medications;
  const viewMedLogs = demoMode ? activeDemo?.medicationLogs || [] : medLogs;
  const viewAlertRules = demoMode ? activeDemo?.alertRules || [] : alertRules;
  const viewAlerts = demoMode ? activeDemo?.alerts || [] : alerts;
  const viewFlags = demoMode ? activeDemo?.flags || [] : flags;
  const viewAuditLog = demoMode ? activeDemo?.auditLog || [] : auditLog;
  const viewDeviceHistory = demoMode ? activeDemo?.deviceHistory || [] : deviceHistory;

  // ---- Handlers ----
  const handleSaveSettings = async (next: MemberSettings) => {
    if (demoMode) {
      setDemoSettings({ ...next, updatedAt: new Date().toISOString() });
      return;
    }
    if (!user) return;
    const saved = await saveSettings(user.uid, next);
    setSettings(saved);
  };

  const handleToggleTheme = () => {
    const nextTheme = darkMode ? 'light' : 'dark';
    handleSaveSettings({ ...effectiveSettings, theme: nextTheme });
  };

  const handleSaveProfile = async (
    data: Omit<PrivateProfile, 'ownerId' | 'updatedAt'>,
    previousWeightKg?: number
  ) => {
    const now = new Date().toISOString();
    if (demoMode && activeDemo) {
      updateDemoAdult((a) => {
        const nextProfile: PrivateProfile = { ...data, ownerId: a.uid, updatedAt: now };
        let nextRecords = a.records;
        if (typeof data.weightKg === 'number' && data.weightKg !== previousWeightKg) {
          const extId = `profile_${now.slice(0, 10)}_${Math.round(data.weightKg * 10)}`;
          nextRecords = [
            {
              id: buildRecordId('profile', extId),
              ownerId: a.uid,
              metricType: 'weight',
              category: 'body',
              value: data.weightKg,
              unit: 'kg',
              startTime: now,
              endTime: now,
              sourceType: 'manual',
              sourceApp: 'profile',
              sourceDevice: 'Health Profile',
              externalId: extId,
              recordedAt: now,
              updatedAt: now,
              syncedAt: now,
              dataQuality: 'ok',
              deleted: false,
            },
            ...a.records,
          ];
        }
        return { ...a, profile: nextProfile, records: nextRecords };
      });
      return;
    }
    if (!user) return;
    const saved = await savePrivateProfile(user.uid, data, previousWeightKg);
    setProfile(saved);
    if (typeof data.weightKg === 'number' && data.weightKg !== previousWeightKg) {
      const refreshed = await listHealthRecords(user.uid, true);
      setRecords(refreshed);
    }
  };

  const handleSaveReading = async (
    payload: Omit<HealthRecord, 'id' | 'ownerId' | 'recordedAt' | 'updatedAt' | 'syncedAt'>,
    existingId?: string
  ) => {
    const now = new Date().toISOString();
    if (demoMode && activeDemo) {
      const id = existingId || buildRecordId(payload.sourceApp, payload.externalId);
      const nextRec: HealthRecord = {
        ...payload,
        id,
        ownerId: activeDemo.uid,
        recordedAt: payload.startTime || now,
        updatedAt: now,
        syncedAt: now,
      };
      updateDemoAdult((a) => ({
        ...a,
        records: [nextRec, ...a.records.filter((r) => r.id !== id)].sort(
          (x, y) => new Date(y.endTime).getTime() - new Date(x.endTime).getTime()
        ),
      }));
      return;
    }
    if (!user) return;
    const saved = await saveHealthRecord(user.uid, payload, existingId);
    setRecords((prev) =>
      [saved, ...prev.filter((r) => r.id !== saved.id)].sort(
        (a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime()
      )
    );
  };

  const handleDeleteReading = async (recordId: string) => {
    if (demoMode && activeDemo) {
      updateDemoAdult((a) => ({ ...a, records: a.records.filter((r) => r.id !== recordId) }));
      return;
    }
    if (!user) return;
    await deleteHealthRecord(user.uid, recordId);
    setRecords((prev) => prev.filter((r) => r.id !== recordId));
  };

  const handleRunEngine = async () => {
    setEngineRunning(true);
    setGlobalError(null);
    try {
      const token = await getIdTokenOrNull();
      const resp = await fetch('/api/engine/run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          demoMode,
          timezone: effectiveSettings.timezone,
          records: viewRecords.map((r) => ({
            id: r.id,
            metricType: r.metricType,
            category: r.category,
            value: r.value,
            systolic: r.systolic,
            diastolic: r.diastolic,
            unit: r.unit,
            startTime: r.startTime,
            endTime: r.endTime,
            wakeDate: r.wakeDate,
            sourceType: r.sourceType,
            sourceApp: r.sourceApp,
            externalId: r.externalId,
            deleted: r.deleted,
          })),
          rules: viewAlertRules,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as Record<string, any>;
      if (!resp.ok) throw new Error(data.error || `Health engine failed (HTTP ${resp.status}).`);

      const statusDoc: EngineStatusDoc = {
        ownerId: activeMember.uid,
        status: data.status,
        lastRunAt: data.lastRunAt,
        processedCount: data.processedCount,
        flagsCreated: data.flags.length,
        alertsTriggered: data.alerts.length,
      };
      setEngineStatus(statusDoc);

      if (demoMode && activeDemo) {
        updateDemoAdult((a) => ({
          ...a,
          flags: data.flags.map((f: HealthFlag) => ({
            ...f,
            id: f.flagKey,
            ownerId: a.uid,
            createdAt: data.lastRunAt,
          })),
          alerts: data.alerts.map((al: AlertEvent) => ({
            ...al,
            id: al.eventKey,
            ownerId: a.uid,
            acknowledged: false,
          })),
        }));
      } else if (user && activeMember.isSelf) {
        await persistEngineResults(user.uid, statusDoc, data.flags, data.alerts, data.qualityUpdates || []);
        const [newFlags, newAlerts, newRecs] = await Promise.all([
          listFlags(user.uid, true),
          listAlerts(user.uid, true),
          listHealthRecords(user.uid, true),
        ]);
        setFlags(newFlags);
        setAlerts(newAlerts);
        setRecords(newRecs);
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Unable to run health engine.');
    } finally {
      setEngineRunning(false);
    }
  };

  // ---- Auth gate ----
  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F8F9] dark:bg-[#0B1215] text-sm text-slate-500">
        Loading CureNest...
      </div>
    );
  }

  if (!user && !demoMode) {
    return <SignInPage onEnterDemo={enterDemo} />;
  }

  if (user && !emailVerifiedFlag && !demoMode) {
    return (
      <EmailVerificationGate
        email={user.email || 'your email'}
        onRefresh={async () => {
          const refreshed = await reloadCurrentUser();
          const verified = Boolean(refreshed?.emailVerified);
          setEmailVerifiedFlag(verified);
          if (refreshed) setUser(refreshed);
          return verified;
        }}
        onSignOut={async () => {
          await signOutUser();
          setSelfMember(null);
          setSharedMembers([]);
          setSelectedUid('');
        }}
      />
    );
  }

  return (
    <Layout
      activePage={activePage}
      onNavigate={setActivePage}
      members={membersList}
      selectedMember={activeMember}
      onSelectMember={setSelectedUid}
      demoMode={demoMode}
      onToggleDemo={toggleDemo}
      darkMode={darkMode}
      onToggleTheme={handleToggleTheme}
      onAddReading={() => {
        setEditingRecord(null);
        setDefaultMetric('heart_rate');
        setReadingModalOpen(true);
      }}
      onSignOut={async () => {
        await signOutUser();
        setSelfMember(null);
        setSharedMembers([]);
        setSelectedUid('');
      }}
      userSignedIn={Boolean(user)}
    >
      {globalError && (
        <div className="mb-4 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
          <span className="break-words">{globalError}</span>
          <button type="button" onClick={() => setGlobalError(null)} className="text-xs underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {activePage === 'overview' && (
        <OverviewPage
          member={activeMember}
          records={viewRecords}
          flags={viewFlags}
          alerts={viewAlerts}
          engineStatus={engineStatus}
          settings={effectiveSettings}
          loading={loadingData}
          onAddReading={(m) => {
            setEditingRecord(null);
            setDefaultMetric(m || 'heart_rate');
            setReadingModalOpen(true);
          }}
          onNavigate={setActivePage}
          onRunEngine={handleRunEngine}
          engineRunning={engineRunning}
        />
      )}

      {activePage === 'profile' && (
        <ProfilePage
          member={activeMember}
          profile={viewProfile}
          unitSystem={effectiveSettings.unitSystem}
          loading={loadingData}
          onSave={handleSaveProfile}
        />
      )}

      {activePage === 'vitals' && (
        <VitalsPage
          member={activeMember}
          records={viewRecords}
          settings={effectiveSettings}
          loading={loadingData}
          onEdit={(r) => {
            setEditingRecord(r);
            setReadingModalOpen(true);
          }}
          onDelete={handleDeleteReading}
          onAddReading={(m) => {
            setEditingRecord(null);
            setDefaultMetric(m);
            setReadingModalOpen(true);
          }}
        />
      )}

      {activePage === 'activity' && (
        <ActivitySleepPage
          member={activeMember}
          records={viewRecords}
          settings={effectiveSettings}
          loading={loadingData}
          onUpdateStepGoal={async (goal) => {
            await handleSaveSettings({ ...effectiveSettings, stepGoal: goal });
          }}
          onAddReading={(m) => {
            setEditingRecord(null);
            setDefaultMetric(m);
            setReadingModalOpen(true);
          }}
        />
      )}

      {activePage === 'reports' && (
        <ReportsPage
          member={activeMember}
          records={viewRecords}
          flags={viewFlags}
          medicalRecords={viewMedicalRecords}
          settings={effectiveSettings}
          savedReports={savedReports}
          onSaveReport={async (kind, periodKey, sections) => {
            if (demoMode || !user) return;
            const saved = await saveReport(user.uid, {
              kind,
              periodKey,
              timezone: effectiveSettings.timezone,
              sections,
              generatedAt: new Date().toISOString(),
            });
            setSavedReports((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
          }}
        />
      )}

      {activePage === 'records' && (
        <MedicalRecordsPage
          member={activeMember}
          profileName={viewProfile?.name || activeMember.name}
          records={viewMedicalRecords}
          settings={effectiveSettings}
          demoMode={demoMode}
          onSave={async (docInput, existing) => {
            if (demoMode && activeDemo) {
              const now = new Date().toISOString();
              const id = existing?.id || `demo-mr-${Date.now()}`;
              const nextDoc: MedicalDocument = {
                ...docInput,
                id,
                ownerId: activeDemo.uid,
                versions: existing
                  ? [
                      ...existing.versions,
                      {
                        title: existing.title,
                        type: existing.type,
                        date: existing.date,
                        doctor: existing.doctor,
                        hospital: existing.hospital,
                        notes: existing.notes,
                        savedAt: now,
                      },
                    ]
                  : [],
                createdAt: existing?.createdAt || now,
                updatedAt: now,
              };
              updateDemoAdult((a) => ({
                ...a,
                medicalRecords: [nextDoc, ...a.medicalRecords.filter((m) => m.id !== id)],
              }));
              return;
            }
            if (!user) return;
            const saved = await saveMedicalRecord(user.uid, docInput, existing);
            setMedicalRecords((prev) => [saved, ...prev.filter((m) => m.id !== saved.id)]);
          }}
          onSoftDeleteOrRestore={async (rec, deleted) => {
            if (demoMode && activeDemo) {
              updateDemoAdult((a) => ({
                ...a,
                medicalRecords: a.medicalRecords.map((m) =>
                  m.id === rec.id ? { ...m, deleted, deletedAt: deleted ? new Date().toISOString() : '' } : m
                ),
              }));
              return;
            }
            if (!user) return;
            await softDeleteOrRestoreMedicalRecord(user.uid, rec, deleted);
            setMedicalRecords((prev) =>
              prev.map((m) =>
                m.id === rec.id ? { ...m, deleted, deletedAt: deleted ? new Date().toISOString() : '' } : m
              )
            );
          }}
          onPermanentDelete={async (id) => {
            if (demoMode && activeDemo) {
              updateDemoAdult((a) => ({
                ...a,
                medicalRecords: a.medicalRecords.filter((m) => m.id !== id),
              }));
              return;
            }
            if (!user) return;
            await permanentlyDeleteMedicalRecord(user.uid, id);
            setMedicalRecords((prev) => prev.filter((m) => m.id !== id));
          }}
          onConfirmOcrMedication={async (med) => {
            const payload: Omit<Medication, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'> = {
              name: med.name,
              strength: med.strength,
              dose: med.dose || 'As written by doctor',
              times: med.times,
              startDate: getTodayKey(effectiveSettings.timezone),
              sourceType: 'ai_extracted',
            };
            if (demoMode && activeDemo) {
              const now = new Date().toISOString();
              updateDemoAdult((a) => ({
                ...a,
                medications: [{ ...payload, id: `demo-med-${Date.now()}`, ownerId: a.uid, createdAt: now, updatedAt: now }, ...a.medications],
              }));
              return;
            }
            if (!user) return;
            const saved = await saveMedication(user.uid, payload);
            setMedications((prev) => [saved, ...prev]);
          }}
        />
      )}

      {activePage === 'medications' && (
        <MedicationsPage
          member={activeMember}
          medications={viewMedications}
          logs={viewMedLogs}
          timezone={effectiveSettings.timezone}
          onSave={async (input) => {
            if (demoMode && activeDemo) {
              const now = new Date().toISOString();
              updateDemoAdult((a) => ({
                ...a,
                medications: [{ ...input, id: `demo-med-${Date.now()}`, ownerId: a.uid, createdAt: now, updatedAt: now }, ...a.medications],
              }));
              return;
            }
            if (!user) return;
            const saved = await saveMedication(user.uid, input);
            setMedications((prev) => [saved, ...prev]);
          }}
          onDelete={async (id) => {
            if (demoMode && activeDemo) {
              updateDemoAdult((a) => ({ ...a, medications: a.medications.filter((m) => m.id !== id) }));
              return;
            }
            if (!user) return;
            await deleteMedication(user.uid, id);
            setMedications((prev) => prev.filter((m) => m.id !== id));
          }}
          onLogDose={async (log) => {
            if (demoMode && activeDemo) {
              const entry: MedicationLog = {
                ...log,
                id: `${log.medicationId}_${log.scheduledDate}_${log.scheduledTime}`,
                ownerId: activeDemo.uid,
                recordedAt: new Date().toISOString(),
              };
              updateDemoAdult((a) => ({
                ...a,
                medicationLogs: [entry, ...a.medicationLogs.filter((l) => l.id !== entry.id)],
              }));
              return;
            }
            if (!user) return;
            const saved = await logMedicationDose(user.uid, log);
            setMedLogs((prev) => [saved, ...prev.filter((l) => l.id !== saved.id)]);
          }}
        />
      )}

      {activePage === 'assistant' && (
        <AssistantPage
          member={activeMember}
          profile={viewProfile}
          records={viewRecords}
          medicalRecords={viewMedicalRecords}
          medications={viewMedications}
          settings={effectiveSettings}
          demoMode={demoMode}
          loading={loadingData}
          onSaveProfile={handleSaveProfile}
          onSetConsent={async (granted) => {
            await handleSaveSettings({
              ...effectiveSettings,
              consents: {
                ...effectiveSettings.consents,
                aiAssistant: { granted, updatedAt: new Date().toISOString() },
              },
            });
          }}
          onIncrementUsage={async () => {
            const today = getTodayKey(effectiveSettings.timezone);
            const count = effectiveSettings.aiUsageDate === today ? (effectiveSettings.aiUsageCount || 0) + 1 : 1;
            await handleSaveSettings({
              ...effectiveSettings,
              aiUsageDate: today,
              aiUsageCount: count,
            });
          }}
        />
      )}

      {activePage === 'family' && (
        <FamilyPage
          demoMode={demoMode}
          memberDoc={selfMember}
          sentInvites={sentInvites}
          incomingInvites={incomingInvites}
          auditLog={viewAuditLog}
          timezone={effectiveSettings.timezone}
          onSendInvite={async (email) => {
            if (!user) return;
            const inv = await createFamilyInvite(user, email);
            setSentInvites((prev) => [inv, ...prev]);
            setAuditLog(await listAuditLog(user.uid));
          }}
          onAcceptInvite={async (inv) => {
            if (!user) return;
            await acceptFamilyInvite(inv, user);
            setIncomingInvites((prev) =>
              prev.map((i) => (i.id === inv.id ? { ...i, status: 'accepted' } : i))
            );
          }}
          onRevokeInvite={async (inv) => {
            if (!user) return;
            await revokeInvite(user.uid, inv);
            setSentInvites((prev) =>
              prev.map((i) => (i.id === inv.id ? { ...i, status: 'revoked' } : i))
            );
            setAuditLog(await listAuditLog(user.uid));
          }}
          onUpdateViewer={async (vUid, vEmail, vName, cats) => {
            if (!selfMember) return;
            const updated = await upsertViewerPermissions(selfMember, vUid, vEmail, vName, cats);
            setSelfMember(updated);
            if (user) setAuditLog(await listAuditLog(user.uid));
          }}
          onRemoveViewer={async (vUid) => {
            if (!selfMember) return;
            const updated = await removeViewerAccess(selfMember, vUid);
            setSelfMember(updated);
            if (user) setAuditLog(await listAuditLog(user.uid));
          }}
        />
      )}

      {activePage === 'devices' && (
        <DevicesPage
          member={activeMember}
          records={viewRecords}
          settings={effectiveSettings}
          history={viewDeviceHistory}
          onSavePreferredSource={async (metric, source) => {
            await handleSaveSettings({
              ...effectiveSettings,
              preferredSource: { ...effectiveSettings.preferredSource, [metric]: source },
            });
          }}
          onSaveBluetoothReading={async (bpmAvg, deviceName, startIso, endIso) => {
            await handleSaveReading({
              metricType: 'heart_rate',
              category: 'heart',
              value: bpmAvg,
              unit: 'bpm',
              startTime: startIso,
              endTime: endIso,
              sourceType: 'bluetooth',
              sourceApp: 'bluetooth_hr',
              sourceDevice: deviceName,
              externalId: `bt_${startIso.slice(0, 16).replace(/[^0-9]/g, '')}`,
              dataQuality: 'ok',
              deleted: false,
            });
          }}
          onLogDeviceEvent={async (deviceName, event, detail) => {
            if (demoMode && activeDemo) {
              updateDemoAdult((a) => ({
                ...a,
                deviceHistory: [
                  {
                    id: `demo-dh-${Date.now()}`,
                    ownerId: a.uid,
                    deviceName,
                    event,
                    detail,
                    timestamp: new Date().toISOString(),
                  },
                  ...a.deviceHistory,
                ],
              }));
              return;
            }
            if (!user) return;
            const entry = await addDeviceHistory(user.uid, deviceName, event, detail);
            setDeviceHistory((prev) => [entry, ...prev]);
          }}
          onAddManualEntry={() => {
            setEditingRecord(null);
            setDefaultMetric('heart_rate');
            setReadingModalOpen(true);
          }}
          onImportHealthConnect={async (items, summary, onProgress) => {
            const now = new Date().toISOString();
            const detail = `Imported ${items.length} new records from ${summary.fileName} (${summary.skippedDuplicates} duplicates skipped).`;
            if (demoMode && activeDemo) {
              const saved: HealthRecord[] = items.map((it) => ({
                ...it,
                ownerId: activeDemo.uid,
                recordedAt: it.startTime || now,
                updatedAt: now,
                syncedAt: now,
              }));
              onProgress(saved.length, saved.length);
              updateDemoAdult((a) => {
                const map = new Map(a.records.map((r) => [r.id, r]));
                for (const s of saved) map.set(s.id, s);
                return {
                  ...a,
                  records: Array.from(map.values()).sort(
                    (x, y) => new Date(y.endTime).getTime() - new Date(x.endTime).getTime()
                  ),
                  deviceHistory: [
                    {
                      id: `demo-hc-${Date.now()}`,
                      ownerId: a.uid,
                      deviceName: 'Health Connect',
                      event: 'reading_saved',
                      detail,
                      timestamp: now,
                    },
                    ...a.deviceHistory,
                  ],
                };
              });
              return;
            }
            if (!user) return;
            const saved = await saveHealthRecordsBatch(user.uid, items, onProgress);
            setRecords((prev) => {
              const map = new Map(prev.map((r) => [r.id, r]));
              for (const s of saved) map.set(s.id, s);
              return Array.from(map.values()).sort(
                (a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime()
              );
            });
            const entry = await addDeviceHistory(user.uid, 'Health Connect', 'reading_saved', detail);
            setDeviceHistory((prev) => [entry, ...prev]);
          }}
          getAuthToken={async () => {
            if (!user || demoMode) return null;
            return user.getIdToken();
          }}
          onSaveGoogleFitRecords={async (items, summary, onProgress) => {
            if (!user || demoMode) return;
            const detail =
              items.length === 0
                ? 'Synced last 30 days (no new readings found).'
                : `Synced ${summary.stepsDays} step days, ${summary.heartRateMinutes} HR min summaries, ${summary.sleepSessions} sleep sessions.`;
            if (items.length > 0) {
              const saved = await saveHealthRecordsBatch(user.uid, items, onProgress);
              setRecords((prev) => {
                const map = new Map(prev.map((r) => [r.id, r]));
                for (const s of saved) map.set(s.id, s);
                return Array.from(map.values()).sort(
                  (a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime()
                );
              });
            } else {
              onProgress(0, 0);
            }
            const entry = await addDeviceHistory(user.uid, 'Google Fit', 'reading_saved', detail);
            setDeviceHistory((prev) => [entry, ...prev]);
          }}
        />
      )}

      {activePage === 'alerts' && (
        <AlertsPage
          member={activeMember}
          rules={viewAlertRules}
          alerts={viewAlerts}
          flags={viewFlags}
          engineStatus={engineStatus}
          whatsappPrefs={whatsappPrefs}
          timezone={effectiveSettings.timezone}
          engineRunning={engineRunning}
          onRunEngine={handleRunEngine}
          onAddRule={async (rule) => {
            if (demoMode && activeDemo) {
              updateDemoAdult((a) => ({
                ...a,
                alertRules: [
                  { ...rule, id: `demo-rule-${Date.now()}`, ownerId: a.uid, createdAt: new Date().toISOString() },
                  ...a.alertRules,
                ],
              }));
              return;
            }
            if (!user) return;
            const saved = await saveAlertRule(user.uid, rule);
            setAlertRules((prev) => [saved, ...prev]);
          }}
          onDeleteRule={async (id) => {
            if (demoMode && activeDemo) {
              updateDemoAdult((a) => ({ ...a, alertRules: a.alertRules.filter((r) => r.id !== id) }));
              return;
            }
            if (!user) return;
            await deleteAlertRule(user.uid, id);
            setAlertRules((prev) => prev.filter((r) => r.id !== id));
          }}
          onAcknowledgeAlert={async (id) => {
            if (demoMode && activeDemo) {
              updateDemoAdult((a) => ({
                ...a,
                alerts: a.alerts.map((al) =>
                  al.id === id ? { ...al, acknowledged: true, acknowledgedAt: new Date().toISOString() } : al
                ),
              }));
              return;
            }
            if (!user) return;
            await acknowledgeAlert(user.uid, id);
            setAlerts((prev) =>
              prev.map((al) =>
                al.id === id ? { ...al, acknowledged: true, acknowledgedAt: new Date().toISOString() } : al
              )
            );
          }}
          onSaveWhatsappPref={async (pref) => {
            if (!user) return;
            const saved = await saveWhatsappPref(user.uid, pref);
            setWhatsappPrefs((prev) => [saved, ...prev.filter((w) => w.id !== saved.id)]);
          }}
          onDeleteWhatsappPref={async (id) => {
            if (!user) return;
            await deleteWhatsappPref(user.uid, id);
            setWhatsappPrefs((prev) => prev.filter((w) => w.id !== id));
          }}
        />
      )}

      {activePage === 'settings' && (
        <SettingsPage
          demoMode={demoMode}
          settings={effectiveSettings}
          profile={viewProfile}
          records={viewRecords}
          medicalRecords={viewMedicalRecords}
          medications={viewMedications}
          onUpdateSettings={handleSaveSettings}
          usesPasswordAuth={isPasswordOnlyUser()}
          onDeleteAccount={async (password?: string) => {
            if (!user) return;
            // Reauthenticate first so a wrong password never wipes Firestore data
            await reauthenticateCurrentUser(password);
            await deleteAllUserFirestoreData(user.uid);
            await deleteCurrentAuthUser();
            setSelfMember(null);
            setSelectedUid('');
          }}
        />
      )}

      <ReadingModal
        open={readingModalOpen}
        onClose={() => {
          setReadingModalOpen(false);
          setEditingRecord(null);
        }}
        onSave={handleSaveReading}
        editingRecord={editingRecord}
        defaultMetric={defaultMetric}
        unitSystem={effectiveSettings.unitSystem}
        timezone={effectiveSettings.timezone}
      />
    </Layout>
  );
}
