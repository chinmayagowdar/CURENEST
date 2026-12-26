import React, { useEffect, useRef, useState } from 'react';
import { Battery, Bluetooth, BluetoothOff, HeartPulse } from 'lucide-react';
import {
  ActiveMemberContext,
  DeviceHistoryEntry,
  HealthRecord,
  MemberSettings,
  MetricType,
} from '../types/health';
import { getSourcesForMetric } from '../lib/analytics';
import { formatLocalDateTime, METRIC_META } from '../lib/units';
import { ParsedRecordDraft } from '../types/healthConnect';
import { HealthConnectImporter } from '../components/HealthConnectImporter';
import { GoogleFitSyncCard } from '../components/GoogleFitSyncCard';

interface DevicesPageProps {
  member: ActiveMemberContext;
  records: HealthRecord[];
  settings: MemberSettings;
  history: DeviceHistoryEntry[];
  onSavePreferredSource: (metric: MetricType, source: string) => Promise<void>;
  onSaveBluetoothReading: (
    bpmAvg: number,
    deviceName: string,
    startIso: string,
    endIso: string
  ) => Promise<void>;
  onLogDeviceEvent: (
    deviceName: string,
    event: DeviceHistoryEntry['event'],
    detail: string
  ) => Promise<void>;
  onAddManualEntry: () => void;
  onImportHealthConnect: (
    records: ParsedRecordDraft[],
    summary: { fileName: string; totalInFile: number; skippedDuplicates: number },
    onProgress: (saved: number, total: number) => void
  ) => Promise<void>;
  getAuthToken: () => Promise<string | null>;
  onSaveGoogleFitRecords: (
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
}

// Type-safe minimal Web Bluetooth interface
interface WebBluetoothDevice {
  name?: string;
  gatt?: {
    connected: boolean;
    connect: () => Promise<WebBluetoothGattServer>;
    disconnect: () => void;
  };
  addEventListener: (event: string, cb: () => void) => void;
  removeEventListener: (event: string, cb: () => void) => void;
}
interface WebBluetoothGattServer {
  getPrimaryService: (uuid: number | string) => Promise<{
    getCharacteristic: (uuid: number | string) => Promise<{
      startNotifications: () => Promise<unknown>;
      readValue: () => Promise<DataView>;
      addEventListener: (event: string, cb: (e: Event) => void) => void;
      removeEventListener: (event: string, cb: (e: Event) => void) => void;
    }>;
  }>;
}
interface NavigatorWithBluetooth extends Navigator {
  bluetooth?: {
    requestDevice: (options: {
      filters?: Array<{ services: Array<number | string> }>;
      optionalServices?: Array<number | string>;
    }) => Promise<WebBluetoothDevice>;
  };
}

function parseHeartRateValue(dataView: DataView): number {
  const flags = dataView.getUint8(0);
  const is16Bit = (flags & 0x01) !== 0;
  return is16Bit ? dataView.getUint16(1, true) : dataView.getUint8(1);
}

export const DevicesPage: React.FC<DevicesPageProps> = ({
  member,
  records,
  settings,
  history,
  onSavePreferredSource,
  onSaveBluetoothReading,
  onLogDeviceEvent,
  onAddManualEntry,
  onImportHealthConnect,
  getAuthToken,
  onSaveGoogleFitRecords,
}) => {
  const supported = typeof navigator !== 'undefined' && Boolean((navigator as NavigatorWithBluetooth).bluetooth);
  const [status, setStatus] = useState<'Not connected' | 'Connecting...' | 'Connected' | 'Disconnected'>('Not connected');
  const [deviceName, setDeviceName] = useState<string>('');
  const [liveBpm, setLiveBpm] = useState<number | null>(null);
  const [batteryPct, setBatteryPct] = useState<number | null>(null);
  const [lastReadingAt, setLastReadingAt] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);

  const deviceRef = useRef<WebBluetoothDevice | null>(null);
  const samplesRef = useRef<number[]>([]);
  const minuteStartRef = useRef<string>(new Date().toISOString());

  useEffect(() => {
    const interval = setInterval(async () => {
      if (status !== 'Connected' || samplesRef.current.length === 0) return;
      const samples = samplesRef.current.splice(0, samplesRef.current.length);
      const avg = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
      const endIso = new Date().toISOString();
      const startIso = minuteStartRef.current;
      minuteStartRef.current = endIso;
      try {
        await onSaveBluetoothReading(avg, deviceName || 'Bluetooth HR watch', startIso, endIso);
      } catch (err) {
        setLastError(err instanceof Error ? err.message : 'Failed to save minute summary.');
      }
    }, 60000);
    return () => clearInterval(interval);
  }, [status, deviceName, onSaveBluetoothReading]);

