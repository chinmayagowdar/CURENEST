import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import {
  AlertEvent,
  AlertRule,
  AuditLogEntry,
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
  PrivateProfile,
  ReportDoc,
  ViewerCategories,
  WhatsappPref,
} from '../types/health';
import { buildRecordId, sanitizeIdSegment } from '../lib/units';
import { db, handleFirestoreError, OperationType } from './firebase';

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

export const EMPTY_CATEGORIES: ViewerCategories = {
  activity: false,
  heart: false,
  sleep: false,
  body: false,
  medical_records: false,
  alerts: false,
};

export function defaultSettings(uid: string): MemberSettings {
  return {
    ownerId: uid,
    theme: 'light',
    unitSystem: 'metric',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    stepGoal: 8000,
    preferredSource: {},
    consents: {},
    aiUsageDate: new Date().toISOString().slice(0, 10),
    aiUsageCount: 0,
    updatedAt: new Date().toISOString(),
  };
}

// ---- Member Bootstrapping ----
export async function ensureMemberInitialized(user: User): Promise<{
  member: MemberDoc;
  settings: MemberSettings;
}> {
  const uid = user.uid;
  const now = new Date().toISOString();
  const memberRef = doc(db, 'members', uid);
  let member: MemberDoc;

  try {
    const snap = await getDoc(memberRef);
    if (!snap.exists()) {
      member = {
        uid,
        name: user.displayName || user.email?.split('@')[0] || 'Member',
        email: (user.email || '').toLowerCase(),
        photoURL: user.photoURL || '',
        viewers: {},
        viewerUids: [],
        createdAt: now,
        updatedAt: now,
      };
      await setDoc(memberRef, stripUndefined(member as unknown as Record<string, unknown>));
    } else {
      member = snap.data() as MemberDoc;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `members/${uid}`);
  }

  const settingsRef = doc(db, 'members', uid, 'settings', 'preferences');
  let settings: MemberSettings;
  try {
    const snap = await getDoc(settingsRef);
    if (!snap.exists()) {
      settings = defaultSettings(uid);
      await setDoc(settingsRef, stripUndefined(settings as unknown as Record<string, unknown>));
    } else {
      settings = snap.data() as MemberSettings;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `members/${uid}/settings/preferences`);
  }

  return { member, settings };
}

export async function getMemberDoc(memberId: string): Promise<MemberDoc | null> {
  try {
    const snap = await getDoc(doc(db, 'members', memberId));
    return snap.exists() ? (snap.data() as MemberDoc) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `members/${memberId}`);
  }
}

export async function listMembersSharedWithMe(myUid: string): Promise<MemberDoc[]> {
  try {
    const q = query(collection(db, 'members'), where('viewerUids', 'array-contains', myUid), limit(25));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as MemberDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'members');
  }
}

// ---- Private Profile (Owner Only) ----
export async function getPrivateProfile(uid: string): Promise<PrivateProfile | null> {
  try {
    const snap = await getDoc(doc(db, 'members', uid, 'private', 'profile'));
    return snap.exists() ? (snap.data() as PrivateProfile) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `members/${uid}/private/profile`);
  }
}

export async function savePrivateProfile(
  uid: string,
  profile: Omit<PrivateProfile, 'ownerId' | 'updatedAt'>,
  previousWeightKg?: number
): Promise<PrivateProfile> {
  const now = new Date().toISOString();
  const payload: PrivateProfile = stripUndefined({
    ...profile,
    ownerId: uid,
    updatedAt: now,
  } as unknown as Record<string, unknown>) as unknown as PrivateProfile;

  try {
    await setDoc(doc(db, 'members', uid, 'private', 'profile'), payload);
    // Saving a new weight also adds a dated body record
    if (typeof profile.weightKg === 'number' && profile.weightKg !== previousWeightKg) {
      const extId = `profile_${now.slice(0, 10)}_${Math.round(profile.weightKg * 10)}`;
      await saveHealthRecord(uid, {
        metricType: 'weight',
        category: 'body',
        value: profile.weightKg,
        unit: 'kg',
        startTime: now,
        endTime: now,
        sourceType: 'manual',
        sourceApp: 'profile',
        sourceDevice: 'Health Profile',
        externalId: extId,
        dataQuality: 'ok',
        deleted: false,
      });
    }
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/private/profile`);
  }
}

// ---- Settings & Consents ----
export async function saveSettings(uid: string, settings: MemberSettings): Promise<MemberSettings> {
  const updated: MemberSettings = { ...settings, ownerId: uid, updatedAt: new Date().toISOString() };
  try {
    await setDoc(
      doc(db, 'members', uid, 'settings', 'preferences'),
      stripUndefined(updated as unknown as Record<string, unknown>)
    );
    return updated;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/settings/preferences`);
  }
}

