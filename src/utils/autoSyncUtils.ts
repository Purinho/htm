export const AUTO_PUSH_DEBOUNCE_MS = 2500;
export const AUTO_PULL_FOCUS_COOLDOWN_MS = 10_000;
export const AUTO_PULL_INTERVAL_HALL_MS = 30_000;
export const AUTO_PULL_INTERVAL_DEFAULT_MS = 60_000;
export const REALTIME_PULL_DEBOUNCE_MS = 400;
export const AUTO_SYNC_BACKOFF_STEPS_MS = [10_000, 30_000, 60_000] as const;
export const CLUB_SYNC_BROADCAST_EVENT = 'club_updated';

export function buildClubSyncChannelName(clubId: string): string {
  return `club-sync:${clubId}`;
}

export function computeSyncBackoffMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) {
    return 0;
  }
  const index = Math.min(consecutiveFailures - 1, AUTO_SYNC_BACKOFF_STEPS_MS.length - 1);
  return AUTO_SYNC_BACKOFF_STEPS_MS[index];
}

export function shouldAllowFocusPull(
  lastPullAtMs: number | null,
  nowMs: number,
  cooldownMs = AUTO_PULL_FOCUS_COOLDOWN_MS
): boolean {
  if (lastPullAtMs === null) {
    return true;
  }
  return nowMs - lastPullAtMs >= cooldownMs;
}

export function getAutoPullIntervalMs(isHallLiveMode: boolean): number {
  return isHallLiveMode ? AUTO_PULL_INTERVAL_HALL_MS : AUTO_PULL_INTERVAL_DEFAULT_MS;
}

export interface ClubSyncBroadcastPayload {
  senderId?: unknown;
  clubId?: unknown;
  updatedAt?: unknown;
}

export function shouldProcessBroadcastSignal(
  payload: ClubSyncBroadcastPayload | null | undefined,
  selfClientId: string,
  expectedClubId: string
): boolean {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  if (typeof payload.senderId !== 'string' || payload.senderId.trim().length === 0) {
    return false;
  }
  if (payload.senderId === selfClientId) {
    return false;
  }
  if (payload.clubId !== undefined && payload.clubId !== expectedClubId) {
    return false;
  }
  return true;
}

/**
 * Deterministic deep equality for JSON-like records.
 * Keys with value `undefined` are ignored, while `null` is treated as a concrete value.
 */
export function areRecordsEquivalent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!areRecordsEquivalent(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;

  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);

  if (keysA.length !== keysB.length) {
    return false;
  }

  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key) || objB[key] === undefined) {
      return false;
    }
    if (!areRecordsEquivalent(objA[key], objB[key])) {
      return false;
    }
  }

  return true;
}

