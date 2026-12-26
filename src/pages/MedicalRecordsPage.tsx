import React, { useMemo, useState } from 'react';
import { Download, FileUp, History, Pencil, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react';
import {
  ActiveMemberContext,
  MedicalDocType,
  MedicalDocument,
  MemberSettings,
  OcrExtractedPayload,
} from '../types/health';
import { formatLocalDateTime, formatLocalShortDate, getTodayKey } from '../lib/units';
import { triggerFileDownload } from '../lib/analytics';
import { getIdTokenOrNull } from '../services/firebase';

const DOC_TYPES: Array<{ id: MedicalDocType; label: string }> = [
  { id: 'visit', label: 'Visit' },
  { id: 'diagnosis', label: 'Diagnosis told by doctor' },
  { id: 'lab_report', label: 'Lab report' },
  { id: 'prescription', label: 'Prescription' },
  { id: 'discharge_summary', label: 'Discharge summary' },
  { id: 'vaccination', label: 'Vaccination' },
  { id: 'surgery', label: 'Surgery' },
  { id: 'allergy', label: 'Allergy' },
  { id: 'certificate', label: 'Certificate' },
  { id: 'other', label: 'Other' },
];

interface MedicalRecordsPageProps {
  member: ActiveMemberContext;
  profileName: string;
  records: MedicalDocument[];
  settings: MemberSettings;
  demoMode: boolean;
  onSave: (
    doc: Omit<MedicalDocument, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
    existing?: MedicalDocument
  ) => Promise<void>;
  onSoftDeleteOrRestore: (record: MedicalDocument, deleted: boolean) => Promise<void>;
  onPermanentDelete: (recordId: string) => Promise<void>;
  onConfirmOcrMedication?: (med: { name: string; strength: string; dose: string; times: string[] }) => Promise<void>;
}

export const MedicalRecordsPage: React.FC<MedicalRecordsPageProps> = ({
  member,
  profileName,
  records,
  settings,
  demoMode,
  onSave,
  onSoftDeleteOrRestore,
  onPermanentDelete,
  onConfirmOcrMedication,
}) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [showTrash, setShowTrash] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Add/Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<MedicalDocument | null>(null);
  const [title, setTitle] = useState('');
  const [type, setType] = useState<MedicalDocType>('visit');
  const [date, setDate] = useState(getTodayKey(settings.timezone));
  const [doctor, setDoctor] = useState('');
  const [hospital, setHospital] = useState('');
  const [notes, setNotes] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [fileName, setFileName] = useState<string | undefined>();
  const [fileMime, setFileMime] = useState<string | undefined>();
  const [fileSize, setFileSize] = useState<number | undefined>();
  const [fileBase64, setFileBase64] = useState<string | undefined>();
  const [previewDataUrl, setPreviewDataUrl] = useState<string | undefined>();
  const [ocrResult, setOcrResult] = useState<OcrExtractedPayload | null>(null);
  const [ocrMismatch, setOcrMismatch] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [sourceType, setSourceType] = useState<'manual' | 'ai_extracted'>('manual');
  const [saving, setSaving] = useState(false);
  const [historyDoc, setHistoryDoc] = useState<MedicalDocument | null>(null);

  const canView = member.isSelf || member.isDemo || member.allowedCategories.medical_records;
  const canEdit = member.isSelf || member.isDemo;
  const ocrConsent = Boolean(settings.consents?.ocrExtraction?.granted);

  const today = getTodayKey(settings.timezone);
  const upcomingFollowUps = useMemo(
    () =>
      records
        .filter((r) => !r.deleted && r.followUpDate && r.followUpDate >= today)
        .sort((a, b) => (a.followUpDate || '').localeCompare(b.followUpDate || '')),
    [records, today]
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records
      .filter((r) => (showTrash ? r.deleted : !r.deleted))
      .filter((r) => typeFilter === 'all' || r.type === typeFilter)
      .filter((r) => {
        if (!q) return true;
        return (
          r.title.toLowerCase().includes(q) ||
          (r.doctor || '').toLowerCase().includes(q) ||
          (r.hospital || '').toLowerCase().includes(q) ||
          r.notes.toLowerCase().includes(q) ||
          r.tags.some((t) => t.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [records, showTrash, typeFilter, search]);

  const openNew = () => {
    setEditing(null);
    setTitle('');
    setType('lab_report');
    setDate(today);
    setDoctor('');
    setHospital('');
    setNotes('');
    setTagsInput('');
    setFollowUpDate('');
    setFileName(undefined);
    setFileMime(undefined);
    setFileSize(undefined);
    setFileBase64(undefined);
    setPreviewDataUrl(undefined);
    setOcrResult(null);
    setOcrMismatch(false);
    setOcrError(null);
    setSourceType('manual');
    setModalOpen(true);
  };

  const openEdit = (doc: MedicalDocument) => {
    setEditing(doc);
    setTitle(doc.title);
    setType(doc.type);
    setDate(doc.date);
    setDoctor(doc.doctor || '');
    setHospital(doc.hospital || '');
    setNotes(doc.notes);
    setTagsInput(doc.tags.join(', '));
    setFollowUpDate(doc.followUpDate || '');
    setFileName(doc.attachmentName);
    setFileMime(doc.attachmentMime);
    setFileSize(doc.attachmentSize);
    setPreviewDataUrl(doc.attachmentPreviewDataUrl);
    setOcrResult(doc.extractedData || null);
    setOcrMismatch(false);
    setOcrError(null);
    setSourceType(doc.sourceType);
    setModalOpen(true);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setOcrError(null);
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) {
      setOcrError('Only PDF, JPG, or PNG files are allowed.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setOcrError('File size must be 10 MB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
      setFileName(file.name);
      setFileMime(file.type);
      setFileSize(file.size);
      setFileBase64(base64);
      // Store compact inline preview in Firestore only if small enough (< 500 KB)
      setPreviewDataUrl(dataUrl.length <= 550000 ? dataUrl : undefined);
    };
    reader.readAsDataURL(file);
  };

  const handleRunOcr = async () => {
    if (!fileBase64 || !fileMime) return;
    if (!ocrConsent) {
      setOcrError('Enable OCR extraction consent in Settings before scanning a document.');
      return;
    }
    setOcrLoading(true);
    setOcrError(null);
    try {
      const token = await getIdTokenOrNull();
      const resp = await fetch('/api/ocr/extract', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          consentGranted: true,
          demoMode,
          mimeType: fileMime,
          base64Data: fileBase64,
          profileName,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        extracted?: OcrExtractedPayload;
        nameMismatch?: boolean;
      };
      if (!resp.ok) {
        if (resp.status === 413) {
          throw new Error(
            data.error ||
              'File is too large for serverless OCR upload (max ~3.2 MB file / 4.5 MB request). Try a smaller PDF or compressed image.'
          );
        }
        throw new Error(data.error || `OCR scan failed (HTTP ${resp.status}).`);
      }
      const ext: OcrExtractedPayload = data.extracted || {};
      setOcrResult(ext);
      setOcrMismatch(Boolean(data.nameMismatch));
      setSourceType('ai_extracted');
      if (ext.date && /^\d{4}-\d{2}-\d{2}$/.test(ext.date)) setDate(ext.date);
      if (ext.doctor && !doctor) setDoctor(ext.doctor);
      if (ext.hospital && !hospital) setHospital(ext.hospital);
      if (ext.prescriptionText && !notes) setNotes(ext.prescriptionText);
      if (!title && ext.documentType) setTitle(ext.documentType);
    } catch (err) {
      setOcrError(err instanceof Error ? err.message : 'Unable to extract text.');
    } finally {
      setOcrLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      await onSave(
        {
          title: title.trim(),
          type,
          date,
          doctor: doctor.trim() || undefined,
          hospital: hospital.trim() || undefined,
          notes: notes.trim(),
          tags: tagsInput
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
            .slice(0, 15),
          followUpDate: followUpDate || undefined,
          attachmentName: fileName,
          attachmentMime: fileMime,
          attachmentSize: fileSize,
          attachmentPreviewDataUrl: previewDataUrl,
          extractedData: ocrResult || undefined,
          sourceType,
          versions: editing?.versions || [],
          deleted: false,
        },
        editing || undefined
      );
      setModalOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const handleExportSelected = () => {
    const items = records.filter((r) => selectedIds.has(r.id));
    if (items.length === 0) return;
    triggerFileDownload(
      `curenest-medical-records-${today}.json`,
      JSON.stringify(items, null, 2),
      'application/json'
    );
  };

  if (!canView) {
    return (
      <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-sm text-slate-600 dark:text-slate-400">
        Medical records are private by default and require separate permission from {member.name}.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title, doctor, tag..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label="Filter by record type"
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
          >
            <option value="all">All types</option>
            {DOC_TYPES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          {selectedIds.size > 0 && (
            <button
              type="button"
              onClick={handleExportSelected}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Download className="w-3.5 h-3.5" />
              Export ({selectedIds.size})
            </button>
          )}
          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => setShowTrash((t) => !t)}
                className={`px-3 py-2 rounded-lg border text-xs font-medium ${
                  showTrash
                    ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                    : 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {showTrash ? 'Active records' : '30-day bin'}
              </button>
              <button
                type="button"
                onClick={openNew}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs sm:text-sm font-medium whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Add record
              </button>
            </>
          )}
        </div>
      </div>

      {/* Upcoming follow-ups */}
      {!showTrash && upcomingFollowUps.length > 0 && (
        <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-1.5">
          <h2 className="text-sm font-semibold">Upcoming follow-ups</h2>
          <ul className="text-sm text-slate-600 dark:text-slate-300 space-y-1">
            {upcomingFollowUps.map((f) => (
              <li key={f.id} className="tabular-nums">
                {formatLocalShortDate(f.followUpDate || '')} · {f.title} {f.doctor ? `(${f.doctor})` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Timeline list */}
      <div className="space-y-3">
        {visible.length === 0 ? (
          <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center text-sm text-slate-500">
            {showTrash ? 'Trash bin is empty.' : 'No medical records match your filter.'}
          </div>
        ) : (
          visible.map((rec) => (
            <article
              key={rec.id}
              className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-2.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <input
                    type="checkbox"
                    aria-label={`Select ${rec.title}`}
                    checked={selectedIds.has(rec.id)}
                    onChange={(e) => {
                      const next = new Set(selectedIds);
                      if (e.target.checked) next.add(rec.id);
                      else next.delete(rec.id);
                      setSelectedIds(next);
                    }}
                    className="mt-1 rounded border-slate-300"
                  />
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">{rec.title}</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {DOC_TYPES.find((t) => t.id === rec.type)?.label || rec.type}
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span className="tabular-nums">{formatLocalShortDate(rec.date)}</span>
                      {rec.doctor && (
                        <>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span>{rec.doctor}</span>
                        </>
                      )}
                      {rec.hospital && (
                        <>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span>{rec.hospital}</span>
                        </>
                      )}
                      {rec.sourceType === 'ai_extracted' && (
                        <>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span>OCR extracted</span>
                        </>
                      )}
                    </p>
                  </div>
                </div>

                {canEdit && (
                  <div className="flex items-center gap-1">
                    {rec.versions.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setHistoryDoc(rec)}
                        aria-label="View version history"
                        className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <History className="w-4 h-4" />
                      </button>
                    )}
                    {showTrash ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onSoftDeleteOrRestore(rec, false)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-teal-300 dark:border-teal-800 text-teal-700 dark:text-teal-300 text-xs font-medium"
                        >
                          <RotateCcw className="w-3.5 h-3.5" /> Restore
                        </button>
                        <button
                          type="button"
                          onClick={() => onPermanentDelete(rec.id)}
                          className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                          aria-label="Delete permanently"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => openEdit(rec)}
                          aria-label="Edit record"
                          className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onSoftDeleteOrRestore(rec, true)}
                          aria-label="Move to 30-day bin"
                          className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {rec.notes && <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-wrap">{rec.notes}</p>}

              {rec.tags.length > 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Tags: {rec.tags.join(' · ')}
                </p>
              )}

              {rec.attachmentName && (
                <p className="text-xs text-teal-700 dark:text-teal-400">
                  Attachment: {rec.attachmentName}
                </p>
              )}
            </article>
          ))
        )}
      </div>

      {/* Add / Edit + OCR Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">{editing ? 'Edit medical record' : 'Add medical record'}</h2>
              <button type="button" onClick={() => setModalOpen(false)} aria-label="Close" className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* File upload + optional OCR */}
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-4 space-y-3 bg-slate-50/70 dark:bg-slate-900/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <FileUp className="w-4 h-4 text-teal-600" />
                  <span>Attach PDF, JPG, or PNG (max 10 MB)</span>
                </div>
                <input type="file" accept=".pdf,image/jpeg,image/png" onChange={handleFileChange} className="text-xs" />
              </div>

              {fileName && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <span>{fileName} ({Math.round((fileSize || 0) / 1024)} KB)</span>
                  <button
                    type="button"
                    onClick={handleRunOcr}
                    disabled={ocrLoading || !fileBase64}
                    className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white font-medium"
                  >
                    {ocrLoading ? 'Scanning...' : 'Scan text with OCR'}
                  </button>
                </div>
              )}
              {!ocrConsent && fileName && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  OCR extraction consent is off. Turn it on in Settings &rarr; Privacy to extract fields automatically.
                </p>
              )}
              {ocrError && <p className="text-xs text-red-600 dark:text-red-400">{ocrError}</p>}
              {ocrMismatch && (
                <p className="text-xs text-amber-800 dark:text-amber-300 font-medium">
                  Warning: Patient name on the document appears different from your profile name ({profileName}).
                </p>
              )}
              {ocrResult?.handwritingWarning && (
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  Some handwritten text was unclear. Verify every field before saving.
                </p>
              )}
              {ocrResult?.medications && ocrResult.medications.length > 0 && onConfirmOcrMedication && (
                <div className="border-t border-slate-200 dark:border-slate-700 pt-2 space-y-1">
                  <p className="text-xs font-semibold">Suggested medicines from scan (confirm to add):</p>
                  {ocrResult.medications.map((m, idx) => (
                    <div key={idx} className="flex items-center justify-between text-xs gap-2">
                      <span>{m.name} {m.strength} · {m.dose} {m.unclear ? '[unclear]' : ''}</span>
                      <button
                        type="button"
                        onClick={() =>
                          onConfirmOcrMedication({
                            name: m.name,
                            strength: m.strength,
                            dose: m.dose,
                            times: m.times ? m.times.split(',').map((t) => t.trim()) : ['09:00'],
                          })
                        }
                        className="text-teal-700 dark:text-teal-400 font-medium hover:underline whitespace-nowrap"
                      >
                        Add to Meds
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium mb-1">Title *</label>
                  <input required value={title} onChange={(e) => setTitle(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Record type</label>
                  <select value={type} onChange={(e) => setType(e.target.value as MedicalDocType)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm">
                    {DOC_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Date *</label>
                  <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Doctor</label>
                  <input value={doctor} onChange={(e) => setDoctor(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Hospital / Lab</label>
                  <input value={hospital} onChange={(e) => setHospital(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Tags (comma separated)</label>
                  <input value={tagsInput} onChange={(e) => setTagsInput(e.target.value)} placeholder="annual, blood, follow-up" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Follow-up date</label>
                  <input type="date" value={followUpDate} onChange={(e) => setFollowUpDate(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium mb-1">Notes / extracted text</label>
                  <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setModalOpen(false)} className="px-4 py-2 rounded-lg text-sm hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
                <button type="submit" disabled={saving} className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-sm font-medium">
                  {saving ? 'Saving...' : 'Confirm & save record'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Version history modal */}
      {historyDoc && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg max-h-[80vh] overflow-y-auto bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Version history: {historyDoc.title}</h2>
              <button type="button" onClick={() => setHistoryDoc(null)} className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="w-4 h-4" />
              </button>
            </div>
            <ul className="space-y-3 text-sm">
              {[...historyDoc.versions].reverse().map((v, idx) => (
                <li key={idx} className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 space-y-1">
                  <p className="font-medium">{v.title} · {v.date}</p>
                  <p className="text-xs text-slate-500">Saved {formatLocalDateTime(v.savedAt, settings.timezone)}</p>
                  {v.notes && <p className="text-xs text-slate-600 dark:text-slate-300">{v.notes}</p>}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
};