// ---- Health Records (Category-scoped reads for viewers) ----
export async function listHealthRecords(
  memberId: string,
  isSelf: boolean,
  allowedCategories?: ViewerCategories,
  maxItems = 3000
): Promise<HealthRecord[]> {
  try {
    if (isSelf) {
      const q = query(
        collection(db, 'members', memberId, 'records'),
        orderBy('endTime', 'desc'),
        limit(maxItems)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ ...(d.data() as Omit<HealthRecord, 'id'>), id: d.id }));
    }

    const categories: Array<'activity' | 'heart' | 'sleep' | 'body'> = [];
    if (allowedCategories?.activity) categories.push('activity');
    if (allowedCategories?.heart) categories.push('heart');
    if (allowedCategories?.sleep) categories.push('sleep');
    if (allowedCategories?.body) categories.push('body');
    if (categories.length === 0) return [];

    const q = query(
      collection(db, 'members', memberId, 'records'),
      where('category', 'in', categories),
      limit(maxItems)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<HealthRecord, 'id'>), id: d.id }))
      .sort((a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime());
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${memberId}/records`);
  }
}

export async function saveHealthRecord(
  uid: string,
  input: Omit<HealthRecord, 'id' | 'ownerId' | 'recordedAt' | 'updatedAt' | 'syncedAt'>,
  existingId?: string
): Promise<HealthRecord> {
  const now = new Date().toISOString();
  const id = existingId || buildRecordId(input.sourceApp, input.externalId);
  const docData = stripUndefined({
    ...input,
    ownerId: uid,
    recordedAt: input.startTime || now,
    updatedAt: now,
    syncedAt: now,
  } as unknown as Record<string, unknown>);

  try {
    await setDoc(doc(db, 'members', uid, 'records', id), docData);
    return { ...(docData as unknown as Omit<HealthRecord, 'id'>), id };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/records/${id}`);
  }
}

export async function deleteHealthRecord(uid: string, recordId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'members', uid, 'records', recordId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `members/${uid}/records/${recordId}`);
  }
}

export async function saveHealthRecordsBatch(
  uid: string,
  items: Array<Omit<HealthRecord, 'ownerId' | 'recordedAt' | 'updatedAt' | 'syncedAt'>>,
  onProgress?: (saved: number, total: number) => void
): Promise<HealthRecord[]> {
  const now = new Date().toISOString();
  const saved: HealthRecord[] = [];
  const CHUNK_SIZE = 400;

  try {
    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      const chunk = items.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const item of chunk) {
        const id = item.id || buildRecordId(item.sourceApp, item.externalId);
        const { id: _ignored, ...rest } = item;
        const docData = stripUndefined({
          ...rest,
          ownerId: uid,
          recordedAt: rest.startTime || now,
          updatedAt: now,
          syncedAt: now,
        } as unknown as Record<string, unknown>);
        batch.set(doc(db, 'members', uid, 'records', id), docData);
        saved.push({ ...(docData as unknown as Omit<HealthRecord, 'id'>), id });
      }
      await batch.commit();
      onProgress?.(saved.length, items.length);
    }
    return saved;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/records`);
  }
}

// ---- Medical Records (Versioned, 30-day trash bin) ----
export async function listMedicalRecords(
  memberId: string,
  isSelf: boolean,
  canViewMedicalRecords: boolean
): Promise<MedicalDocument[]> {
  if (!isSelf && !canViewMedicalRecords) return [];
  try {
    const colRef = collection(db, 'members', memberId, 'medicalRecords');
    const q = isSelf
      ? query(colRef, limit(100))
      : query(colRef, where('deleted', '==', false), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<MedicalDocument, 'id'>), id: d.id }))
      .sort((a, b) => b.date.localeCompare(a.date));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${memberId}/medicalRecords`);
  }
}

