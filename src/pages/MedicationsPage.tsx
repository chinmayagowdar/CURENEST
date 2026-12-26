import React, { useMemo, useState } from 'react';
import { Check, Plus, Trash2, X } from 'lucide-react';
import { ActiveMemberContext, Medication, MedicationLog } from '../types/health';
import { formatLocalDateTime, getTodayKey } from '../lib/units';

interface MedicationsPageProps {
  member: ActiveMemberContext;
  medications: Medication[];
  logs: MedicationLog[];
  timezone: string;
  onSave: (input: Omit<Medication, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onLogDose: (log: Omit<MedicationLog, 'id' | 'ownerId' | 'recordedAt'>) => Promise<void>;
}

export const MedicationsPage: React.FC<MedicationsPageProps> = ({
  member,
  medications,
  logs,
  timezone,
  onSave,
  onDelete,
  onLogDose,
}) => {
  const [name, setName] = useState('');
  const [strength, setStrength] = useState('');
  const [dose, setDose] = useState('');
  const [timesStr, setTimesStr] = useState('08:00');
  const [startDate, setStartDate] = useState(getTodayKey(timezone));
  const [endDate, setEndDate] = useState('');
  const [notes, setNotes] = useState('');
  const [adding, setAdding] = useState(false);

  const today = getTodayKey(timezone);

  const { activeDue, finished } = useMemo(() => {
    const due: Medication[] = [];
    const done: Medication[] = [];
    for (const m of medications) {
      if (m.endDate && m.endDate < today) {
        done.push(m);
      } else if (m.startDate <= today) {
        due.push(m);
      }
    }
    return { activeDue: due, finished: done };
  }, [medications, today]);

  if (!member.isSelf && !member.isDemo) {
    return (
      <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-sm text-slate-600 dark:text-slate-400">
        Medications are strictly owner-only and are not shared with family viewers.
      </div>
    );
  }

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !dose.trim()) return;
    await onSave({
      name: name.trim(),
      strength: strength.trim() || undefined,
      dose: dose.trim(),
      times: timesStr
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 12),
      startDate,
      endDate: endDate || undefined,
      notes: notes.trim() || undefined,
      sourceType: 'manual',
    });
    setName('');
    setStrength('');
    setDose('');
    setNotes('');
    setEndDate('');
    setAdding(false);
  };

  const getLogStatus = (medId: string, time: string) =>
    logs.find((l) => l.medicationId === medId && l.scheduledDate === today && l.scheduledTime === time)?.status;

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Log medicines exactly as written by your doctor. CureNest does not suggest doses or check drug interactions.
        </p>
        <button
          type="button"
          onClick={() => setAdding((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-sm font-medium"
        >
          <Plus className="w-4 h-4" />
          Add medication
        </button>
      </div>

      {adding && (
        <form onSubmit={handleAdd} className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium mb-1">Name *</label>
            <input required value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Strength</label>
            <input value={strength} onChange={(e) => setStrength(e.target.value)} placeholder="e.g. 500 mg" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Dose as written by doctor *</label>
            <input required value={dose} onChange={(e) => setDose(e.target.value)} placeholder="1 tablet after breakfast" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Times (comma separated)</label>
            <input value={timesStr} onChange={(e) => setTimesStr(e.target.value)} placeholder="08:00, 20:00" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm tabular-nums" />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Start date</label>
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">End date (optional)</label>
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium mb-1">Notes</label>
            <input value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
          </div>
          <div className="sm:col-span-2 flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className="px-3 py-1.5 rounded-lg text-sm">Cancel</button>
            <button type="submit" className="px-4 py-1.5 rounded-lg bg-teal-600 text-white text-sm font-medium">Save</button>
          </div>
        </form>
      )}

      {/* Due Today */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <h2 className="text-base font-semibold">Due today ({today})</h2>
        {activeDue.length === 0 ? (
          <p className="text-sm text-slate-500">No active medications due today.</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {activeDue.map((m) => (
              <div key={m.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium text-sm">
                    {m.name} {m.strength ? `· ${m.strength}` : ''}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {m.dose} {m.endDate ? `· Until ${m.endDate}` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(m.times.length > 0 ? m.times : ['once']).map((t) => {
                    const status = getLogStatus(m.id, t);
                    return (
                      <div key={t} className="flex items-center gap-1 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs">
                        <span className="tabular-nums font-medium mr-1">{t}</span>
                        <button
                          type="button"
                          onClick={() => onLogDose({ medicationId: m.id, medicationName: m.name, scheduledDate: today, scheduledTime: t, status: 'taken' })}
                          className={`p-1 rounded ${status === 'taken' ? 'bg-teal-600 text-white' : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500'}`}
                          title="Mark taken"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onLogDose({ medicationId: m.id, medicationName: m.name, scheduledDate: today, scheduledTime: t, status: 'skipped' })}
                          className={`p-1 rounded ${status === 'skipped' ? 'bg-amber-600 text-white' : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500'}`}
                          title="Mark skipped"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => onDelete(m.id)}
                    aria-label={`Remove ${m.name}`}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Finished Courses */}
      {finished.length > 0 && (
        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-2">
          <h2 className="text-sm font-semibold text-slate-600 dark:text-slate-400">Finished courses (no longer due)</h2>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm text-slate-500">
            {finished.map((m) => (
              <li key={m.id} className="py-2 flex justify-between">
                <span>{m.name} · {m.dose}</span>
                <span className="tabular-nums text-xs">Ended {m.endDate}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* History */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-2">
        <h2 className="text-base font-semibold">Log history</h2>
        {logs.length === 0 ? (
          <p className="text-sm text-slate-500">No taken or skipped doses recorded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            {logs.slice(0, 20).map((l) => (
              <li key={l.id} className="py-2 flex items-center justify-between gap-2">
                <span>{l.medicationName} · {l.scheduledDate} {l.scheduledTime}</span>
                <span className="text-xs text-slate-500 capitalize">
                  {l.status} · {formatLocalDateTime(l.recordedAt, timezone)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
