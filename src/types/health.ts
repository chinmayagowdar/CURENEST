export type MetricType = 'heart_rate' | 'steps' | 'sleep' | 'weight' | 'blood_pressure';
export type HealthCategory = 'activity' | 'heart' | 'sleep' | 'body';
export type ShareCategory = HealthCategory | 'medical_records' | 'alerts';
export type SourceType = 'device' | 'manual' | 'bluetooth' | 'ai_extracted' | 'sample';
export type CanonicalUnit = 'bpm' | 'steps' | 'min' | 'kg' | 'mmHg';
export type DataQuality = 'ok' | 'suspicious' | 'flagged' | 'duplicate_ignored';
export type ThemePreference = 'light' | 'dark' | 'system';
export type UnitSystem = 'metric' | 'imperial';

export type NavPage =
  | 'overview'
  | 'profile'
  | 'vitals'
  | 'activity'
  | 'reports'
  | 'records'
  | 'medications'
  | 'assistant'
  | 'family'
  | 'devices'
  | 'alerts'
  | 'settings';

export interface ViewerCategories {
  activity: boolean;
  heart: boolean;
  sleep: boolean;
  body: boolean;
  medical_records: boolean;
  alerts: boolean;
}

export interface ViewerEntry {
  uid: string;
  email: string;
  name: string;
  grantedAt: string;
  updatedAt: string;
  categories: ViewerCategories;
}