export async function saveMedicalRecord(
  uid: string,
  docInput: Omit<MedicalDocument, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
  existing?: MedicalDocument
): Promise<MedicalDocument> {
  const now = new Date().toISOString();
  const id = existing?.id || `medrec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const versions = existing
    ? [
        ...existing.versions.slice(-19),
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
    : [];

  const payload = stripUndefined({
    ...docInput,
    ownerId: uid,
    versions,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  } as unknown as Record<string, unknown>);

  try {
    await setDoc(doc(db, 'members', uid, 'medicalRecords', id), payload);
    return { ...(payload as unknown as Omit<MedicalDocument, 'id'>), id };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/medicalRecords/${id}`);
  }
}

export async function softDeleteOrRestoreMedicalRecord(
  uid: string,
  record: MedicalDocument,
  deleted: boolean
): Promise<void> {
  try {
    await updateDoc(doc(db, 'members', uid, 'medicalRecords', record.id), {
      deleted,
      deletedAt: deleted ? new Date().toISOString() : '',
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `members/${uid}/medicalRecords/${record.id}`);
  }
}

export async function permanentlyDeleteMedicalRecord(uid: string, recordId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'members', uid, 'medicalRecords', recordId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `members/${uid}/medicalRecords/${recordId}`);
  }
}

// ---- Medications & Logs (Owner only) ----
export async function listMedications(uid: string): Promise<Medication[]> {
  try {
    const snap = await getDocs(query(collection(db, 'members', uid, 'medications'), limit(100)));
    return snap.docs.map((d) => ({ ...(d.data() as Omit<Medication, 'id'>), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${uid}/medications`);
  }
}

export async function saveMedication(
  uid: string,
  input: Omit<Medication, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
  existing?: Medication
): Promise<Medication> {
  const now = new Date().toISOString();
  const id = existing?.id || `med_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const payload = stripUndefined({
    ...input,
    ownerId: uid,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  } as unknown as Record<string, unknown>);
  try {
    await setDoc(doc(db, 'members', uid, 'medications', id), payload);
    return { ...(payload as unknown as Omit<Medication, 'id'>), id };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/medications/${id}`);
  }
}

export async function deleteMedication(uid: string, medId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'members', uid, 'medications', medId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `members/${uid}/medications/${medId}`);
  }
}

export async function listMedicationLogs(uid: string): Promise<MedicationLog[]> {
  try {
    const snap = await getDocs(query(collection(db, 'members', uid, 'medicationLogs'), limit(200)));
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<MedicationLog, 'id'>), id: d.id }))
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${uid}/medicationLogs`);
  }
}

export async function logMedicationDose(
  uid: string,
  log: Omit<MedicationLog, 'id' | 'ownerId' | 'recordedAt'>
): Promise<MedicationLog> {
  const now = new Date().toISOString();
  const id = sanitizeIdSegment(`${log.medicationId}_${log.scheduledDate}_${log.scheduledTime || 'once'}`);
  const payload: Omit<MedicationLog, 'id'> = { ...log, ownerId: uid, recordedAt: now };
  try {
    await setDoc(doc(db, 'members', uid, 'medicationLogs', id), payload);
    return { ...payload, id };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/medicationLogs/${id}`);
  }
}

// ---- Alert Rules, Events & Health Engine Flags ----
export async function listAlertRules(uid: string): Promise<AlertRule[]> {
  try {
    const snap = await getDocs(query(collection(db, 'members', uid, 'alertRules'), limit(50)));
    return snap.docs.map((d) => ({ ...(d.data() as Omit<AlertRule, 'id'>), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${uid}/alertRules`);
  }
}

export async function saveAlertRule(
  uid: string,
  input: Omit<AlertRule, 'id' | 'ownerId' | 'createdAt'>,
  existingId?: string
): Promise<AlertRule> {
  const now = new Date().toISOString();
  const id = existingId || `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const payload: Omit<AlertRule, 'id'> = { ...input, ownerId: uid, createdAt: now };
  try {
    await setDoc(doc(db, 'members', uid, 'alertRules', id), payload);
    return { ...payload, id };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/alertRules/${id}`);
  }
}

export async function deleteAlertRule(uid: string, ruleId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'members', uid, 'alertRules', ruleId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `members/${uid}/alertRules/${ruleId}`);
  }
}

