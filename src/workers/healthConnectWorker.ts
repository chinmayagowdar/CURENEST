/// <reference lib="webworker" />
import JSZip from 'jszip';
import initSqlJs, { Database, SqlValue } from 'sql.js';
import {
  HealthConnectPreview,
  InspectedColumn,
  InspectedSchemaReport,
  InspectedTable,
  ParsedRecordDraft,
  WorkerOutMessage,
} from '../types/healthConnect';
import { buildRecordId, formatLocalDateKey, sanitizeIdSegment } from '../lib/units';

const MAX_DB_BYTES = 250 * 1024 * 1024; // 250 MB safety limit against zip bombs
const SQLITE_MAGIC = 'SQLite format 3\0';

function post(msg: WorkerOutMessage) {
  self.postMessage(msg);
}

function isSqliteHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  for (let i = 0; i < 16; i++) {
    if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function findCol(cols: InspectedColumn[], candidates: string[]): string | null {
  const lowerMap = new Map(cols.map((c) => [c.name.toLowerCase(), c.name]));
  for (const cand of candidates) {
    const exact = lowerMap.get(cand.toLowerCase());
    if (exact) return exact;
  }
  return null;
}

/** Normalize Health Connect / SQLite numeric timestamp to epoch milliseconds. */
function toEpochMs(raw: SqlValue): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      return toEpochMs(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  if (raw > 1e17) return Math.round(raw / 1e6); // nanoseconds
  if (raw > 1e14) return Math.round(raw / 1e3); // microseconds
  if (raw > 1e11) return Math.round(raw); // milliseconds
  if (raw > 1e8) return Math.round(raw * 1000); // seconds
  return null;
}

/** Convert Health Connect zone offset (seconds east of UTC, or ISO string) into a YYYY-MM-DD local date key. */
function epochToLocalDateKey(epochMs: number, zoneOffsetRaw: SqlValue, fallbackTimezone: string): string {
  if (typeof zoneOffsetRaw === 'number' && Number.isFinite(zoneOffsetRaw) && Math.abs(zoneOffsetRaw) <= 18 * 3600) {
    const shifted = new Date(epochMs + zoneOffsetRaw * 1000);
    if (!Number.isNaN(shifted.getTime())) {
      return shifted.toISOString().slice(0, 10);
    }
  }
  return formatLocalDateKey(new Date(epochMs).toISOString(), fallbackTimezone);
}

function queryRows(db: Database, sql: string): Array<Record<string, SqlValue>> {
  const res = db.exec(sql);
  if (!res || res.length === 0) return [];
  const { columns, values } = res[0];
  return values.map((row) => {
    const obj: Record<string, SqlValue> = {};
    for (let i = 0; i < columns.length; i++) {
      obj[columns[i]] = row[i];
    }
    return obj;
  });
}

function inspectSchema(
  db: Database,
  dbFileName: string,
  dbSizeBytes: number
): InspectedSchemaReport {
  let sqliteUserVersion: number | null = null;
  try {
    const ver = queryRows(db, 'PRAGMA user_version;');
    if (ver[0] && typeof ver[0].user_version === 'number') {
      sqliteUserVersion = ver[0].user_version;
    }
  } catch {
    // Optional pragma
  }

  const masterRows = queryRows(
    db,
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"
  );

  const tables: InspectedTable[] = [];
  for (const row of masterRows) {
    const name = typeof row.name === 'string' ? row.name : '';
    if (!name) continue;
    const infoRows = queryRows(db, `PRAGMA table_info(${quoteIdent(name)});`);
    const columns: InspectedColumn[] = infoRows.map((c) => ({
      name: String(c.name || ''),
      type: String(c.type || ''),
      notnull: Number(c.notnull || 0) === 1,
      pk: Number(c.pk || 0) > 0,
    }));
    let rowCount = 0;
    try {
      const cntRows = queryRows(db, `SELECT COUNT(*) AS cnt FROM ${quoteIdent(name)};`);
      rowCount = Number(cntRows[0]?.cnt || 0);
    } catch {
      rowCount = 0;
    }
    tables.push({ name, rowCount, columns });
  }

  return {
    dbFileName,
    dbSizeBytes,
    sqliteUserVersion,
    tables,
    mappingNotes: [],
    warnings: [],
  };
}

function cleanAppLabel(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return 'health_connect';
  return raw.trim().slice(0, 60);
}

function buildAppLookup(
  db: Database,
  tables: InspectedTable[],
  mappingNotes: string[]
): Map<string, { label: string; packageName: string }> {
  const map = new Map<string, { label: string; packageName: string }>();
  const appTable = tables.find(
    (t) =>
      t.name.toLowerCase().includes('application_info') ||
      t.name.toLowerCase().includes('app_info')
  );
  if (!appTable) {
    mappingNotes.push('No application info table found; source app names will fall back to record columns or "health_connect".');
    return map;
  }

  const idCol = findCol(appTable.columns, ['row_id', 'id', '_id']);
  const pkgCol = findCol(appTable.columns, ['package_name', 'package', 'app_package']);
  const nameCol = findCol(appTable.columns, ['app_name', 'name', 'label']);
  if (!idCol || (!pkgCol && !nameCol)) {
    mappingNotes.push(`Found "${appTable.name}" but could not match ID/name columns.`);
    return map;
  }

  const selectCols = [idCol, pkgCol, nameCol].filter((c): c is string => Boolean(c)).map(quoteIdent).join(', ');
  const rows = queryRows(db, `SELECT ${selectCols} FROM ${quoteIdent(appTable.name)};`);
  for (const r of rows) {
    const id = String(r[idCol] ?? '');
    const pkg = pkgCol && r[pkgCol] ? String(r[pkgCol]) : '';
    const appName = nameCol && r[nameCol] ? String(r[nameCol]) : '';
    const label = cleanAppLabel(appName || pkg || 'health_connect');
    if (id) map.set(id, { label, packageName: pkg });
  }
  mappingNotes.push(
    `Source apps: mapped "${appTable.name}" (${[idCol, pkgCol, nameCol].filter(Boolean).join(', ')}) — ${map.size} apps.`
  );
  return map;
}

function buildDeviceLookup(
  db: Database,
  tables: InspectedTable[],
  mappingNotes: string[]
): Map<string, string> {
  const map = new Map<string, string>();
  const devTable = tables.find((t) => t.name.toLowerCase().includes('device_info'));
  if (!devTable) return map;

  const idCol = findCol(devTable.columns, ['row_id', 'id', '_id']);
  const mfgCol = findCol(devTable.columns, ['manufacturer', 'brand']);
  const modelCol = findCol(devTable.columns, ['model', 'name']);
  if (!idCol || (!mfgCol && !modelCol)) return map;

  const selectCols = [idCol, mfgCol, modelCol].filter((c): c is string => Boolean(c)).map(quoteIdent).join(', ');
  const rows = queryRows(db, `SELECT ${selectCols} FROM ${quoteIdent(devTable.name)};`);
  for (const r of rows) {
    const id = String(r[idCol] ?? '');
    const parts = [mfgCol ? r[mfgCol] : null, modelCol ? r[modelCol] : null]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((s) => s.trim());
    if (id && parts.length > 0) {
      map.set(id, parts.join(' ').slice(0, 100));
    }
  }
  mappingNotes.push(`Devices: mapped "${devTable.name}" (${map.size} devices).`);
  return map;
}

function resolveAppAndDevice(
  row: Record<string, SqlValue>,
  cols: InspectedColumn[],
  appMap: Map<string, { label: string; packageName: string }>,
  devMap: Map<string, string>
): { sourceApp: string; packageName: string; sourceDevice?: string } {
  const appIdCol = findCol(cols, ['app_info_id', 'data_origin_id', 'app_id']);
  const directAppCol = findCol(cols, ['package_name', 'data_origin', 'source_app', 'app_name']);
  const devIdCol = findCol(cols, ['device_info_id', 'device_id']);

  let sourceApp = 'health_connect';
  let packageName = '';

  if (appIdCol && row[appIdCol] !== null && row[appIdCol] !== undefined) {
    const hit = appMap.get(String(row[appIdCol]));
    if (hit) {
      sourceApp = hit.label;
      packageName = hit.packageName;
    } else {
      sourceApp = cleanAppLabel(`hc_app_${String(row[appIdCol])}`);
    }
  } else if (directAppCol && typeof row[directAppCol] === 'string' && row[directAppCol]) {
    packageName = String(row[directAppCol]);
    sourceApp = cleanAppLabel(packageName);
  }

  let sourceDevice: string | undefined;
  if (devIdCol && row[devIdCol] !== null && row[devIdCol] !== undefined) {
    sourceDevice = devMap.get(String(row[devIdCol]));
  }

  return { sourceApp, packageName, sourceDevice };
}

function parseSteps(
  db: Database,
  tables: InspectedTable[],
  appMap: Map<string, { label: string; packageName: string }>,
  devMap: Map<string, string>,
  mappingNotes: string[],
  warnings: string[]
): { records: ParsedRecordDraft[]; skipped: number } {
  const stepsTable = tables.find((t) => {
    const n = t.name.toLowerCase();
    return (
      n.includes('step') &&
      !n.includes('cadence') &&
      !n.includes('series') &&
      !n.includes('metadata')
    );
  });
  if (!stepsTable) {
    warnings.push('No steps table was detected in this SQLite database.');
    return { records: [], skipped: 0 };
  }

  const startCol = findCol(stepsTable.columns, ['start_time', 'start_time_millis', 'start_epoch_millis', 'start']);
  const endCol = findCol(stepsTable.columns, ['end_time', 'end_time_millis', 'end_epoch_millis', 'end']);
  const countCol = findCol(stepsTable.columns, ['count', 'steps', 'step_count', 'value']);
  const zoneCol = findCol(stepsTable.columns, ['start_zone_offset', 'end_zone_offset', 'zone_offset']);

  if (!startCol || !endCol || !countCol) {
    warnings.push(
      `Found steps table "${stepsTable.name}", but expected time/count columns were missing (${stepsTable.columns.map((c) => c.name).join(', ')}).`
    );
    return { records: [], skipped: 0 };
  }

  mappingNotes.push(
    `Steps: reading "${stepsTable.name}" (${startCol}, ${endCol}, ${countCol}${zoneCol ? `, ${zoneCol}` : ''}).`
  );

  const rows = queryRows(db, `SELECT * FROM ${quoteIdent(stepsTable.name)};`);
  const records: ParsedRecordDraft[] = [];
  let skipped = 0;

  for (const row of rows) {
    const startMs = toEpochMs(row[startCol]);
    const endMs = toEpochMs(row[endCol]);
    const rawCount = Number(row[countCol]);
    if (startMs === null || endMs === null || endMs < startMs || !Number.isFinite(rawCount) || rawCount < 0 || rawCount > 200000) {
      skipped++;
      continue;
    }

    const { sourceApp, packageName, sourceDevice } = resolveAppAndDevice(row, stepsTable.columns, appMap, devMap);
    const externalId = `hc_steps_${startMs}_${endMs}`;
    const id = buildRecordId(sourceApp, externalId);
    const metadata: Record<string, string | number | boolean> = {};
    if (packageName) metadata.packageName = packageName.slice(0, 120);
    if (zoneCol && typeof row[zoneCol] === 'number') metadata.zoneOffsetSec = row[zoneCol] as number;

    records.push({
      id,
      metricType: 'steps',
      category: 'activity',
      value: Math.round(rawCount),
      unit: 'steps',
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      sourceType: 'device',
      sourceApp,
      sourceDevice,
      externalId,
      dataQuality: 'ok',
      deleted: false,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    });
  }

  return { records, skipped };
}

function parseHeartRate(
  db: Database,
  tables: InspectedTable[],
  appMap: Map<string, { label: string; packageName: string }>,
  devMap: Map<string, string>,
  mappingNotes: string[],
  warnings: string[]
): { records: ParsedRecordDraft[]; rawSamples: number; skipped: number } {
  const seriesTable = tables.find((t) => {
    const n = t.name.toLowerCase();
    return n.includes('heart_rate') && (n.includes('series') || n.includes('sample'));
  });
  const parentTable = tables.find((t) => {
    const n = t.name.toLowerCase();
    return n.includes('heart_rate') && !n.includes('series') && !n.includes('sample') && !n.includes('metadata');
  });

  if (!seriesTable && !parentTable) {
    warnings.push('No heart rate table was detected in this SQLite database.');
    return { records: [], rawSamples: 0, skipped: 0 };
  }

  interface MinuteBucket {
    sourceApp: string;
    packageName: string;
    sourceDevice?: string;
    minuteIso: string; // YYYY-MM-DDTHH:mm
    sum: number;
    min: number;
    max: number;
    count: number;
    firstMs: number;
    lastMs: number;
  }

  const buckets = new Map<string, MinuteBucket>();
  let rawSamples = 0;
  let skipped = 0;

  const pushSample = (
    epochMs: number,
    bpm: number,
    sourceApp: string,
    packageName: string,
    sourceDevice?: string
  ) => {
    if (!Number.isFinite(bpm) || bpm < 25 || bpm > 240) {
      skipped++;
      return;
    }
    rawSamples++;
    const minuteIso = new Date(epochMs).toISOString().slice(0, 16);
    const key = `${sanitizeIdSegment(sourceApp)}::${minuteIso}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.sum += bpm;
      existing.min = Math.min(existing.min, bpm);
      existing.max = Math.max(existing.max, bpm);
      existing.count += 1;
      existing.firstMs = Math.min(existing.firstMs, epochMs);
      existing.lastMs = Math.max(existing.lastMs, epochMs);
    } else {
      buckets.set(key, {
        sourceApp,
        packageName,
        sourceDevice,
        minuteIso,
        sum: bpm,
        min: bpm,
        max: bpm,
        count: 1,
        firstMs: epochMs,
        lastMs: epochMs,
      });
    }
  };

  if (seriesTable) {
    const timeCol = findCol(seriesTable.columns, ['epoch_millis', 'time', 'timestamp', 'sample_time', 'start_time']);
    const bpmCol = findCol(seriesTable.columns, ['beats_per_minute', 'bpm', 'value', 'heart_rate']);
    const fkCol = findCol(seriesTable.columns, ['parent_key', 'heart_rate_record_id', 'record_id', 'parent_id']);

    if (!timeCol || !bpmCol) {
      warnings.push(
        `Found heart rate series table "${seriesTable.name}", but expected time/bpm columns were missing (${seriesTable.columns.map((c) => c.name).join(', ')}).`
      );
      return { records: [], rawSamples: 0, skipped: 0 };
    }

    // Build parent lookup to recover sourceApp & sourceDevice
    const parentMeta = new Map<string, { sourceApp: string; packageName: string; sourceDevice?: string }>();
    if (parentTable && fkCol) {
      const pkCol = findCol(parentTable.columns, ['row_id', 'id', '_id']);
      if (pkCol) {
        const pRows = queryRows(db, `SELECT * FROM ${quoteIdent(parentTable.name)};`);
        for (const pr of pRows) {
          const pk = String(pr[pkCol] ?? '');
          if (pk) {
            parentMeta.set(pk, resolveAppAndDevice(pr, parentTable.columns, appMap, devMap));
          }
        }
        mappingNotes.push(
          `Heart rate: joined "${seriesTable.name}" (${fkCol} → ${parentTable.name}.${pkCol}, ${timeCol}, ${bpmCol}), summarised per minute.`
        );
      } else {
        mappingNotes.push(
          `Heart rate: reading "${seriesTable.name}" (${timeCol}, ${bpmCol}), summarised per minute.`
        );
      }
    } else {
      mappingNotes.push(
        `Heart rate: reading "${seriesTable.name}" (${timeCol}, ${bpmCol}), summarised per minute.`
      );
    }

    const sRows = queryRows(db, `SELECT * FROM ${quoteIdent(seriesTable.name)};`);
    for (const row of sRows) {
      const epochMs = toEpochMs(row[timeCol]);
      const bpm = Number(row[bpmCol]);
      if (epochMs === null) {
        skipped++;
        continue;
      }
      const pInfo = fkCol && row[fkCol] !== null && row[fkCol] !== undefined
        ? parentMeta.get(String(row[fkCol]))
        : undefined;
      pushSample(
        epochMs,
        bpm,
        pInfo?.sourceApp || 'health_connect',
        pInfo?.packageName || '',
        pInfo?.sourceDevice
      );
    }
  } else if (parentTable) {
    const timeCol = findCol(parentTable.columns, ['epoch_millis', 'start_time', 'end_time', 'time']);
    const bpmCol = findCol(parentTable.columns, ['beats_per_minute', 'bpm', 'value']);
    if (!timeCol || !bpmCol) {
      warnings.push(
        `Found heart rate table "${parentTable.name}", but expected time/bpm columns were missing (${parentTable.columns.map((c) => c.name).join(', ')}).`
      );
      return { records: [], rawSamples: 0, skipped: 0 };
    }
    mappingNotes.push(
      `Heart rate: reading "${parentTable.name}" (${timeCol}, ${bpmCol}), summarised per minute.`
    );
    const rows = queryRows(db, `SELECT * FROM ${quoteIdent(parentTable.name)};`);
    for (const row of rows) {
      const epochMs = toEpochMs(row[timeCol]);
      const bpm = Number(row[bpmCol]);
      if (epochMs === null) {
        skipped++;
        continue;
      }
      const { sourceApp, packageName, sourceDevice } = resolveAppAndDevice(row, parentTable.columns, appMap, devMap);
      pushSample(epochMs, bpm, sourceApp, packageName, sourceDevice);
    }
  }

  const records: ParsedRecordDraft[] = [];
  for (const b of buckets.values()) {
    const minuteCompact = b.minuteIso.replace(/[^0-9]/g, '');
    const externalId = `hc_hr_${minuteCompact}`;
    const id = buildRecordId(b.sourceApp, externalId);
    const avg = Math.round(b.sum / b.count);
    const metadata: Record<string, string | number | boolean> = {
      rawSamples: b.count,
      minBpm: Math.round(b.min),
      maxBpm: Math.round(b.max),
    };
    if (b.packageName) metadata.packageName = b.packageName.slice(0, 120);

    records.push({
      id,
      metricType: 'heart_rate',
      category: 'heart',
      value: avg,
      unit: 'bpm',
      startTime: new Date(b.firstMs).toISOString(),
      endTime: new Date(b.lastMs).toISOString(),
      sourceType: 'device',
      sourceApp: b.sourceApp,
      sourceDevice: b.sourceDevice,
      externalId,
      dataQuality: 'ok',
      deleted: false,
      metadata,
    });
  }

  return { records, rawSamples, skipped };
}

function mapSleepStageCode(codeRaw: SqlValue): 'deep' | 'light' | 'rem' | 'awake' | null {
  if (typeof codeRaw === 'string') {
    const s = codeRaw.toLowerCase();
    if (s.includes('deep')) return 'deep';
    if (s.includes('rem')) return 'rem';
    if (s.includes('light') || s.includes('sleep')) return 'light';
    if (s.includes('awake') || s.includes('out')) return 'awake';
  }
  const n = Number(codeRaw);
  // Standard Android Health Connect SleepSessionRecord.STAGE_TYPE_* codes:
  // 1=AWAKE, 2=SLEEPING, 3=OUT_OF_BED, 4=LIGHT, 5=DEEP, 6=REM, 7=AWAKE_IN_BED
  if (n === 5) return 'deep';
  if (n === 6) return 'rem';
  if (n === 4 || n === 2) return 'light';
  if (n === 1 || n === 3 || n === 7) return 'awake';
  return null;
}

function parseSleep(
  db: Database,
  tables: InspectedTable[],
  appMap: Map<string, { label: string; packageName: string }>,
  devMap: Map<string, string>,
  fallbackTimezone: string,
  mappingNotes: string[],
  warnings: string[]
): { records: ParsedRecordDraft[]; skipped: number } {
  const sleepTable = tables.find((t) => {
    const n = t.name.toLowerCase();
    return n.includes('sleep') && !n.includes('stage') && !n.includes('metadata');
  });
  if (!sleepTable) {
    warnings.push('No sleep session table was detected in this SQLite database.');
    return { records: [], skipped: 0 };
  }

  const pkCol = findCol(sleepTable.columns, ['row_id', 'id', '_id']);
  const startCol = findCol(sleepTable.columns, ['start_time', 'start_time_millis', 'start']);
  const endCol = findCol(sleepTable.columns, ['end_time', 'end_time_millis', 'end']);
  const endZoneCol = findCol(sleepTable.columns, ['end_zone_offset', 'start_zone_offset', 'zone_offset']);

  if (!startCol || !endCol) {
    warnings.push(
      `Found sleep table "${sleepTable.name}", but expected start/end time columns were missing (${sleepTable.columns.map((c) => c.name).join(', ')}).`
    );
    return { records: [], skipped: 0 };
  }

  // Optional sleep stages table
  const stageTable = tables.find((t) => {
    const n = t.name.toLowerCase();
    return n.includes('sleep') && n.includes('stage');
  });
  const stagesByParent = new Map<string, { deep: number; light: number; rem: number; awake: number }>();

  if (stageTable && pkCol) {
    const fkCol = findCol(stageTable.columns, ['parent_key', 'sleep_session_record_id', 'sleep_session_id', 'record_id', 'parent_id']);
    const stStart = findCol(stageTable.columns, ['stage_start_time', 'start_time']);
    const stEnd = findCol(stageTable.columns, ['stage_end_time', 'end_time']);
    const stType = findCol(stageTable.columns, ['stage_type', 'type', 'stage']);
    if (fkCol && stStart && stEnd && stType) {
      const sRows = queryRows(db, `SELECT * FROM ${quoteIdent(stageTable.name)};`);
      for (const sr of sRows) {
        const parentKey = String(sr[fkCol] ?? '');
        const a = toEpochMs(sr[stStart]);
        const b = toEpochMs(sr[stEnd]);
        const bucket = mapSleepStageCode(sr[stType]);
        if (!parentKey || a === null || b === null || b <= a || !bucket) continue;
        const mins = (b - a) / 60000;
        const acc = stagesByParent.get(parentKey) || { deep: 0, light: 0, rem: 0, awake: 0 };
        acc[bucket] += mins;
        stagesByParent.set(parentKey, acc);
      }
      mappingNotes.push(
        `Sleep stages: matched "${stageTable.name}" (${fkCol} → ${sleepTable.name}.${pkCol}, ${stType}).`
      );
    }
  }

  mappingNotes.push(
    `Sleep: reading "${sleepTable.name}" (${startCol}, ${endCol}${endZoneCol ? `, ${endZoneCol}` : ''}).`
  );

  const rows = queryRows(db, `SELECT * FROM ${quoteIdent(sleepTable.name)};`);
  const records: ParsedRecordDraft[] = [];
  let skipped = 0;

  for (const row of rows) {
    const startMs = toEpochMs(row[startCol]);
    const endMs = toEpochMs(row[endCol]);
    if (startMs === null || endMs === null || endMs <= startMs) {
      skipped++;
      continue;
    }
    const durationMin = Math.round((endMs - startMs) / 60000);
    if (durationMin < 1 || durationMin > 1440) {
      skipped++;
      continue;
    }

    const { sourceApp, packageName, sourceDevice } = resolveAppAndDevice(row, sleepTable.columns, appMap, devMap);
    const wakeDate = epochToLocalDateKey(endMs, endZoneCol ? row[endZoneCol] : null, fallbackTimezone);
    const externalId = `hc_sleep_${startMs}_${endMs}`;
    const id = buildRecordId(sourceApp, externalId);

    const rawStages = pkCol && row[pkCol] !== null ? stagesByParent.get(String(row[pkCol])) : undefined;
    const sleepStages =
      rawStages && (rawStages.deep + rawStages.light + rawStages.rem + rawStages.awake > 0)
        ? {
            deep: Math.round(rawStages.deep),
            light: Math.round(rawStages.light),
            rem: Math.round(rawStages.rem),
            awake: Math.round(rawStages.awake),
          }
        : undefined;

    const metadata: Record<string, string | number | boolean> = {};
    if (packageName) metadata.packageName = packageName.slice(0, 120);
    if (endZoneCol && typeof row[endZoneCol] === 'number') metadata.zoneOffsetSec = row[endZoneCol] as number;

    records.push({
      id,
      metricType: 'sleep',
      category: 'sleep',
      value: durationMin,
      unit: 'min',
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      wakeDate,
      sourceType: 'device',
      sourceApp,
      sourceDevice,
      externalId,
      dataQuality: 'ok',
      deleted: false,
      ...(sleepStages ? { sleepStages } : {}),
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    });
  }

  return { records, skipped };
}

self.onmessage = async (event: MessageEvent<{ buffer: ArrayBuffer; fileName: string; timezone: string }>) => {
  const { buffer, fileName, timezone } = event.data;
  let db: Database | null = null;
  let inspectedSchema: InspectedSchemaReport | undefined;

  try {
    post({ type: 'progress', stage: 'reading_zip', message: 'Reading Health Connect zip archive in browser...', percent: 15 });

    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(buffer);
    } catch {
      post({
        type: 'error',
        message: 'This file is not a valid .zip archive. Choose the Health Connect export .zip file.',
      });
      return;
    }

    const entries = Object.values(zip.files).filter((f) => !f.dir);
    if (entries.length === 0) {
      post({ type: 'error', message: 'The zip archive is empty.' });
      return;
    }

    post({ type: 'progress', stage: 'extracting_db', message: 'Locating SQLite database inside zip...', percent: 30 });

    // Prefer .db / .sqlite / .sqlite3 entry, otherwise inspect binary entries for SQLite header
    const sortedEntries = [...entries].sort((a, b) => {
      const aScore = /\.(db|sqlite|sqlite3)$/i.test(a.name) ? 0 : 1;
      const bScore = /\.(db|sqlite|sqlite3)$/i.test(b.name) ? 0 : 1;
      return aScore - bScore;
    });

    let dbEntryName = '';
    let dbBytes: Uint8Array | null = null;

    for (const entry of sortedEntries) {
      const bytes = await entry.async('uint8array');
      if (bytes.byteLength > MAX_DB_BYTES) {
        post({
          type: 'error',
          message: `Extracted file "${entry.name}" exceeds the 250 MB browser safety limit.`,
        });
        return;
      }
      if (isSqliteHeader(bytes)) {
        dbEntryName = entry.name;
        dbBytes = bytes;
        break;
      }
    }

    if (!dbBytes) {
      post({
        type: 'error',
        message: `No valid SQLite database found inside "${fileName}". Entries found: ${entries.slice(0, 8).map((e) => e.name).join(', ')}.`,
      });
      return;
    }

    post({ type: 'progress', stage: 'inspecting_schema', message: `Inspecting tables and columns in ${dbEntryName}...`, percent: 50 });

    const SQL = await initSqlJs({
      locateFile: () => '/sql-wasm-browser.wasm',
    });

    try {
      db = new SQL.Database(dbBytes);
    } catch {
      post({
        type: 'error',
        message: `Could not open "${dbEntryName}" as a SQLite database. The file may be corrupted or encrypted.`,
      });
      return;
    }

    inspectedSchema = inspectSchema(db, dbEntryName, dbBytes.byteLength);
    if (inspectedSchema.tables.length === 0) {
      post({
        type: 'error',
        schema: inspectedSchema,
        message: `Database "${dbEntryName}" contains no tables.`,
      });
      return;
    }

    // Emit inspected schema immediately before parsing records
    post({ type: 'schema', schema: inspectedSchema });
    post({ type: 'progress', stage: 'parsing_records', message: 'Parsing steps, per-minute heart rate, and sleep sessions...', percent: 72 });

    const appMap = buildAppLookup(db, inspectedSchema.tables, inspectedSchema.mappingNotes);
    const devMap = buildDeviceLookup(db, inspectedSchema.tables, inspectedSchema.mappingNotes);

    const stepsRes = parseSteps(db, inspectedSchema.tables, appMap, devMap, inspectedSchema.mappingNotes, inspectedSchema.warnings);
    const hrRes = parseHeartRate(db, inspectedSchema.tables, appMap, devMap, inspectedSchema.mappingNotes, inspectedSchema.warnings);
    const sleepRes = parseSleep(db, inspectedSchema.tables, appMap, devMap, timezone, inspectedSchema.mappingNotes, inspectedSchema.warnings);

    const allRecords = [...stepsRes.records, ...hrRes.records, ...sleepRes.records].sort(
      (a, b) => new Date(b.endTime).getTime() - new Date(a.endTime).getTime()
    );

    if (allRecords.length === 0) {
      post({
        type: 'error',
        schema: inspectedSchema,
        message:
          'No valid steps, heart rate, or sleep records were found in this database. Review the inspected tables and columns below.',
      });
      return;
    }

    // Aggregate per-source-app counts & date range
    const appCounts = new Map<string, { sourceApp: string; steps: number; heartRate: number; sleep: number }>();
    let earliestMs = Infinity;
    let latestMs = -Infinity;

    for (const r of allRecords) {
      const s = new Date(r.startTime).getTime();
      const e = new Date(r.endTime).getTime();
      if (!Number.isNaN(s) && s < earliestMs) earliestMs = s;
      if (!Number.isNaN(e) && e > latestMs) latestMs = e;

      const cur = appCounts.get(r.sourceApp) || { sourceApp: r.sourceApp, steps: 0, heartRate: 0, sleep: 0 };
      if (r.metricType === 'steps') cur.steps++;
      else if (r.metricType === 'heart_rate') cur.heartRate++;
      else if (r.metricType === 'sleep') cur.sleep++;
      appCounts.set(r.sourceApp, cur);
    }

    const preview: HealthConnectPreview = {
      fileName,
      fileSizeBytes: buffer.byteLength,
      schema: inspectedSchema,
      records: allRecords,
      counts: {
        steps: stepsRes.records.length,
        heartRateSummaries: hrRes.records.length,
        heartRateRawSamples: hrRes.rawSamples,
        sleepSessions: sleepRes.records.length,
        skippedInvalid: stepsRes.skipped + hrRes.skipped + sleepRes.skipped,
      },
      dateRange: {
        earliestIso: Number.isFinite(earliestMs) ? new Date(earliestMs).toISOString() : null,
        latestIso: Number.isFinite(latestMs) ? new Date(latestMs).toISOString() : null,
      },
      sourceApps: Array.from(appCounts.values()).sort((a, b) => a.sourceApp.localeCompare(b.sourceApp)),
    };

    post({ type: 'progress', stage: 'complete', message: 'Inspection complete. Review preview before saving.', percent: 100 });
    post({ type: 'result', preview });
  } catch (err) {
    post({
      type: 'error',
      schema: inspectedSchema,
      message: err instanceof Error ? err.message : 'Unexpected error reading Health Connect export.',
    });
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close error
    }
  }
};