function parseUpdatedAtMs(updatedAt?: string): number {
  if (!updatedAt) return 0;
  const parsed = Date.parse(updatedAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Selects remote rows that should overwrite or insert into local IndexedDB.
 * Skips rows with pending local outbox edits and avoids rewriting unchanged rows.
 */
export function mergeRemoteRowsByUpdatedAt<T extends { id: string; updated_at?: string }>(
  localRows: T[],
  remoteRows: T[],
  pendingIds: Set<string>
): T[] {
  const localMap = new Map(localRows.map((row) => [row.id, row]));
  const toPut: T[] = [];

  for (const remote of remoteRows) {
    if (pendingIds.has(remote.id)) {
      continue;
    }
    const local = localMap.get(remote.id);
    if (!local) {
      toPut.push(remote);
      continue;
    }
    const remoteTs = parseUpdatedAtMs(remote.updated_at);
    const localTs = parseUpdatedAtMs(local.updated_at);
    if (remoteTs < localTs) {
      continue;
    }
    if (remoteTs > localTs || !areRecordsEquivalent(local, remote)) {
      toPut.push(remote);
    }
  }

  return toPut;
}

/**
 * Selects remote rows without an `updated_at` timestamp (e.g. `team_members`)
 * that differ from the local copy and are not blocked by pending outbox changes.
 */
export function mergeRemoteRowsWithoutTimestamp<T extends { id: string }>(
  localRows: T[],
  remoteRows: T[],
  pendingIds: Set<string>
): T[] {
  const localMap = new Map(localRows.map((row) => [row.id, row]));
  const toPut: T[] = [];

  for (const remote of remoteRows) {
    if (pendingIds.has(remote.id)) {
      continue;
    }
    const local = localMap.get(remote.id);
    if (!local || !areRecordsEquivalent(local, remote)) {
      toPut.push(remote);
    }
  }

  return toPut;
}

export type SyncIndicatorState =
  | 'LOCAL'
  | 'OFFLINE'
  | 'SYNCING'
  | 'ERROR'
  | 'PENDING'
  | 'SYNCED';

export interface SyncIndicatorInput {
  isOnline: boolean;
  isCloudActive: boolean;
  isSyncing: boolean;
  pendingSyncCount: number;
  lastErrorMessage: string | null;
  isRealtimeConnected: boolean;
  lastSyncedAt: string | null;
}

export interface SyncIndicatorModel {
  state: SyncIndicatorState;
  label: string;
  shortLabel: string;
  tooltip: string;
}

function formatSyncTimeDe(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toLocaleTimeString('de-DE', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

export function deriveSyncIndicatorModel(input: SyncIndicatorInput): SyncIndicatorModel {
  if (!input.isCloudActive) {
    return {
      state: 'LOCAL',
      label: 'Demo / Lokal',
      shortLabel: 'Lokal',
      tooltip: 'Lokaler Offline-First-Modus (keine Cloud-Synchronisation aktiv)'
    };
  }

  if (input.isSyncing) {
    return {
      state: 'SYNCING',
      label: 'Synchronisiert…',
      shortLabel: 'Sync…',
      tooltip: 'Daten werden gerade mit der Cloud abgeglichen…'
    };
  }

  if (!input.isOnline) {
    const label =
      input.pendingSyncCount > 0 ? `Offline (${input.pendingSyncCount})` : 'Offline';
    return {
      state: 'OFFLINE',
      label,
      shortLabel: label,
      tooltip:
        input.pendingSyncCount > 0
          ? `${input.pendingSyncCount} lokale Änderung(en) warten auf eine Internetverbindung`
          : 'Keine Internetverbindung – Änderungen werden lokal gespeichert'
    };
  }

  if (input.lastErrorMessage) {
    const label =
      input.pendingSyncCount > 0
        ? `Sync pausiert (${input.pendingSyncCount})`
        : 'Sync-Fehler';
    return {
      state: 'ERROR',
      label,
      shortLabel: input.pendingSyncCount > 0 ? `Fehler (${input.pendingSyncCount})` : 'Fehler',
      tooltip: `Letzter Sync-Fehler: ${input.lastErrorMessage} · Klicken für sofortigen Abgleich`
    };
  }

  if (input.pendingSyncCount > 0) {
    return {
      state: 'PENDING',
      label: `${input.pendingSyncCount} ausstehend`,
      shortLabel: `${input.pendingSyncCount} ↑`,
      tooltip: `${input.pendingSyncCount} Änderung(en) werden automatisch hochgeladen · Klicken für sofortigen Abgleich`
    };
  }

  const realtimePart = input.isRealtimeConnected
    ? 'Live-Sync aktiv (Realtime)'
    : 'Auto-Sync aktiv';
  const timeStr = formatSyncTimeDe(input.lastSyncedAt);
  const timePart = timeStr ? ` · Letzter Abgleich: ${timeStr}` : '';

  return {
    state: 'SYNCED',
    label: 'Aktuell',
    shortLabel: 'Aktuell',
    tooltip: `${realtimePart}${timePart} · Klicken für sofortigen Abgleich`
  };
}
