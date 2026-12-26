import React, { useEffect, useState } from 'react';
import { Check, Play, Plus, Trash2 } from 'lucide-react';
import {
  ActiveMemberContext,
  AlertEvent,
  AlertRule,
  AlertRuleMetric,
  EngineStatusDoc,
  HealthCategory,
  HealthFlag,
  WhatsappPref,
} from '../types/health';
import { formatLocalDateTime } from '../lib/units';

const RULE_METRICS: Array<{ value: AlertRuleMetric; label: string; category: HealthCategory; unit: string }> = [
  { value: 'heart_rate', label: 'Heart rate', category: 'heart', unit: 'bpm' },
  { value: 'blood_pressure_systolic', label: 'BP systolic', category: 'heart', unit: 'mmHg' },
  { value: 'blood_pressure_diastolic', label: 'BP diastolic', category: 'heart', unit: 'mmHg' },
  { value: 'steps', label: 'Steps', category: 'activity', unit: 'steps' },
  { value: 'sleep', label: 'Sleep duration', category: 'sleep', unit: 'min' },
  { value: 'weight', label: 'Weight', category: 'body', unit: 'kg' },
];

interface AlertsPageProps {
  member: ActiveMemberContext;
  rules: AlertRule[];
  alerts: AlertEvent[];
  flags: HealthFlag[];
  engineStatus: EngineStatusDoc | null;
  whatsappPrefs: WhatsappPref[];
  timezone: string;
  engineRunning: boolean;
  onRunEngine: () => Promise<void>;
  onAddRule: (rule: Omit<AlertRule, 'id' | 'ownerId' | 'createdAt'>) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onAcknowledgeAlert: (id: string) => Promise<void>;
  onSaveWhatsappPref: (pref: Omit<WhatsappPref, 'id' | 'ownerId' | 'updatedAt'>) => Promise<void>;
  onDeleteWhatsappPref: (id: string) => Promise<void>;
}

