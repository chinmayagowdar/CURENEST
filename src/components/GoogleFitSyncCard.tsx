import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Check,
  Copy,
  Link2,
  RefreshCw,
  Unlink,
} from 'lucide-react';
import { ActiveMemberContext, DeviceHistoryEntry } from '../types/health';
import { ParsedRecordDraft } from '../types/healthConnect';
import { formatLocalDateTime } from '../lib/units';

interface GoogleFitStatus {
  configured: boolean;
  apiKeyConfigured?: boolean;
  missingSecrets: string[];
  connected: boolean;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  redirectUri: string;
  jsOrigin?: string;
  scopes: string[];
  clientId?: string;
  clientIdEnvVar?: string;
}

interface GoogleFitSyncResponse {
  records: ParsedRecordDraft[];
  counts: { stepsDays: number; heartRateMinutes: number; sleepSessions: number };
  dateRange: { startIso: string; endIso: string; timezone: string };
  warnings: string[];
  syncedAt: string;
}

interface GoogleFitSyncCardProps {
  member: ActiveMemberContext;
  timezone: string;
  history: DeviceHistoryEntry[];
  getAuthToken: () => Promise<string | null>;
  onSaveSyncedRecords: (
    records: ParsedRecordDraft[],
    summary: {
      stepsDays: number;
      heartRateMinutes: number;
      sleepSessions: number;
      warnings: string[];
      syncedAt: string;
    },
    onProgress: (saved: number, total: number) => void
  ) => Promise<void>;
  onLogDeviceEvent: (
    deviceName: string,
    event: DeviceHistoryEntry['event'],
    detail: string
  ) => Promise<void>;
}

