import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  FileArchive,
  X,
} from 'lucide-react';
import {
  ActiveMemberContext,
  DeviceHistoryEntry,
  HealthRecord,
} from '../types/health';
import {
  HealthConnectPreview,
  InspectedSchemaReport,
  ParsedRecordDraft,
  WorkerOutMessage,
} from '../types/healthConnect';
import { formatLocalDateTime, formatSleepDuration } from '../lib/units';

interface HealthConnectImporterProps {
  member: ActiveMemberContext;
  existingRecords: HealthRecord[];
  history: DeviceHistoryEntry[];
  timezone: string;
  onConfirmImport: (
    records: ParsedRecordDraft[],
    summary: { fileName: string; totalInFile: number; skippedDuplicates: number },
    onProgress: (saved: number, total: number) => void
  ) => Promise<void>;
}

export const HealthConnectImporter: React.FC<HealthConnectImporterProps> = ({
  member,
  existingRecords,
  history,
  timezone,
  onConfirmImport,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const workerRef = useRef<Worker | null>(null);

  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progressMsg, setProgressMsg] = useState('');
  const [progressPct, setProgressPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [schemaReport, setSchemaReport] = useState<InspectedSchemaReport | null>(null);
  const [preview, setPreview] = useState<HealthConnectPreview | null>(null);
  const [schemaExpanded, setSchemaExpanded] = useState(true);
  const [copiedSchema, setCopiedSchema] = useState(false);

  const canImport = member.isSelf || member.isDemo;

  const lastImportEntry = useMemo(
    () =>
      history.find(
        (h) => h.deviceName === 'Health Connect' && h.event === 'reading_saved'
      ) || null,
    [history]
  );

  // Deduplicate strictly against existing record IDs
  const existingIdSet = useMemo(
    () => new Set(existingRecords.map((r) => r.id)),
    [existingRecords]
  );

  const { newRecords, duplicateCount } = useMemo(() => {
    if (!preview) return { newRecords: [], duplicateCount: 0 };
    const fresh: ParsedRecordDraft[] = [];
    let dups = 0;
    for (const r of preview.records) {
      if (existingIdSet.has(r.id)) dups++;
      else fresh.push(r);
    }
    return { newRecords: fresh, duplicateCount: dups };
  }, [preview, existingIdSet]);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  const resetState = () => {
    workerRef.current?.terminate();
    workerRef.current = null;
    setParsing(false);
    setSaving(false);
    setProgressMsg('');
    setProgressPct(0);
    setError(null);
    setSuccessMsg(null);
    setPreview(null);
    setSchemaReport(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    workerRef.current?.terminate();
    setError(null);
    setSuccessMsg(null);
    setPreview(null);
    setSchemaReport(null);

    if (!file.name.toLowerCase().endsWith('.zip')) {
      setError('Please select a Health Connect .zip export file.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setParsing(true);
    setProgressMsg('Preparing browser worker...');
    setProgressPct(5);

    try {
      const buffer = await file.arrayBuffer();
      const worker = new Worker(
        new URL('../workers/healthConnectWorker.ts', import.meta.url),
        { type: 'module' }
      );
      workerRef.current = worker;

      worker.onmessage = (msgEv: MessageEvent<WorkerOutMessage>) => {
        const msg = msgEv.data;
        if (msg.type === 'progress') {
          setProgressMsg(msg.message);
          setProgressPct(msg.percent);
        } else if (msg.type === 'schema') {
          setSchemaReport(msg.schema);
          setSchemaExpanded(true);
        } else if (msg.type === 'result') {
          setPreview(msg.preview);
          setSchemaReport(msg.preview.schema);
          setParsing(false);
          worker.terminate();
          workerRef.current = null;
        } else if (msg.type === 'error') {
          setError(msg.message);
          if (msg.schema) {
            setSchemaReport(msg.schema);
            setSchemaExpanded(true);
          }
          setParsing(false);
          worker.terminate();
          workerRef.current = null;
        }
      };

      worker.onerror = () => {
        setError('Could not start the browser SQLite worker. Try refreshing the page or using Chrome/Edge.');
        setParsing(false);
        worker.terminate();
        workerRef.current = null;
      };

      worker.postMessage({ buffer, fileName: file.name, timezone }, [buffer]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read selected file.');
      setParsing(false);
    }
  };

  const handleConfirm = async () => {
    if (!preview || newRecords.length === 0) return;
    setError(null);
    setSaving(true);
    setProgressPct(0);
    setProgressMsg(`Saving 0 of ${newRecords.length} records...`);
    try {
      await onConfirmImport(
        newRecords,
        {
          fileName: preview.fileName,
          totalInFile: preview.records.length,
          skippedDuplicates: duplicateCount,
        },
        (saved, total) => {
          const pct = total > 0 ? Math.round((saved / total) * 100) : 100;
          setProgressPct(pct);
          setProgressMsg(`Saving ${saved} of ${total} records...`);
        }
      );
      setSuccessMsg(
        `Imported ${newRecords.length} new records from ${preview.fileName}` +
          (duplicateCount > 0 ? ` (${duplicateCount} duplicates skipped).` : '.')
      );
      setPreview(null);
      setSchemaExpanded(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save imported records.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopySchema = async () => {
    if (!schemaReport) return;
    const text = [
      `Database: ${schemaReport.dbFileName} (${Math.round(schemaReport.dbSizeBytes / 1024)} KB, user_version=${schemaReport.sqliteUserVersion ?? 'unknown'})`,
      ...schemaReport.tables.map(
        (t) =>
          `${t.name} (${t.rowCount} rows): ${t.columns.map((c) => `${c.name}${c.type ? `:${c.type}` : ''}`).join(', ')}`
      ),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSchema(true);
      setTimeout(() => setCopiedSchema(false), 2000);
    } catch {
      // Clipboard blocked silently
    }
  };

  return (
    <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Import from Health Connect</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Select your Health Connect <span className="font-mono">.zip</span> export. It is unpacked and inspected strictly in your browser using SQLite in a Web Worker — the raw file is never uploaded. Only steps, heart rate (summarised per minute), and sleep are imported.
          </p>
        </div>
        <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
          {lastImportEntry
            ? `Last import: ${formatLocalDateTime(lastImportEntry.timestamp, timezone)}`
            : 'Last import: Never'}
        </span>
      </div>

      {/* File picker */}
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,application/zip,application/x-zip-compressed"
          disabled={!canImport || parsing || saving}
          onChange={handleFileChange}
          className="sr-only peer"
          id="health-connect-file-input"
        />
        <label
          htmlFor="health-connect-file-input"
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap peer-focus-visible:ring-2 peer-focus-visible:ring-teal-500 peer-focus-visible:ring-offset-2 ${
            !canImport || parsing || saving
              ? 'bg-slate-200 dark:bg-slate-800 text-slate-500 cursor-not-allowed'
              : 'bg-teal-600 hover:bg-teal-700 text-white cursor-pointer'
          }`}
        >
          <FileArchive className="w-4 h-4" />
          Choose Health Connect .zip
        </label>

        {(preview || schemaReport || error) && !parsing && !saving && (
          <button
            type="button"
            onClick={resetState}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <X className="w-3.5 h-3.5" />
            Clear
          </button>
        )}
      </div>

      {!canImport && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Importing is available only for your own account or in Demo mode.
        </p>
      )}

      {/* Progress */}
      {(parsing || saving) && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 tabular-nums">
            <span>{progressMsg}</span>
            <span>{progressPct}%</span>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-teal-600 transition-all duration-150"
              style={{ width: `${Math.min(100, Math.max(4, progressPct))}%` }}
            />
          </div>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3.5 flex items-start gap-2.5 text-sm text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Success */}
      {successMsg && (
        <div className="rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 p-3.5 flex items-start gap-2.5 text-sm text-teal-800 dark:text-teal-200">
          <Check className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Inspected Real Schema */}
      {schemaReport && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 overflow-hidden">
          <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-200/70 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setSchemaExpanded((v) => !v)}
              className="flex items-center gap-2 text-sm font-medium text-left"
            >
              <Database className="w-4 h-4 text-teal-600 shrink-0" />
              <span>
                Inspected schema: {schemaReport.dbFileName} ({schemaReport.tables.length} tables · {Math.round(schemaReport.dbSizeBytes / 1024)} KB)
              </span>
              {schemaExpanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
            </button>
            <button
              type="button"
              onClick={handleCopySchema}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-white dark:hover:bg-slate-800 shrink-0"
            >
              <Copy className="w-3 h-3" />
              {copiedSchema ? 'Copied' : 'Copy'}
            </button>
          </div>

          {schemaExpanded && (
            <div className="p-4 space-y-3 text-xs">
              {schemaReport.mappingNotes.length > 0 && (
                <div className="space-y-1 text-slate-700 dark:text-slate-300">
                  <p className="font-semibold text-slate-900 dark:text-slate-100">Detected mappings</p>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {schemaReport.mappingNotes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </div>
              )}

              {schemaReport.warnings.length > 0 && (
                <div className="space-y-1 text-amber-800 dark:text-amber-300">
                  <p className="font-semibold">Warnings</p>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {schemaReport.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="max-h-60 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111C21]">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-900 sticky top-0 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">Table</th>
                      <th className="px-3 py-2 font-medium text-right">Rows</th>
                      <th className="px-3 py-2 font-medium">Columns</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {schemaReport.tables.map((t) => (
                      <tr key={t.name}>
                        <td className="px-3 py-2 font-mono text-[11px] font-medium align-top whitespace-nowrap">
                          {t.name}
                        </td>
                        <td className="px-3 py-2 tabular-nums text-right align-top whitespace-nowrap text-slate-600 dark:text-slate-400">
                          {t.rowCount.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-600 dark:text-slate-400 break-words">
                          {t.columns.map((c) => `${c.name}${c.type ? ` (${c.type})` : ''}`).join(', ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Import Preview (shown BEFORE saving) */}
      {preview && (
        <div className="rounded-xl border border-teal-200 dark:border-teal-800/80 bg-teal-50/40 dark:bg-teal-950/20 p-5 space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Preview before saving — {preview.fileName}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              Date range:{' '}
              {preview.dateRange.earliestIso && preview.dateRange.latestIso
                ? `${formatLocalDateTime(preview.dateRange.earliestIso, timezone)} to ${formatLocalDateTime(preview.dateRange.latestIso, timezone)}`
                : 'No data'}
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>{newRecords.length.toLocaleString()} new</span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>{duplicateCount.toLocaleString()} already imported (skipped)</span>
              {preview.counts.skippedInvalid > 0 && (
                <>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>{preview.counts.skippedInvalid} invalid rows skipped</span>
                </>
              )}
            </p>
          </div>

          {/* Metric counts */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-lg bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">Steps records</p>
              <p className="text-xl font-semibold tabular-nums mt-0.5">{preview.counts.steps.toLocaleString()}</p>
            </div>
            <div className="p-3.5 rounded-lg bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">Heart rate (per-minute summaries)</p>
              <p className="text-xl font-semibold tabular-nums mt-0.5">
                {preview.counts.heartRateSummaries.toLocaleString()}
              </p>
              <p className="text-[11px] text-slate-400 tabular-nums">
                from {preview.counts.heartRateRawSamples.toLocaleString()} raw samples
              </p>
            </div>
            <div className="p-3.5 rounded-lg bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">Sleep sessions</p>
              <p className="text-xl font-semibold tabular-nums mt-0.5">{preview.counts.sleepSessions.toLocaleString()}</p>
            </div>
          </div>

          {/* Source apps breakdown */}
          {preview.sourceApps.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Source apps found (steps are never added across two sources — pick your preferred source below after importing)
              </p>
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C21]">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-900 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">Source app</th>
                      <th className="px-3 py-2 font-medium text-right">Steps</th>
                      <th className="px-3 py-2 font-medium text-right">HR min summaries</th>
                      <th className="px-3 py-2 font-medium text-right">Sleep</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {preview.sourceApps.map((app) => (
                      <tr key={app.sourceApp}>
                        <td className="px-3 py-2 font-medium">{app.sourceApp}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{app.steps.toLocaleString()}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{app.heartRate.toLocaleString()}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{app.sleep.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Sample records */}
          {preview.records.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-700 dark:text-slate-300">Sample parsed entries</p>
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C21]">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-900 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">Metric</th>
                      <th className="px-3 py-2 font-medium">Value</th>
                      <th className="px-3 py-2 font-medium">Local time</th>
                      <th className="px-3 py-2 font-medium">Source</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {preview.records.slice(0, 6).map((r) => (
                      <tr key={r.id}>
                        <td className="px-3 py-2 capitalize">{r.metricType.replace('_', ' ')}</td>
                        <td className="px-3 py-2 tabular-nums font-medium">
                          {r.metricType === 'sleep'
                            ? `${formatSleepDuration(r.value)} (wake ${r.wakeDate})`
                            : `${r.value.toLocaleString()} ${r.unit}`}
                        </td>
                        <td className="px-3 py-2 tabular-nums text-slate-600 dark:text-slate-400">
                          {formatLocalDateTime(r.endTime, timezone)}
                        </td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-400">{r.sourceApp}</td>
                        <td className="px-3 py-2 text-slate-500">
                          {existingIdSet.has(r.id) ? 'Already saved' : 'New'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={resetState}
              disabled={saving}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium hover:bg-white dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={saving || newRecords.length === 0}
              className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-sm font-medium transition-colors"
            >
              {saving
                ? 'Saving...'
                : newRecords.length === 0
                ? 'Nothing new to import'
                : `Confirm & import ${newRecords.length.toLocaleString()} records`}
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