  const connectBluetooth = async () => {
    const nav = navigator as NavigatorWithBluetooth;
    if (!nav.bluetooth) {
      setLastError('Web Bluetooth is not supported in this browser. Use Chrome or Edge on desktop/Android, or enter readings manually.');
      return;
    }

    setLastError(null);
    setStatus('Connecting...');
    try {
      const device = await nav.bluetooth.requestDevice({
        filters: [{ services: [0x180d] }],
        optionalServices: [0x180f],
      });
      deviceRef.current = device;
      const name = device.name || 'Bluetooth Heart Rate Watch';
      setDeviceName(name);

      const handleDisconnect = () => {
        setStatus('Disconnected');
        setLiveBpm(null);
        onLogDeviceEvent(name, 'disconnected', 'Watch disconnected.').catch(() => {});
      };
      device.addEventListener('gattserverdisconnected', handleDisconnect);

      const server = await device.gatt!.connect();
      const hrService = await server.getPrimaryService(0x180d);
      const hrChar = await hrService.getCharacteristic(0x2a37);
      await hrChar.startNotifications();

      minuteStartRef.current = new Date().toISOString();
      samplesRef.current = [];

      hrChar.addEventListener('characteristicvaluechanged', (ev: Event) => {
        const target = ev.target as unknown as { value: DataView };
        const bpm = parseHeartRateValue(target.value);
        if (bpm >= 25 && bpm <= 240) {
          setLiveBpm(bpm);
          setLastReadingAt(new Date().toISOString());
          samplesRef.current.push(bpm);
        }
      });

      // Optional standard Battery service (0x180F)
      try {
        const batService = await server.getPrimaryService(0x180f);
        const batChar = await batService.getCharacteristic(0x2a19);
        const batVal = await batChar.readValue();
        setBatteryPct(batVal.getUint8(0));
      } catch {
        setBatteryPct(null);
      }

      setStatus('Connected');
      await onLogDeviceEvent(name, 'connected', 'Connected to standard Heart Rate service (0x180D).');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to connect via Bluetooth.';
      setStatus('Not connected');
      setLastError(msg);
      if (deviceName) {
        await onLogDeviceEvent(deviceName, 'error', msg).catch(() => {});
      }
    }
  };

  const disconnectBluetooth = async () => {
    if (deviceRef.current?.gatt?.connected) {
      deviceRef.current.gatt.disconnect();
    }
    setStatus('Not connected');
    setLiveBpm(null);
  };

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Web Bluetooth Watch Card */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Bluetooth watch (Heart Rate 0x180D &amp; Battery 0x180F)</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Status comes strictly from a real Web Bluetooth connection. Never shows made-up readings. Saves one summary per minute while open.
            </p>
          </div>
          <span className="text-xs font-medium text-slate-700 dark:text-slate-300 tabular-nums">
            Status: {status}
          </span>
        </div>

        {!supported && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 p-4 text-sm text-amber-900 dark:text-amber-200 space-y-2">
            <p>
              This browser does not support Web Bluetooth (supported in Chrome and Edge, not Safari or iPhone browsers). You can enter readings manually instead.
            </p>
            <button
              type="button"
              onClick={onAddManualEntry}
              className="px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-medium"
            >
              Add reading manually
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/50">
            <p className="text-xs text-slate-500">Live heart rate</p>
            <div className="flex items-center gap-2 mt-1">
              <HeartPulse className="w-4 h-4 text-teal-600" />
              <span className="text-2xl font-semibold tabular-nums">
                {liveBpm !== null ? `${liveBpm} bpm` : 'No data'}
              </span>
            </div>
          </div>
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/50">
            <p className="text-xs text-slate-500">Battery</p>
            <div className="flex items-center gap-2 mt-1">
              <Battery className="w-4 h-4 text-slate-500" />
              <span className="text-2xl font-semibold tabular-nums">
                {batteryPct !== null ? `${batteryPct}%` : 'No data'}
              </span>
            </div>
          </div>
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/50">
            <p className="text-xs text-slate-500">Last reading</p>
            <p className="text-sm font-medium mt-2 tabular-nums">
              {lastReadingAt ? formatLocalDateTime(lastReadingAt, settings.timezone) : 'No readings yet'}
            </p>
          </div>
        </div>

        {lastError && (
          <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300">
            Last error: {lastError}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {status === 'Connected' ? (
            <button
              type="button"
              onClick={disconnectBluetooth}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 text-sm font-medium"
            >
              <BluetoothOff className="w-4 h-4" />
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              disabled={!supported || (!member.isSelf && !member.isDemo)}
              onClick={connectBluetooth}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-sm font-medium"
            >
              <Bluetooth className="w-4 h-4" />
              Connect by Bluetooth
            </button>
          )}
          <button
            type="button"
            onClick={onAddManualEntry}
            className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Enter manually
          </button>
        </div>
      </section>

      {/* Google Fit REST API Sync (server-side OAuth) */}
      <GoogleFitSyncCard
        member={member}
        timezone={settings.timezone}
        history={history}
        getAuthToken={getAuthToken}
        onSaveSyncedRecords={onSaveGoogleFitRecords}
        onLogDeviceEvent={onLogDeviceEvent}
      />

      {/* Import from Health Connect (.zip -> local Web Worker SQLite) */}
      <HealthConnectImporter
        member={member}
        existingRecords={records}
        history={history}
        timezone={settings.timezone}
        onConfirmImport={onImportHealthConnect}
      />

      {/* Preferred Source Selector per Metric */}
      {(member.isSelf || member.isDemo) && (
        <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
          <div>
            <h2 className="text-base font-semibold">Preferred source per metric</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Steps and sleep never merge across sources. Choose which source takes priority when multiple apps exist.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {(Object.keys(METRIC_META) as MetricType[]).map((m) => {
              const sources = getSourcesForMetric(records, m);
              return (
                <div key={m} className="space-y-1">
                  <label className="block text-sm font-medium">{METRIC_META[m].label}</label>
                  <select
                    value={settings.preferredSource[m] || 'auto'}
                    onChange={(e) => onSavePreferredSource(m, e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  >
                    <option value="auto">Most recent source (automatic)</option>
                    {sources.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Connection History */}
      <section className="bg-white dark:bg-[#111C21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-2">
        <h2 className="text-base font-semibold">Connection history</h2>
        {history.length === 0 ? (
          <p className="text-sm text-slate-500">No connection events recorded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            {history.slice(0, 20).map((h) => (
              <li key={h.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="font-medium">{h.deviceName}</strong> · {h.event} · {h.detail}
                </span>
                <span className="text-xs text-slate-400 tabular-nums">
                  {formatLocalDateTime(h.timestamp, settings.timezone)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