export async function listAlerts(
  memberId: string,
  isSelf: boolean,
  allowedCategories?: ViewerCategories
): Promise<AlertEvent[]> {
  try {
    const colRef = collection(db, 'members', memberId, 'alerts');
    if (isSelf) {
      const snap = await getDocs(query(colRef, limit(100)));
      return snap.docs
        .map((d) => ({ ...(d.data() as Omit<AlertEvent, 'id'>), id: d.id }))
        .sort((a, b) => b.triggeredAt.localeCompare(a.triggeredAt));
    }
    if (!allowedCategories?.alerts) return [];
    const cats: string[] = [];
    if (allowedCategories.activity) cats.push('activity');
    if (allowedCategories.heart) cats.push('heart');
    if (allowedCategories.sleep) cats.push('sleep');
    if (allowedCategories.body) cats.push('body');
    if (cats.length === 0) return [];
    const snap = await getDocs(query(colRef, where('category', 'in', cats), limit(100)));
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<AlertEvent, 'id'>), id: d.id }))
      .sort((a, b) => b.triggeredAt.localeCompare(a.triggeredAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${memberId}/alerts`);
  }
}

export async function acknowledgeAlert(uid: string, alertId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'members', uid, 'alerts', alertId), {
      acknowledged: true,
      acknowledgedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `members/${uid}/alerts/${alertId}`);
  }
}

export async function listFlags(
  memberId: string,
  isSelf: boolean,
  allowedCategories?: ViewerCategories
): Promise<HealthFlag[]> {
  try {
    const colRef = collection(db, 'members', memberId, 'flags');
    if (isSelf) {
      const snap = await getDocs(query(colRef, limit(100)));
      return snap.docs
        .map((d) => ({ ...(d.data() as Omit<HealthFlag, 'id'>), id: d.id }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    const cats: string[] = [];
    if (allowedCategories?.activity) cats.push('activity');
    if (allowedCategories?.heart) cats.push('heart');
    if (allowedCategories?.sleep) cats.push('sleep');
    if (allowedCategories?.body) cats.push('body');
    if (cats.length === 0) return [];
    const snap = await getDocs(query(colRef, where('category', 'in', cats), limit(100)));
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<HealthFlag, 'id'>), id: d.id }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${memberId}/flags`);
  }
}

export async function persistEngineResults(
  uid: string,
  status: EngineStatusDoc,
  flags: Array<Omit<HealthFlag, 'id' | 'ownerId' | 'createdAt'>>,
  alerts: Array<Omit<AlertEvent, 'id' | 'ownerId' | 'acknowledged'>>,
  qualityUpdates: Array<{ id: string; dataQuality: HealthRecord['dataQuality']; qualityNote: string }>
): Promise<void> {
  const now = new Date().toISOString();
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'members', uid, 'engineStatus', 'latest'), stripUndefined(status as unknown as Record<string, unknown>));

    for (const f of flags.slice(0, 50)) {
      const fid = sanitizeIdSegment(f.flagKey);
      batch.set(doc(db, 'members', uid, 'flags', fid), {
        ...f,
        ownerId: uid,
        createdAt: now,
      });
    }
    for (const a of alerts.slice(0, 30)) {
      const aid = sanitizeIdSegment(a.eventKey);
      const ref = doc(db, 'members', uid, 'alerts', aid);
      const existing = await getDoc(ref);
      if (!existing.exists()) {
        batch.set(ref, {
          ...a,
          ownerId: uid,
          acknowledged: false,
        });
      }
    }
    for (const u of qualityUpdates.slice(0, 50)) {
      if (u.dataQuality !== 'ok') {
        batch.update(doc(db, 'members', uid, 'records', u.id), {
          dataQuality: u.dataQuality,
          qualityNote: u.qualityNote,
          updatedAt: now,
        });
      }
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/engineStatus/latest`);
  }
}

export async function getEngineStatus(uid: string): Promise<EngineStatusDoc | null> {
  try {
    const snap = await getDoc(doc(db, 'members', uid, 'engineStatus', 'latest'));
    return snap.exists() ? (snap.data() as EngineStatusDoc) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `members/${uid}/engineStatus/latest`);
  }
}

// ---- Reports (Owner cached; viewers compute dynamically from allowed records) ----
export async function listReports(uid: string): Promise<ReportDoc[]> {
  try {
    const snap = await getDocs(query(collection(db, 'members', uid, 'reports'), limit(30)));
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<ReportDoc, 'id'>), id: d.id }))
      .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${uid}/reports`);
  }
}

