import { describe, expect, it } from 'vitest';
import {
  AUTO_PULL_FOCUS_COOLDOWN_MS,
  AUTO_PULL_INTERVAL_DEFAULT_MS,
  AUTO_PULL_INTERVAL_HALL_MS,
  areRecordsEquivalent,
  buildClubSyncChannelName,
  computeSyncBackoffMs,
  deriveSyncIndicatorModel,
  getAutoPullIntervalMs,
  mergeRemoteRowsByUpdatedAt,
  mergeRemoteRowsWithoutTimestamp,
  shouldAllowFocusPull,
  shouldProcessBroadcastSignal
} from './autoSyncUtils';

describe('autoSyncUtils', () => {
  it('builds club-scoped sync channel names', () => {
    expect(buildClubSyncChannelName('abc-123')).toBe('club-sync:abc-123');
  });

  it('computes exponential-style backoff steps and clamps at maximum', () => {
    expect(computeSyncBackoffMs(0)).toBe(0);
    expect(computeSyncBackoffMs(-2)).toBe(0);
    expect(computeSyncBackoffMs(1)).toBe(10_000);
    expect(computeSyncBackoffMs(2)).toBe(30_000);
    expect(computeSyncBackoffMs(3)).toBe(60_000);
    expect(computeSyncBackoffMs(10)).toBe(60_000);
  });

  it('enforces focus pull cooldown', () => {
    expect(shouldAllowFocusPull(null, 5_000)).toBe(true);
    expect(shouldAllowFocusPull(10_000, 10_000 + AUTO_PULL_FOCUS_COOLDOWN_MS - 1)).toBe(false);
    expect(shouldAllowFocusPull(10_000, 10_000 + AUTO_PULL_FOCUS_COOLDOWN_MS)).toBe(true);
  });

  it('selects shorter background interval in hall live mode', () => {
    expect(getAutoPullIntervalMs(true)).toBe(AUTO_PULL_INTERVAL_HALL_MS);
    expect(getAutoPullIntervalMs(false)).toBe(AUTO_PULL_INTERVAL_DEFAULT_MS);
    expect(AUTO_PULL_INTERVAL_HALL_MS).toBeLessThan(AUTO_PULL_INTERVAL_DEFAULT_MS);
  });

  it('filters broadcast signals from self, malformed payloads, or other clubs', () => {
    expect(shouldProcessBroadcastSignal(null, 'client-a', 'club-1')).toBe(false);
    expect(shouldProcessBroadcastSignal({}, 'client-a', 'club-1')).toBe(false);
    expect(shouldProcessBroadcastSignal({ senderId: '' }, 'client-a', 'club-1')).toBe(false);
    expect(
      shouldProcessBroadcastSignal({ senderId: 'client-a', clubId: 'club-1' }, 'client-a', 'club-1')
    ).toBe(false);
    expect(
      shouldProcessBroadcastSignal({ senderId: 'client-b', clubId: 'club-2' }, 'client-a', 'club-1')
    ).toBe(false);
    expect(
      shouldProcessBroadcastSignal({ senderId: 'client-b', clubId: 'club-1' }, 'client-a', 'club-1')
    ).toBe(true);
    expect(shouldProcessBroadcastSignal({ senderId: 'client-b' }, 'client-a', 'club-1')).toBe(true);
  });

  it('compares records deterministically regardless of key order and undefined keys', () => {
    expect(
      areRecordsEquivalent(
        { id: '1', nested: { b: 2, a: 1 }, tags: ['x', 'y'], opt: undefined },
        { tags: ['x', 'y'], id: '1', nested: { a: 1, b: 2 } }
      )
    ).toBe(true);

    expect(areRecordsEquivalent({ id: '1', opt: null }, { id: '1' })).toBe(false);
    expect(areRecordsEquivalent({ id: '1', opt: null }, { id: '1', opt: 'val' })).toBe(false);
    expect(areRecordsEquivalent([1, 2], [1, 3])).toBe(false);
  });

  it('merges remote rows by updated_at while skipping unchanged rows and pending local edits', () => {
    const localRows = [
      { id: 'unchanged', title: 'Same', updated_at: '2026-12-01T10:00:00.000Z' },
      { id: 'same-ts-diff', title: 'Old', updated_at: '2026-12-01T10:00:00.000Z' },
      { id: 'newer-local', title: 'Local Newer', updated_at: '2026-12-01T12:00:00.000Z' },
      { id: 'older-local', title: 'Local Older', updated_at: '2026-12-01T09:00:00.000Z' },
      { id: 'pending-local', title: 'Pending', updated_at: '2026-12-01T08:00:00.000Z' }
    ];

    const remoteRows = [
      { updated_at: '2026-12-01T10:00:00.000Z', title: 'Same', id: 'unchanged' },
      { id: 'same-ts-diff', title: 'Updated', updated_at: '2026-12-01T10:00:00.000Z' },
      { id: 'newer-local', title: 'Remote Stale', updated_at: '2026-12-01T10:00:00.000Z' },
      { id: 'older-local', title: 'Remote Newer', updated_at: '2026-12-01T11:00:00.000Z' },
      { id: 'pending-local', title: 'Remote Overwrite Attempt', updated_at: '2026-12-01T13:00:00.000Z' },
      { id: 'brand-new', title: 'New Remote', updated_at: '2026-12-01T10:00:00.000Z' }
    ];

    const pendingIds = new Set(['pending-local']);
    const result = mergeRemoteRowsByUpdatedAt(localRows, remoteRows, pendingIds);

    expect(result.map((r) => r.id)).toEqual(['same-ts-diff', 'older-local', 'brand-new']);
  });

  it('merges timestamp-less rows only when new or changed and not pending', () => {
    const localRows = [
      { id: 'tm-1', team_id: 't1', club_member_id: 'm1', team_role: 'HEAD_COACH' },
      { id: 'tm-2', team_id: 't1', club_member_id: 'm2', team_role: 'ASSISTANT_COACH' },
      { id: 'tm-3', team_id: 't1', club_member_id: 'm3', team_role: 'ASSISTANT_COACH' }
    ];
    const remoteRows = [
      { id: 'tm-1', club_member_id: 'm1', team_id: 't1', team_role: 'HEAD_COACH' },
      { id: 'tm-2', team_id: 't1', club_member_id: 'm2', team_role: 'HEAD_COACH' },
      { id: 'tm-3', team_id: 't1', club_member_id: 'm3', team_role: 'HEAD_COACH' },
      { id: 'tm-4', team_id: 't1', club_member_id: 'm4', team_role: 'ASSISTANT_COACH' }
    ];

    const result = mergeRemoteRowsWithoutTimestamp(localRows, remoteRows, new Set(['tm-3']));
    expect(result.map((r) => r.id)).toEqual(['tm-2', 'tm-4']);
  });

  it('derives indicator models for all sync states', () => {
    expect(
      deriveSyncIndicatorModel({
        isOnline: true,
        isCloudActive: false,
        isSyncing: false,
        pendingSyncCount: 3,
        lastErrorMessage: null,
        isRealtimeConnected: false,
        lastSyncedAt: null
      }).state
    ).toBe('LOCAL');

    expect(
      deriveSyncIndicatorModel({
        isOnline: true,
        isCloudActive: true,
        isSyncing: true,
        pendingSyncCount: 2,
        lastErrorMessage: null,
        isRealtimeConnected: true,
        lastSyncedAt: null
      })
    ).toMatchObject({ state: 'SYNCING', label: 'Synchronisiert…', shortLabel: 'Sync…' });

    expect(
      deriveSyncIndicatorModel({
        isOnline: false,
        isCloudActive: true,
        isSyncing: false,
        pendingSyncCount: 2,
        lastErrorMessage: null,
        isRealtimeConnected: false,
        lastSyncedAt: null
      })
    ).toMatchObject({ state: 'OFFLINE', label: 'Offline (2)' });

    expect(
      deriveSyncIndicatorModel({
        isOnline: true,
        isCloudActive: true,
        isSyncing: false,
        pendingSyncCount: 2,
        lastErrorMessage: 'Timeout',
        isRealtimeConnected: false,
        lastSyncedAt: null
      })
    ).toMatchObject({ state: 'ERROR', label: 'Sync pausiert (2)' });

    expect(
      deriveSyncIndicatorModel({
        isOnline: true,
        isCloudActive: true,
        isSyncing: false,
        pendingSyncCount: 4,
        lastErrorMessage: null,
        isRealtimeConnected: true,
        lastSyncedAt: null
      })
    ).toMatchObject({ state: 'PENDING', label: '4 ausstehend', shortLabel: '4 ↑' });

    const synced = deriveSyncIndicatorModel({
      isOnline: true,
      isCloudActive: true,
      isSyncing: false,
      pendingSyncCount: 0,
      lastErrorMessage: null,
      isRealtimeConnected: true,
      lastSyncedAt: '2026-12-01T12:30:00.000Z'
    });
    expect(synced.state).toBe('SYNCED');
    expect(synced.label).toBe('Aktuell');
    expect(synced.tooltip).toContain('Live-Sync aktiv (Realtime)');
    expect(synced.tooltip).toContain('Klicken für sofortigen Abgleich');
  });
});