export const GoogleFitSyncCard: React.FC<GoogleFitSyncCardProps> = ({
  member,
  timezone,
  history,
  getAuthToken,
  onSaveSyncedRecords,
  onLogDeviceEvent,
}) => {
  const [status, setStatus] = useState<GoogleFitStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [saveProgress, setSaveProgress] = useState<{ saved: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'uri' | 'origin' | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);

  const canConnect = member.isSelf && !member.isDemo;

  const clientOrigin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const clientRedirectUri =
    typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : '';

  const historyLastSync = useMemo(
    () =>
      history.find(
        (h) => h.deviceName === 'Google Fit' && h.event === 'reading_saved'
      )?.timestamp || null,
    [history]
  );

  const displayLastSync = status?.lastSyncAt || historyLastSync;

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  const fetchStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const token = await getAuthToken();
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const resp = await fetch('/api/google-fit/status', {
        credentials: 'include',
        headers,
      });
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `Unable to check Google Fit status (HTTP ${resp.status}).`);
      }
      const data = (await resp.json()) as GoogleFitStatus;
      setStatus(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to check Google Fit status.');
    } finally {
      setLoadingStatus(false);
    }
  }, [getAuthToken]);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus, member.uid]);

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      // Strict exact same-origin check and active popup verification
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      const data = event.data as { type?: string; provider?: string; error?: string } | null;
      if (!data || data.provider !== 'google_fit') return;

      stopPolling();
      popupRef.current = null;
      setConnecting(false);

      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        setError(null);
        setSuccessMsg('Google Fit connected. Click "Sync now" to pull the last 30 days.');
        await onLogDeviceEvent('Google Fit', 'connected', 'Connected read-only Google Fit scopes.');
        await fetchStatus();
      } else if (data.type === 'OAUTH_AUTH_ERROR') {
        const msg = data.error || 'Google Fit authorization failed.';
        setError(msg);
        await onLogDeviceEvent('Google Fit', 'error', msg).catch(() => {});
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [fetchStatus, onLogDeviceEvent]);

  const handleConnect = async () => {
    if (!canConnect) return;
    setError(null);
    setSuccessMsg(null);
    setConnecting(true);

    try {
      const token = await getAuthToken();
      if (!token) {
        throw new Error('Please sign in with your Google account first.');
      }

      const resp = await fetch('/api/google-fit/auth-url', {
        credentials: 'include',
        headers: { Authorization: `Bearer ${token}` },
      });
      const payload = (await resp.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!resp.ok || !payload.url) {
        throw new Error(payload.error || `Failed to start Google Fit sign-in (HTTP ${resp.status}).`);
      }

      const popup = window.open(payload.url, 'google_fit_oauth', 'width=600,height=700');
      if (!popup) {
        setConnecting(false);
        setError('Popup was blocked by your browser. Please allow popups for this site and try again.');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        await fetchStatus();
      }, 500);
    } catch (err) {
      setConnecting(false);
      setError(err instanceof Error ? err.message : 'Could not initiate Google Fit connection.');
    }
  };

  const handleSync = async () => {
    if (!canConnect) return;
    setError(null);
    setSuccessMsg(null);
    setSyncing(true);
    setSaveProgress(null);

    try {
      const token = await getAuthToken();
      if (!token) {
        throw new Error('Please sign in with your Google account first.');
      }

      const resp = await fetch('/api/google-fit/sync', {
        method: 'POST',
        credentials: 'include',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ timezone }),
      });
      const payload = (await resp.json().catch(() => ({}))) as Partial<GoogleFitSyncResponse> & {
        error?: string;
      };
      if (!resp.ok) {
        throw new Error(payload.error || `Google Fit sync failed (HTTP ${resp.status}).`);
      }

      const records = payload.records || [];
      const counts = payload.counts || { stepsDays: 0, heartRateMinutes: 0, sleepSessions: 0 };
      const warnings = payload.warnings || [];
      const syncedAt = payload.syncedAt || new Date().toISOString();

      await onSaveSyncedRecords(
        records,
        {
          ...counts,
          warnings,
          syncedAt,
        },
        (saved, total) => setSaveProgress({ saved, total })
      );

      setStatus((prev) =>
        prev
          ? {
              ...prev,
              lastSyncAt: syncedAt,
              lastError: warnings.length > 0 ? warnings.join(' | ') : null,
            }
          : prev
      );

      if (records.length === 0) {
        setSuccessMsg(
          'Synced successfully. No steps, heart rate, or sleep records were found in Google Fit for the last 30 days.'
        );
      } else {
        setSuccessMsg(
          `Synced ${counts.stepsDays} step days, ${counts.heartRateMinutes} heart rate minute summaries, and ${counts.sleepSessions} sleep sessions (source: Google Fit).`
        );
      }
      if (warnings.length > 0) {
        setError(warnings.join(' | '));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Fit sync failed.';
      setError(msg);
      await onLogDeviceEvent('Google Fit', 'error', msg).catch(() => {});
      await fetchStatus();
    } finally {
      setSyncing(false);
      setSaveProgress(null);
    }
  };

  const handleDisconnect = async () => {
    if (!canConnect) return;
    setError(null);
    setSuccessMsg(null);
    setDisconnecting(true);
    try {
      const token = await getAuthToken();
      if (!token) throw new Error('Please sign in first.');
      const resp = await fetch('/api/google-fit/disconnect', {
        method: 'POST',
        credentials: 'include',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Failed to disconnect Google Fit.');
      }
      await onLogDeviceEvent('Google Fit', 'disconnected', 'Disconnected Google Fit and cleared server tokens.');
      setSuccessMsg('Google Fit disconnected. Previously saved readings remain in your account.');
      await fetchStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect Google Fit.');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleCopyValue = async (field: 'uri' | 'origin', val: string) => {
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  const resolvedOrigin = status?.jsOrigin || clientOrigin;
  const resolvedRedirectUri = status?.redirectUri || clientRedirectUri;

  const statusLabel = loadingStatus
    ? 'Checking...'
    : !status?.configured
    ? 'Not configured'
    : status.connected
    ? 'Connected'
    : 'Not connected';

  const displayedError = error || (!loadingStatus && status?.lastError ? status.lastError : null);

  return (
    <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Activity className="w-4 h-4 text-teal-600 shrink-0" />
            Google Fit (REST API)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Syncs the last 30 days of daily steps, 15-minute heart rate summaries, and sleep sessions using read-only OAuth scopes with offline access. Secrets and tokens stay strictly on the server.
          </p>
        </div>
        <div className="text-right text-xs text-slate-600 dark:text-slate-400 tabular-nums space-y-0.5">
          <div className="font-medium text-slate-800 dark:text-slate-200">
            Status: {statusLabel}
          </div>
          <div>
            Last sync: {displayLastSync ? formatLocalDateTime(displayLastSync, timezone) : 'Never'}
          </div>
        </div>
      </div>

      {/* Missing Secrets notice (only shown when server secrets are unset) */}
      {!loadingStatus && status && !status.configured && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-4 text-xs text-amber-900 dark:text-amber-200 space-y-2">
          <p className="font-medium">
            Missing server secret(s) in Settings &gt; Secrets:
          </p>
          <p className="font-mono text-[11px]">
            {status.missingSecrets.join(', ')}
          </p>
        </div>
      )}

      {/* Temporary diagnostic: shows the exact client_id sent to Google. Never includes the client secret. */}
      {!loadingStatus && status && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3.5 text-xs text-amber-900 dark:text-amber-200 space-y-1.5">
          <p className="font-medium">Temporary debug — Google OAuth client_id</p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-amber-800/80 dark:text-amber-300/80 min-w-[140px]">client_id in OAuth URL:</span>
            <code className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 font-mono text-[11px] break-all">
              {status.clientId ? status.clientId : '(empty — GOOGLE_FIT_CLIENT_ID is not set)'}
            </code>
          </div>
          <p>
            Environment variable:{' '}
            <span className="font-mono">{status.clientIdEnvVar || 'GOOGLE_FIT_CLIENT_ID'}</span>
          </p>
        </div>
      )}

      {/* Exact Google Cloud Console OAuth settings */}
      {!loadingStatus && (resolvedOrigin || resolvedRedirectUri) && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5 text-xs space-y-2">
          <p className="font-medium text-slate-700 dark:text-slate-300">
            Google Cloud OAuth client settings
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-slate-500 dark:text-slate-400 min-w-[140px]">JavaScript origin:</span>
            <code className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[11px] break-all">
              {resolvedOrigin}
            </code>
            <button
              type="button"
              onClick={() => handleCopyValue('origin', resolvedOrigin)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 text-[11px] font-medium"
            >
              <Copy className="w-3 h-3" />
              {copiedField === 'origin' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-slate-500 dark:text-slate-400 min-w-[140px]">Authorized redirect URI:</span>
            <code className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[11px] break-all">
              {resolvedRedirectUri}
            </code>
            <button
              type="button"
              onClick={() => handleCopyValue('uri', resolvedRedirectUri)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 text-[11px] font-medium"
            >
              <Copy className="w-3 h-3" />
              {copiedField === 'uri' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}

      {!canConnect && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {member.isDemo
            ? 'Google Fit sync is unavailable in Demo mode. Sign in with your Google account to connect real data.'
            : 'Google Fit sync is available only for your own account.'}
        </p>
      )}

      {/* Saving progress */}
      {syncing && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 tabular-nums">
            <span>
              {saveProgress
                ? `Saving ${saveProgress.saved} of ${saveProgress.total} records to Firestore...`
                : 'Fetching last 30 days from Google Fit...'}
            </span>
            {saveProgress && saveProgress.total > 0 && (
              <span>{Math.round((saveProgress.saved / saveProgress.total) * 100)}%</span>
            )}
          </div>
          <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full bg-teal-600 transition-all duration-150 ${!saveProgress ? 'animate-pulse w-1/3' : ''}`}
              style={
                saveProgress && saveProgress.total > 0
                  ? { width: `${Math.min(100, Math.max(4, Math.round((saveProgress.saved / saveProgress.total) * 100)))}%` }
                  : undefined
              }
            />
          </div>
        </div>
      )}

      {displayedError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3.5 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="break-words">{displayedError}</span>
        </div>
      )}

      {successMsg && (
        <div className="rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 p-3.5 flex items-start gap-2.5 text-xs text-teal-800 dark:text-teal-200">
          <Check className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{successMsg}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {status?.connected ? (
          <>
            <button
              type="button"
              onClick={handleSync}
              disabled={!canConnect || syncing || disconnecting}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-sm font-medium transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing...' : 'Sync now'}
            </button>
            <button
              type="button"
              onClick={handleDisconnect}
              disabled={!canConnect || syncing || disconnecting}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50 text-sm font-medium transition-colors"
            >
              <Unlink className="w-4 h-4" />
              {disconnecting ? 'Disconnecting...' : 'Disconnect'}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={handleConnect}
            disabled={!canConnect || loadingStatus || connecting || !status?.configured}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-sm font-medium transition-colors"
          >
            <Link2 className="w-4 h-4" />
            {connecting ? 'Connecting...' : 'Connect Google Fit'}
          </button>
        )}

        <button
          type="button"
          onClick={handleSync}
          disabled={!canConnect || !status?.connected || syncing || disconnecting}
          className={
            status?.connected
              ? 'hidden'
              : 'inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-500 text-sm font-medium disabled:opacity-50'
          }
        >
          <RefreshCw className="w-4 h-4" />
          Sync now
        </button>
      </div>

      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        Read-only scopes: <span className="font-mono">fitness.activity.read</span> ·{' '}
        <span className="font-mono">fitness.heart_rate.read</span> ·{' '}
        <span className="font-mono">fitness.sleep.read</span>. Records are saved with source{' '}
        <strong className="font-medium text-slate-700 dark:text-slate-300">Google Fit</strong> without merging steps from other sources.
      </p>
    </section>
  );
};