export interface MemberDoc {
  uid: string;
  name: string;
  email: string;
  photoURL?: string;
  viewers: Record<string, ViewerEntry>;
  viewerUids: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PrivateProfile {
  ownerId: string;
  name: string;
  dob?: string;
  ageYears?: number;
  gender?: string;
  heightCm?: number;
  weightKg?: number;
  bloodGroup?: string;
  allergies?: string;
  conditions?: string;
  surgeries?: string;
  familyHistory?: string;
  currentMedicines?: string;
  sleepRoutine?: string;
  activityRoutine?: string;
  mealsRoutine?: string;
  waterIntake?: string;
  stressLevel?: string;
  workStudyRoutine?: string;
  currentSymptoms?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  emergencyContactRelation?: string;
  updatedAt: string;
}

export interface SleepStages {
  deep?: number;
  light?: number;
  rem?: number;
  awake?: number;
}

export interface HealthRecord {
  id: string;
  ownerId: string;
  metricType: MetricType;
  category: HealthCategory;
  value: number;
  systolic?: number;
  diastolic?: number;
  unit: CanonicalUnit;
  startTime: string;
  endTime: string;
  wakeDate?: string;
  sourceType: SourceType;
  sourceApp: string;
  sourceDevice?: string;
  externalId: string;
  recordedAt: string;
  updatedAt: string;
  syncedAt: string;
  dataQuality: DataQuality;
  qualityNote?: string;
  deleted: boolean;
  sleepStages?: SleepStages;
  metadata?: Record<string, string | number | boolean>;
}

export interface ConsentEntry {
  granted: boolean;
  updatedAt: string;
}

export type ConsentKey = 'aiAssistant' | 'ocrExtraction' | 'analytics' | 'whatsappAlerts';

export interface MemberSettings {
  ownerId: string;
  theme: ThemePreference;
  unitSystem: UnitSystem;
  timezone: string;
  stepGoal?: number;
  preferredSource: Partial<Record<MetricType, string>>;
  consents: Partial<Record<ConsentKey, ConsentEntry>>;
  aiUsageDate?: string;
  aiUsageCount?: number;
  updatedAt: string;
}

export interface FamilyInvite {
  id: string;
  fromUid: string;
  fromName: string;
  fromEmail: string;
  toEmail: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  acceptedByUid?: string;
  acceptedByName?: string;
  acceptedAt?: string;
  createdAt: string;
  expiresAt: string;
}

export type MedicalDocType =
  | 'visit'
  | 'diagnosis'
  | 'lab_report'
  | 'prescription'
  | 'vaccination'
  | 'surgery'
  | 'allergy'
  | 'certificate'
  | 'discharge_summary'
  | 'other';

export interface MedicalDocVersion {
  title: string;
  type: MedicalDocType;
  date: string;
  doctor?: string;
  hospital?: string;
  notes: string;
  savedAt: string;
}

export interface OcrExtractedPayload {
  documentType?: string;
  patientName?: string;
  date?: string;
  doctor?: string;
  hospital?: string;
  prescriptionText?: string;
  handwritingWarning?: boolean;
  tests?: Array<{
    name: string;
    value: string;
    unit: string;
    referenceRange: string;
    unclear: boolean;
  }>;
  medications?: Array<{
    name: string;
    strength: string;
    dose: string;
    times: string;
    unclear: boolean;
  }>;
}

export interface MedicalDocument {
  id: string;
  ownerId: string;
  type: MedicalDocType;
  title: string;
  date: string;
  doctor?: string;
  hospital?: string;
  notes: string;
  tags: string[];
  followUpDate?: string;
  attachmentName?: string;
  attachmentMime?: string;
  attachmentSize?: number;
  attachmentPreviewDataUrl?: string;
  extractedData?: OcrExtractedPayload;
  sourceType: 'manual' | 'ai_extracted';
  versions: MedicalDocVersion[];
  deleted: boolean;
  deletedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Medication {
  id: string;
  ownerId: string;
  name: string;
  strength?: string;
  dose: string;
  times: string[];
  startDate: string;
  endDate?: string;
  notes?: string;
  sourceType: 'manual' | 'ai_extracted';
  createdAt: string;
  updatedAt: string;
}

export interface MedicationLog {
  id: string;
  ownerId: string;
  medicationId: string;
  medicationName: string;
  scheduledDate: string;
  scheduledTime: string;
  status: 'taken' | 'skipped';
  recordedAt: string;
}

export type AlertRuleMetric =
  | 'heart_rate'
  | 'steps'
  | 'sleep'
  | 'weight'
  | 'blood_pressure_systolic'
  | 'blood_pressure_diastolic';

export interface AlertRule {
  id: string;
  ownerId: string;
  metricType: AlertRuleMetric;
  category: HealthCategory;
  condition: 'above' | 'below';
  limit: number;
  repeatCount: number;
  windowHours: number;
  enabled: boolean;
  createdAt: string;
}

export interface AlertEvent {
  id: string;
  ownerId: string;
  ruleId: string;
  eventKey: string;
  category: HealthCategory;
  metricType: string;
  summary: string;
  acknowledged: boolean;
  acknowledgedAt?: string;
  triggeredAt: string;
}

export interface HealthFlag {
  id: string;
  ownerId: string;
  flagKey: string;
  category: HealthCategory | 'system';
  type: 'range' | 'missing_data' | 'duplicate' | 'rule_match' | 'processing_error';
  message: string;
  date: string;
  createdAt: string;
}

export interface ReportDoc {
  id: string;
  ownerId: string;
  kind: 'daily' | 'weekly';
  periodKey: string;
  timezone: string;
  sections: Record<string, unknown>;
  generatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  ownerId: string;
  action: string;
  targetEmail?: string;
  detail: string;
  timestamp: string;
}

export interface DeviceHistoryEntry {
  id: string;
  ownerId: string;
  deviceName: string;
  event: 'connected' | 'disconnected' | 'reconnected' | 'error' | 'reading_saved';
  detail: string;
  timestamp: string;
}

export interface EngineStatusDoc {
  ownerId: string;
  status: 'ok' | 'warning' | 'error';
  lastRunAt: string;
  processedCount: number;
  flagsCreated: number;
  alertsTriggered: number;
  lastError?: string;
}

export interface WhatsappPref {
  id: string;
  ownerId: string;
  phoneE164: string;
  recipientName: string;
  optedIn: boolean;
  verified: boolean;
  updatedAt: string;
}

export interface ActiveMemberContext {
  uid: string;
  name: string;
  email: string;
  isSelf: boolean;
  isDemo: boolean;
  allowedCategories: ViewerCategories;
}

export interface DemoAdult {
  uid: string;
  name: string;
  email: string;
  profile: PrivateProfile;
  records: HealthRecord[];
  medicalRecords: MedicalDocument[];
  medications: Medication[];
  medicationLogs: MedicationLog[];
  alertRules: AlertRule[];
  alerts: AlertEvent[];
  flags: HealthFlag[];
  auditLog: AuditLogEntry[];
  deviceHistory: DeviceHistoryEntry[];
  stepGoal: number;
}