export const AlertsPage: React.FC<AlertsPageProps> = ({
  member,
  rules,
  alerts,
  flags,
  engineStatus,
  whatsappPrefs,
  timezone,
  engineRunning,
  onRunEngine,
  onAddRule,
  onDeleteRule,
  onAcknowledgeAlert,
  onSaveWhatsappPref,
  onDeleteWhatsappPref,
}) => {
  const [metricType, setMetricType] = useState<AlertRuleMetric>('heart_rate');
  const [condition, setCondition] = useState<'above' | 'below'>('above');
  const [limitVal, setLimitVal] = useState('');
  const [repeatCount, setRepeatCount] = useState('2');
  const [windowHours, setWindowHours] = useState('24');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const [waName, setWaName] = useState('');
  const [waPhone, setWaPhone] = useState('');
  const [waStatusNote, setWaStatusNote] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/whatsapp/status')
      .then((r) => r.json())
      .then((d) => setWaStatusNote(d.note || null))
      .catch(() => setWaStatusNote(null));
  }, []);

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setRuleError(null);
    const numLimit = Number(limitVal);
    if (!limitVal.trim() || !Number.isFinite(numLimit)) {
      setRuleError('Enter your own numeric limit (CureNest provides no preset medical limits).');
      return;
    }
    const meta = RULE_METRICS.find((m) => m.value === metricType)!;
    await onAddRule({
      metricType,
      category: meta.category,
      condition,
      limit: numLimit,
      repeatCount: Math.max(1, Math.min(20, Number(repeatCount) || 1)),
      windowHours: Math.max(1, Math.min(720, Number(windowHours) || 24)),
      enabled: true,
    });
    setLimitVal('');
  };

  const handleAddWa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!waName.trim() || !/^\+[1-9]\d{7,14}$/.test(waPhone.trim())) return;
    await onSaveWhatsappPref({
      recipientName: waName.trim(),
      phoneE164: waPhone.trim(),
      optedIn: true,
      verified: false,
    });
    setWaName('');
    setWaPhone('');
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C21] p-4 text-xs text-slate-600 dark:text-slate-400">
        Fixed rules only — no AI decisions and no preset medical limits. This is not an emergency monitoring service. For emergencies, call 112.
      </div>

      {/* Health Engine Status */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">Health engine</h2>
            <p className="text-xs text-slate-500">
              Validates ranges, skips duplicates, detects missing days, and evaluates your personal rules.
            </p>
          </div>
          {(member.isSelf || member.isDemo) && (
            <button
              type="button"
              onClick={onRunEngine}
              disabled={engineRunning}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium"
            >
              <Play className="w-3.5 h-3.5" />
              {engineRunning ? 'Running...' : 'Run health engine'}
            </button>
          )}
        </div>
        {engineStatus && (
          <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            Last run: {formatLocalDateTime(engineStatus.lastRunAt, timezone)} · Status: {engineStatus.status} · Checked: {engineStatus.processedCount} · Flags: {engineStatus.flagsCreated} · Alerts: {engineStatus.alertsTriggered}
          </p>
        )}
      </section>

      {/* Alert History */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <h2 className="text-base font-semibold">Alert history</h2>
        {alerts.length === 0 ? (
          <p className="text-sm text-slate-500">No rule alerts triggered.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {alerts.map((a) => (
              <li key={a.id} className="py-3 flex flex-wrap items-start justify-between gap-3 text-sm">
                <div>
                  <p className="text-slate-900 dark:text-slate-100">{a.summary}</p>
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    {formatLocalDateTime(a.triggeredAt, timezone)} · {a.category} · {a.acknowledged ? 'Acknowledged' : 'Unread'}
                  </p>
                </div>
                {!a.acknowledged && (member.isSelf || member.isDemo) && (
                  <button
                    type="button"
                    onClick={() => onAcknowledgeAlert(a.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-teal-300 dark:border-teal-800 text-teal-700 dark:text-teal-300 text-xs font-medium"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Acknowledge
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* User-defined Rules (Owner Only) */}
      {(member.isSelf || member.isDemo) && (
        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <h2 className="text-base font-semibold">Your custom alert rules</h2>
          <form onSubmit={handleAddRule} className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-end">
            <div>
              <label className="block text-xs font-medium mb-1">Metric</label>
              <select value={metricType} onChange={(e) => setMetricType(e.target.value as AlertRuleMetric)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs">
                {RULE_METRICS.map((m) => <option key={m.value} value={m.value}>{m.label} ({m.unit})</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Condition</label>
              <select value={condition} onChange={(e) => setCondition(e.target.value as 'above' | 'below')} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs">
                <option value="above">Above</option>
                <option value="below">Below</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Your limit</label>
              <input type="number" step="0.1" value={limitVal} onChange={(e) => setLimitVal(e.target.value)} placeholder="Set value" className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs tabular-nums" />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <div>
                <label className="block text-xs font-medium mb-1">Repeats</label>
                <input type="number" min="1" max="20" value={repeatCount} onChange={(e) => setRepeatCount(e.target.value)} className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs tabular-nums" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Hours</label>
                <input type="number" min="1" max="720" value={windowHours} onChange={(e) => setWindowHours(e.target.value)} className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs tabular-nums" />
              </div>
            </div>
            <button type="submit" className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-teal-600 text-white text-xs font-medium">
              <Plus className="w-3.5 h-3.5" /> Add rule
            </button>
          </form>
          {ruleError && <p className="text-xs text-red-600">{ruleError}</p>}

          {rules.length > 0 && (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {rules.map((r) => (
                <li key={r.id} className="py-2 flex items-center justify-between gap-2">
                  <span>
                    {r.metricType.replace(/_/g, ' ')} {r.condition} <strong className="tabular-nums">{r.limit}</strong> ({r.repeatCount}x within {r.windowHours}h)
                  </span>
                  <button type="button" onClick={() => onDeleteRule(r.id)} className="p-1 text-slate-400 hover:text-red-600" aria-label="Delete rule">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Engine Flags */}
      {flags.length > 0 && (
        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-2">
          <h2 className="text-base font-semibold">Data quality flags</h2>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            {flags.slice(0, 15).map((f) => (
              <li key={f.id} className="py-2 flex items-center justify-between gap-2">
                <span>{f.message}</span>
                <span className="text-xs text-slate-400 tabular-nums">{f.date}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Optional WhatsApp Business Platform Opt-In (Prompt 16) */}
      {(member.isSelf && !member.isDemo) && (
        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
          <div>
            <h2 className="text-base font-semibold">Optional WhatsApp alert notices</h2>
            <p className="text-xs text-slate-500">
              Messages state only that an alert exists and link to CureNest — no health values are ever sent on WhatsApp. {waStatusNote || ''}
            </p>
          </div>
          <form onSubmit={handleAddWa} className="flex flex-wrap gap-2">
            <input required value={waName} onChange={(e) => setWaName(e.target.value)} placeholder="Recipient name" className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm" />
            <input required value={waPhone} onChange={(e) => setWaPhone(e.target.value)} placeholder="+919876543210" className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm tabular-nums" />
            <button type="submit" className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium">
              Save opt-in
            </button>
          </form>
          {whatsappPrefs.length > 0 && (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {whatsappPrefs.map((w) => (
                <li key={w.id} className="py-2 flex items-center justify-between gap-2">
                  <span>{w.recipientName} ({w.phoneE164}) · {w.optedIn ? 'Opted in' : 'Opted out'}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onSaveWhatsappPref({
                          phoneE164: w.phoneE164,
                          recipientName: w.recipientName,
                          optedIn: !w.optedIn,
                          verified: w.verified,
                        })
                      }
                      className="text-xs text-teal-700 dark:text-teal-400 hover:underline"
                    >
                      {w.optedIn ? 'Opt out' : 'Opt in'}
                    </button>
                    <button type="button" onClick={() => onDeleteWhatsappPref(w.id)} className="text-slate-400 hover:text-red-600">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
};
