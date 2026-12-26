import React, { useState } from 'react';
import { Check, Trash2, UserPlus } from 'lucide-react';
import {
  AuditLogEntry,
  FamilyInvite,
  MemberDoc,
  ShareCategory,
  ViewerCategories,
} from '../types/health';
import { formatLocalDateTime } from '../lib/units';
import { EMPTY_CATEGORIES } from '../services/firestoreService';

const SHARE_LABELS: Array<{ key: ShareCategory; label: string; note: string }> = [
  { key: 'activity', label: 'Activity', note: 'Steps and daily totals' },
  { key: 'heart', label: 'Heart', note: 'Heart rate and blood pressure' },
  { key: 'sleep', label: 'Sleep', note: 'Sleep duration and wake dates' },
  { key: 'body', label: 'Body', note: 'Weight records' },
  { key: 'medical_records', label: 'Medical records', note: 'Active records only (never deleted bin)' },
  { key: 'alerts', label: 'Alerts', note: 'Only for categories also turned on above' },
];

interface FamilyPageProps {
  demoMode: boolean;
  memberDoc: MemberDoc | null;
  sentInvites: FamilyInvite[];
  incomingInvites: FamilyInvite[];
  auditLog: AuditLogEntry[];
  timezone: string;
  onSendInvite: (email: string) => Promise<void>;
  onAcceptInvite: (invite: FamilyInvite) => Promise<void>;
  onRevokeInvite: (invite: FamilyInvite) => Promise<void>;
  onUpdateViewer: (
    viewerUid: string,
    viewerEmail: string,
    viewerName: string,
    categories: ViewerCategories
  ) => Promise<void>;
  onRemoveViewer: (viewerUid: string) => Promise<void>;
}