export async function saveReport(uid: string, report: Omit<ReportDoc, 'id' | 'ownerId'>): Promise<ReportDoc> {
  const id = sanitizeIdSegment(`${report.kind}_${report.periodKey}`);
  const payload = { ...report, ownerId: uid };
  try {
    await setDoc(doc(db, 'members', uid, 'reports', id), payload);
    return { ...payload, id };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/reports/${id}`);
  }
}

// ---- Family Sharing Invites & ACL Updates ----
export async function listSentInvites(uid: string): Promise<FamilyInvite[]> {
  try {
    const q = query(collection(db, 'invites'), where('fromUid', '==', uid), limit(30));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<FamilyInvite, 'id'>), id: d.id }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invites');
  }
}

export async function listIncomingInvites(email: string): Promise<FamilyInvite[]> {
  try {
    const q = query(collection(db, 'invites'), where('toEmail', '==', email.toLowerCase()), limit(30));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<FamilyInvite, 'id'>), id: d.id }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'invites');
  }
}

export async function createFamilyInvite(user: User, toEmail: string): Promise<FamilyInvite> {
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 86400000);
  const id = `inv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const payload: Omit<FamilyInvite, 'id'> = {
    fromUid: user.uid,
    fromName: user.displayName || user.email?.split('@')[0] || 'Member',
    fromEmail: (user.email || '').toLowerCase(),
    toEmail: toEmail.trim().toLowerCase(),
    status: 'pending',
    createdAt: now.toISOString(),
    expiresAt: expires.toISOString(),
  };
  try {
    await setDoc(doc(db, 'invites', id), payload);
    await addAuditLog(user.uid, 'invite_sent', payload.toEmail, `Sent 7-day sharing invite to ${payload.toEmail}.`);
    return { ...payload, id };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `invites/${id}`);
  }
}

export async function acceptFamilyInvite(invite: FamilyInvite, user: User): Promise<void> {
  if (new Date(invite.expiresAt).getTime() < Date.now()) {
    throw new Error('This invitation has expired.');
  }
  try {
    await updateDoc(doc(db, 'invites', invite.id), {
      status: 'accepted',
      acceptedByUid: user.uid,
      acceptedByName: user.displayName || user.email?.split('@')[0] || 'Adult viewer',
      acceptedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `invites/${invite.id}`);
  }
}

export async function revokeInvite(uid: string, invite: FamilyInvite): Promise<void> {
  try {
    await updateDoc(doc(db, 'invites', invite.id), { status: 'revoked' });
    await addAuditLog(uid, 'invite_revoked', invite.toEmail, `Revoked invitation for ${invite.toEmail}.`);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `invites/${invite.id}`);
  }
}

export async function upsertViewerPermissions(
  member: MemberDoc,
  viewerUid: string,
  viewerEmail: string,
  viewerName: string,
  categories: ViewerCategories
): Promise<MemberDoc> {
  const now = new Date().toISOString();
  const nextViewers = {
    ...member.viewers,
    [viewerUid]: {
      uid: viewerUid,
      email: viewerEmail,
      name: viewerName,
      grantedAt: member.viewers[viewerUid]?.grantedAt || now,
      updatedAt: now,
      categories,
    },
  };
  const nextViewerUids = Array.from(new Set(Object.keys(nextViewers)));
  const updated: MemberDoc = {
    ...member,
    viewers: nextViewers,
    viewerUids: nextViewerUids,
    updatedAt: now,
  };
  try {
    await updateDoc(doc(db, 'members', member.uid), {
      viewers: nextViewers,
      viewerUids: nextViewerUids,
      updatedAt: now,
    });
    const enabled = Object.entries(categories)
      .filter(([, v]) => v)
      .map(([k]) => k.replace('_', ' '))
      .join(', ');
    await addAuditLog(
      member.uid,
      'viewer_updated',
      viewerEmail,
      enabled ? `Shared with ${viewerName}: ${enabled}.` : `All categories turned off for ${viewerName}.`
    );
    return updated;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `members/${member.uid}`);
  }
}

