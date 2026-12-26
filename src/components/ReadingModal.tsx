import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { HealthRecord, MetricType, UnitSystem } from '../types/health';
import {
  formatLocalDateKey,
  kgToLbs,
  lbsToKg,
  METRIC_META,
  validateManualReading,
} from '../lib/units';

interface ReadingModalProps {
  open: boolean;
  onClose: () => void;
  onSave: (
    payload: Omit<HealthRecord, 'id' | 'ownerId' | 'recordedAt' | 'updatedAt' | 'syncedAt'>,
    existingId?: string
  ) => Promise<void>;
  editingRecord?: HealthRecord | null;
  defaultMetric?: MetricType;
  unitSystem: UnitSystem;
  timezone: string;
}

function toLocalInputValue(isoUtc: string): string {
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const ReadingModal: React.FC<ReadingModalProps> = ({
  open,
  onClose,
  onSave,
  editingRecord,
  defaultMetric = 'heart_rate',
  unitSystem,
  timezone,
}) => {
  const [metricType, setMetricType] = useState<MetricType>(defaultMetric);
  const [valueInput, setValueInput] = useState('');
  const [systolicInput, setSystolicInput] = useState('');
  const [diastolicInput, setDiastolicInput] = useState('');
  const [startLocal, setStartLocal] = useState('');
  const [endLocal, setEndLocal] = useState('');
  const [deepMin, setDeepMin] = useState('');
  const [remMin, setRemMin] = useState('');
  const [lightMin, setLightMin] = useState('');
  const [awakeMin, setAwakeMin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingRecord) {
      setMetricType(editingRecord.metricType);
      if (editingRecord.metricType === 'blood_pressure') {
        setSystolicInput(String(editingRecord.systolic ?? editingRecord.value));
        setDiastolicInput(String(editingRecord.diastolic ?? ''));
        setValueInput('');
      } else if (editingRecord.metricType === 'weight' && unitSystem === 'imperial') {
        setValueInput(String(kgToLbs(editingRecord.value)));
      } else {
        setValueInput(String(editingRecord.value));
      }
      setStartLocal(toLocalInputValue(editingRecord.startTime));
      setEndLocal(toLocalInputValue(editingRecord.endTime));
      setDeepMin(editingRecord.sleepStages?.deep ? String(editingRecord.sleepStages.deep) : '');
      setRemMin(editingRecord.sleepStages?.rem ? String(editingRecord.sleepStages.rem) : '');
      setLightMin(editingRecord.sleepStages?.light ? String(editingRecord.sleepStages.light) : '');
      setAwakeMin(editingRecord.sleepStages?.awake ? String(editingRecord.sleepStages.awake) : '');
    } else {
      const now = new Date();
      setMetricType(defaultMetric);
      setValueInput('');
      setSystolicInput('');
      setDiastolicInput('');
      setDeepMin('');
      setRemMin('');
      setLightMin('');
      setAwakeMin('');
      if (defaultMetric === 'sleep') {
        const wake = new Date(now);
        const bed = new Date(now.getTime() - 7.5 * 3600000);
        setStartLocal(toLocalInputValue(bed.toISOString()));
        setEndLocal(toLocalInputValue(wake.toISOString()));
      } else {
        const iso = now.toISOString();
        setStartLocal(toLocalInputValue(iso));
        setEndLocal(toLocalInputValue(iso));
      }
    }
  }, [open, editingRecord, defaultMetric, unitSystem]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const endDate = new Date(endLocal);
    const startDate = metricType === 'sleep' ? new Date(startLocal) : endDate;
    if (Number.isNaN(endDate.getTime()) || Number.isNaN(startDate.getTime())) {
      setError('Please enter a valid date and time.');
      return;
    }

    const startIso = startDate.toISOString();
    const endIso = endDate.toISOString();
    const meta = METRIC_META[metricType];

    let canonicalValue = 0;
    let systolic: number | undefined;
    let diastolic: number | undefined;
    let sleepStages: HealthRecord['sleepStages'] | undefined;

    if (metricType === 'blood_pressure') {
      systolic = Number(systolicInput);
      diastolic = Number(diastolicInput);
      canonicalValue = systolic;
    } else if (metricType === 'sleep') {
      const computedMin = Math.round((endDate.getTime() - startDate.getTime()) / 60000);
      canonicalValue = valueInput.trim() ? Number(valueInput) : computedMin;
      if (deepMin || remMin || lightMin || awakeMin) {
        sleepStages = {
          ...(deepMin ? { deep: Number(deepMin) } : {}),
          ...(remMin ? { rem: Number(remMin) } : {}),
          ...(lightMin ? { light: Number(lightMin) } : {}),
          ...(awakeMin ? { awake: Number(awakeMin) } : {}),
        };
      }
    } else if (metricType === 'weight') {
      const raw = Number(valueInput);
      canonicalValue = unitSystem === 'imperial' ? lbsToKg(raw) : raw;
    } else {
      canonicalValue = Number(valueInput);
    }

    const validationError = validateManualReading({
      metricType,
      value: canonicalValue,
      systolic,
      diastolic,
      startTime: startIso,
      endTime: endIso,
    });
    if (validationError) {
      setError(validationError);
      return;
    }

    setSaving(true);
    try {
      const externalId = editingRecord?.externalId || `${metricType}_${Date.now()}`;
      await onSave(
        {
          metricType,
          category: meta.category,
          value: Number(canonicalValue.toFixed(2)),
          systolic,
          diastolic,
          unit: meta.canonicalUnit,
          startTime: startIso,
          endTime: endIso,
          wakeDate: metricType === 'sleep' ? formatLocalDateKey(endIso, timezone) : undefined,
          sourceType: editingRecord?.sourceType || 'manual',
          sourceApp: editingRecord?.sourceApp || 'manual',
          sourceDevice: editingRecord?.sourceDevice || 'Manual entry',
          externalId,
          dataQuality: 'ok',
          deleted: false,
          sleepStages,
        },
        editingRecord?.id
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save reading.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reading-modal-title"
    >
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        <div className="flex items-center justify-between gap-4">
          <h2 id="reading-modal-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {editingRecord ? 'Edit reading' : 'Add reading'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {!editingRecord && (
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Metric
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {(Object.keys(METRIC_META) as MetricType[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setMetricType(m);
                      setError(null);
                      if (m === 'sleep' && startLocal === endLocal) {
                        const wake = new Date();
                        const bed = new Date(wake.getTime() - 7.5 * 3600000);
                        setStartLocal(toLocalInputValue(bed.toISOString()));
                        setEndLocal(toLocalInputValue(wake.toISOString()));
                      }
                    }}
                    className={`px-3 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                      metricType === m
                        ? 'bg-teal-600 text-white border-teal-600'
                        : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-teal-500'
                    }`}
                  >
                    {METRIC_META[m].label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {metricType === 'blood_pressure' ? (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Systolic (mmHg)
                </label>
                <input
                  type="number"
                  required
                  value={systolicInput}
                  onChange={(e) => setSystolicInput(e.target.value)}
                  placeholder="120"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Diastolic (mmHg)
                </label>
                <input
                  type="number"
                  required
                  value={diastolicInput}
                  onChange={(e) => setDiastolicInput(e.target.value)}
                  placeholder="80"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>
            </div>
          ) : metricType === 'sleep' ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Bedtime
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={startLocal}
                    onChange={(e) => setStartLocal(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Wake time
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={endLocal}
                    onChange={(e) => setEndLocal(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm"
                  />
                </div>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Sleep sessions crossing midnight are saved to the date you woke up.
              </p>
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Optional duration override (minutes)
                </label>
                <input
                  type="number"
                  value={valueInput}
                  onChange={(e) => setValueInput(e.target.value)}
                  placeholder="Calculated automatically from bedtime & wake time"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums text-sm"
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Deep (min)</label>
                  <input type="number" min="0" value={deepMin} onChange={(e) => setDeepMin(e.target.value)} className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm tabular-nums" />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">REM (min)</label>
                  <input type="number" min="0" value={remMin} onChange={(e) => setRemMin(e.target.value)} className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm tabular-nums" />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Light (min)</label>
                  <input type="number" min="0" value={lightMin} onChange={(e) => setLightMin(e.target.value)} className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm tabular-nums" />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Awake (min)</label>
                  <input type="number" min="0" value={awakeMin} onChange={(e) => setAwakeMin(e.target.value)} className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm tabular-nums" />
                </div>
              </div>
            </>
          ) : (
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                {METRIC_META[metricType].label} (
                {metricType === 'weight'
                  ? unitSystem === 'imperial'
                    ? 'lb — saved in kg'
                    : 'kg'
                  : METRIC_META[metricType].canonicalUnit}
                )
              </label>
              <input
                type="number"
                step={metricType === 'weight' ? '0.1' : '1'}
                required
                value={valueInput}
                onChange={(e) => setValueInput(e.target.value)}
                placeholder={metricType === 'heart_rate' ? '72' : metricType === 'steps' ? '6500' : '70.0'}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
              />
            </div>
          )}

          {metricType !== 'sleep' && (
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                Date and time
              </label>
              <input
                type="datetime-local"
                required
                value={endLocal}
                onChange={(e) => {
                  setEndLocal(e.target.value);
                  setStartLocal(e.target.value);
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm"
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-sm text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white transition-colors"
            >
              {saving ? 'Saving...' : editingRecord ? 'Save changes' : 'Save reading'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
