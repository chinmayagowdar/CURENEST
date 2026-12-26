import { HealthRecord } from './health';

export interface InspectedColumn {
  name: string;
  type: string;
  notnull: boolean;
  pk: boolean;
}

export interface InspectedTable {
  name: string;
  rowCount: number;
  columns: InspectedColumn[];
}

export interface InspectedSchemaReport {
  dbFileName: string;
  dbSizeBytes: number;
  sqliteUserVersion: number | null;
  tables: InspectedTable[];
  mappingNotes: string[];
  warnings: string[];
}

export type ParsedRecordDraft = Omit<
  HealthRecord,
  'ownerId' | 'recordedAt' | 'updatedAt' | 'syncedAt'
>;

export interface HealthConnectPreview {
  fileName: string;
  fileSizeBytes: number;
  schema: InspectedSchemaReport;
  records: ParsedRecordDraft[];
  counts: {
    steps: number;
    heartRateSummaries: number;
    heartRateRawSamples: number;
    sleepSessions: number;
    skippedInvalid: number;
  };
  dateRange: {
    earliestIso: string | null;
    latestIso: string | null;
  };
  sourceApps: Array<{
    sourceApp: string;
    steps: number;
    heartRate: number;
    sleep: number;
  }>;
}

export type WorkerProgressStage =
  | 'reading_zip'
  | 'extracting_db'
  | 'inspecting_schema'
  | 'parsing_records'
  | 'complete';

export type WorkerOutMessage =
  | { type: 'progress'; stage: WorkerProgressStage; message: string; percent: number }
  | { type: 'schema'; schema: InspectedSchemaReport }
  | { type: 'result'; preview: HealthConnectPreview }
  | { type: 'error'; message: string; schema?: InspectedSchemaReport };