export async function removeViewerAccess(member: MemberDoc, viewerUid: string): Promise<MemberDoc> {
  const now = new Date().toISOString();
  const removed = member.viewers[viewerUid];
  const nextViewers = { ...member.viewers };
  delete nextViewers[viewerUid];
  const nextViewerUids = Object.keys(nextViewers);
  const updated: MemberDoc = {
    ...member,
    viewers: nextViewers,
    viewerUids: nextViewerUids,
    updatedAt: now,
  };
  try {
    await updateDoc(doc(db, 'members', member.uid), {
      viewers: nextViewers,
      viewerUids: nextViewerUids,
      updatedAt: now,
    });
    await addAuditLog(
      member.uid,
      'viewer_revoked',
      removed?.email,
      `Immediately revoked all access for ${removed?.name || viewerUid}.`
    );
    return updated;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `members/${member.uid}`);
  }
}

// ---- Audit Log ----
export async function listAuditLog(uid: string): Promise<AuditLogEntry[]> {
  try {
    const snap = await getDocs(query(collection(db, 'members', uid, 'auditLog'), limit(100)));
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<AuditLogEntry, 'id'>), id: d.id }))
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${uid}/auditLog`);
  }
}

export async function addAuditLog(
  uid: string,
  action: string,
  targetEmail: string | undefined,
  detail: string
): Promise<void> {
  const id = `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const payload = stripUndefined({
    ownerId: uid,
    action,
    targetEmail,
    detail,
    timestamp: new Date().toISOString(),
  } as unknown as Record<string, unknown>);
  try {
    await setDoc(doc(db, 'members', uid, 'auditLog', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `members/${uid}/auditLog/${id}`);
  }
}

// ---- Device Connection History ----
export async function listDeviceHistory(uid: string): Promise<DeviceHistoryEntry[]> {
  try {
    const snap = await getDocs(query(collection(db, 'members', uid, 'deviceHistory'), limit(50)));
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<DeviceHistoryEntry, 'id'>), id: d.id }))
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${uid}/deviceHistory`);
  }
}

export async function addDeviceHistory(
  uid: string,
  deviceName: string,
  event: DeviceHistoryEntry['event'],
  detail: string
): Promise<DeviceHistoryEntry> {
  const id = `dev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const payload: Omit<DeviceHistoryEntry, 'id'> = {
    ownerId: uid,
    deviceName: deviceName || 'Bluetooth Heart Rate Monitor',
    event,
    detail,
    timestamp: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, 'members', uid, 'deviceHistory', id), payload);
    return { ...payload, id };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `members/${uid}/deviceHistory/${id}`);
  }
}

// ---- WhatsApp Recipient Prefs ----
export async function listWhatsappPrefs(uid: string): Promise<WhatsappPref[]> {
  try {
    const snap = await getDocs(query(collection(db, 'members', uid, 'whatsappPrefs'), limit(20)));
    return snap.docs.map((d) => ({ ...(d.data() as Omit<WhatsappPref, 'id'>), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `members/${uid}/whatsappPrefs`);
  }
}

export async function saveWhatsappPref(
  uid: string,
  pref: Omit<WhatsappPref, 'id' | 'ownerId' | 'updatedAt'>,
  existingId?: string
): Promise<WhatsappPref> {
  const id = existingId || sanitizeIdSegment(pref.phoneE164.replace('+', 'wa_'));
  const payload: Omit<WhatsappPref, 'id'> = {
    ...pref,
    ownerId: uid,
    updatedAt: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, 'members', uid, 'whatsappPrefs', id), payload);
    return { ...payload, id };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `members/${uid}/whatsappPrefs/${id}`);
  }
}

export async function deleteWhatsappPref(uid: string, id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'members', uid, 'whatsappPrefs', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `members/${uid}/whatsappPrefs/${id}`);
  }
}

// ---- Complete Account Data Deletion (Prompt 10) ----
export async function deleteAllUserFirestoreData(uid: string): Promise<void> {
  const subcollections = [
    'private',
    'settings',
    'records',
    'medicalRecords',
    'medications',
    'medicationLogs',
    'alertRules',
    'alerts',
    'flags',
    'reports',
    'auditLog',
    'deviceHistory',
    'engineStatus',
    'whatsappPrefs',
  ];

  for (const sub of subcollections) {
    const snap = await getDocs(query(collection(db, 'members', uid, sub), limit(500)));
    for (const d of snap.docs) {
      await deleteDoc(d.ref);
    }
  }

  const invSnap = await getDocs(query(collection(db, 'invites'), where('fromUid', '==', uid), limit(100)));
  for (const d of invSnap.docs) {
    await deleteDoc(d.ref);
  }

  await deleteDoc(doc(db, 'members', uid));
}