export const FamilyPage: React.FC<FamilyPageProps> = ({
  demoMode,
  memberDoc,
  sentInvites,
  incomingInvites,
  auditLog,
  timezone,
  onSendInvite,
  onAcceptInvite,
  onRevokeInvite,
  onUpdateViewer,
  onRemoveViewer,
}) => {
  const [inviteEmail, setInviteEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  if (demoMode) {
    return (
      <div className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-3 text-sm">
        <h2 className="text-base font-semibold">Family sharing in Demo mode</h2>
        <p className="text-slate-600 dark:text-slate-400">
          Use the member switcher in the top bar to view the three made-up adult demo profiles (Arjun Mehta, Priya Nair, and Rajesh Kapoor). Exit demo mode to send real 7-day email invites backed by Firestore security rules.
        </p>
      </div>
    );
  }

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    if (!inviteEmail.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    setSending(true);
    try {
      await onSendInvite(inviteEmail.trim());
      setInviteEmail('');
      setMsg('7-day invitation created. Ask the adult to sign in with that exact Google email and accept on their Family page.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send invite.');
    } finally {
      setSending(false);
    }
  };

  const viewers = memberDoc ? Object.values(memberDoc.viewers || {}) : [];
  const acceptedUnconfigured = sentInvites.filter(
    (inv) =>
      inv.status === 'accepted' &&
      inv.acceptedByUid &&
      !memberDoc?.viewers?.[inv.acceptedByUid]
  );

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Send Invite */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <div>
          <h2 className="text-base font-semibold">Invite an adult</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Invites expire in 7 days. Everything starts OFF by default until you explicitly enable categories. Permissions are enforced by Firestore security rules.
          </p>
        </div>
        <form onSubmit={handleInvite} className="flex flex-wrap gap-2">
          <input
            type="email"
            required
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
            placeholder="adult-family@example.com"
            className="flex-1 min-w-[220px] px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
          />
          <button
            type="submit"
            disabled={sending}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-sm font-medium"
          >
            <UserPlus className="w-4 h-4" />
            {sending ? 'Sending...' : 'Send 7-day invite'}
          </button>
        </form>
        {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
        {msg && <p className="text-xs text-teal-700 dark:text-teal-400">{msg}</p>}
      </section>

      {/* Incoming Invites */}
      {incomingInvites.length > 0 && (
        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
          <h2 className="text-base font-semibold">Invitations sent to you</h2>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {incomingInvites.map((inv) => {
              const expired = new Date(inv.expiresAt).getTime() < Date.now();
              return (
                <li key={inv.id} className="py-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                  <div>
                    <p className="font-medium">{inv.fromName} ({inv.fromEmail})</p>
                    <p className="text-xs text-slate-500">
                      Status: {expired && inv.status === 'pending' ? 'expired' : inv.status} · Expires {formatLocalDateTime(inv.expiresAt, timezone)}
                    </p>
                  </div>
                  {inv.status === 'pending' && !expired && (
                    <button
                      type="button"
                      onClick={() => onAcceptInvite(inv)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-medium"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Accept invite
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Accepted invites waiting for owner to configure categories */}
      {acceptedUnconfigured.length > 0 && (
        <section className="bg-white dark:bg-[#111C21] border border-teal-200 dark:border-teal-800 rounded-2xl p-5 space-y-3">
          <h2 className="text-base font-semibold">Accepted invites — ready to configure</h2>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            {acceptedUnconfigured.map((inv) => (
              <li key={inv.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-medium">{inv.acceptedByName || inv.toEmail} ({inv.toEmail})</p>
                  <p className="text-xs text-slate-500">Accepted · All categories currently OFF</p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateViewer(
                      inv.acceptedByUid!,
                      inv.toEmail,
                      inv.acceptedByName || inv.toEmail,
                      { ...EMPTY_CATEGORIES }
                    )
                  }
                  className="px-3 py-1.5 rounded-lg border border-teal-400 dark:border-teal-700 text-teal-800 dark:text-teal-300 text-xs font-medium"
                >
                  Add to viewers (all OFF)
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Active Viewers & Per-Category Switches */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <h2 className="text-base font-semibold">People with viewer access</h2>
        {viewers.length === 0 ? (
          <p className="text-sm text-slate-500">No one else currently has access to your data.</p>
        ) : (
          <div className="space-y-4">
            {viewers.map((v) => (
              <div key={v.uid} className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-sm">{v.name}</p>
                    <p className="text-xs text-slate-500">{v.email} · Added {formatLocalDateTime(v.grantedAt, timezone)}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveViewer(v.uid)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-400 text-xs font-medium hover:bg-red-50 dark:hover:bg-red-950/30"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Revoke immediately
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {SHARE_LABELS.map(({ key, label, note }) => {
                    const enabled = Boolean(v.categories[key]);
                    return (
                      <label
                        key={key}
                        className="flex items-start gap-2.5 p-2.5 rounded-lg bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-700 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={enabled}
                          onChange={(e) =>
                            onUpdateViewer(v.uid, v.email, v.name, {
                              ...v.categories,
                              [key]: e.target.checked,
                            })
                          }
                          className="mt-0.5 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                        />
                        <div className="text-xs">
                          <span className="font-medium text-slate-900 dark:text-slate-100 block">{label}</span>
                          <span className="text-slate-500">{note}</span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Sent Invites */}
      {sentInvites.length > 0 && (
        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-2">
          <h2 className="text-sm font-semibold">Sent invitations</h2>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            {sentInvites.map((inv) => (
              <li key={inv.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span>{inv.toEmail}</span>
                  <span className="text-xs text-slate-500 ml-2">
                    {inv.status} · expires {formatLocalDateTime(inv.expiresAt, timezone)}
                  </span>
                </div>
                {inv.status === 'pending' && (
                  <button
                    type="button"
                    onClick={() => onRevokeInvite(inv)}
                    className="text-xs text-red-700 dark:text-red-400 hover:underline font-medium"
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Audit Log */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-2">
        <h2 className="text-base font-semibold">Access audit log</h2>
        {auditLog.length === 0 ? (
          <p className="text-sm text-slate-500">No access changes recorded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            {auditLog.slice(0, 25).map((entry) => (
              <li key={entry.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate-700 dark:text-slate-300">{entry.detail}</span>
                <span className="text-xs text-slate-400 tabular-nums">
                  {formatLocalDateTime(entry.timestamp, timezone)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
