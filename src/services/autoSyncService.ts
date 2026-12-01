import type { RealtimeChannel } from '@supabase/supabase-js';
import { db, subscribeToOutboxWrites } from '../db/database';
import {
  flushSyncOutboxToCloud,
  getLastSyncedAt,
  isValidUuid,
  subscribeToCloudPushSuccess,
  syncWithSupabaseCloud,
  type CloudSyncResult
} from './cloudSyncService';
import { getSupabaseClient } from './supabaseClient';
import {
  AUTO_PUSH_DEBOUNCE_MS,
  CLUB_SYNC_BROADCAST_EVENT,
  REALTIME_PULL_DEBOUNCE_MS,
  buildClubSyncChannelName,
  computeSyncBackoffMs,
  getAutoPullIntervalMs,
  shouldAllowFocusPull,
  shouldProcessBroadcastSignal,
  type ClubSyncBroadcastPayload
} from '../utils/autoSyncUtils';

export interface AutoSyncSnapshot {
  isSyncing: boolean;
  isRealtimeConnected: boolean;
  lastSyncedAt: string | null;
  lastErrorMessage: string | null;
  consecutiveFailures: number;
  nextRetryAtMs: number | null;
}

export interface AutoSyncConfig {
  enabled: boolean;
  clubId: string | null;
  isHallLiveMode: boolean;
  onNeedsClubOnboarding?: () => void;
}

type AutoPullReason = 'focus' | 'interval' | 'realtime' | 'online' | 'retry';

function createClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `client-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isBrowserOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

function isDocumentVisible(): boolean {
  return typeof document === 'undefined' ? true : document.visibilityState === 'visible';
}

export function createAutoSyncController() {
  const clientId = createClientId();
  const listeners = new Set<() => void>();

  let snapshot: AutoSyncSnapshot = {
    isSyncing: false,
    isRealtimeConnected: false,
    lastSyncedAt: getLastSyncedAt(),
    lastErrorMessage: null,
    consecutiveFailures: 0,
    nextRetryAtMs: null
  };

  let enabled = false;
  let configuredClubId: string | null = null;
  let hallLiveMode = false;
  let onNeedsClubOnboarding: (() => void) | undefined;

  let activeChannel: RealtimeChannel | null = null;
  let subscribedClubId: string | null = null;

  let pushDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let realtimePullDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let pollIntervalTimer: ReturnType<typeof setInterval> | null = null;

  let inFlightSync = false;
  let needsFollowUpPush = false;
  let needsFollowUpPull = false;
  let lastPullCompletedAtMs: number | null = null;

  let unsubOutbox: (() => void) | null = null;
  let unsubPushSuccess: (() => void) | null = null;
  let domListenersAttached = false;

  function emitSnapshot(partial: Partial<AutoSyncSnapshot>): void {
    const next: AutoSyncSnapshot = { ...snapshot, ...partial };
    if (
      next.isSyncing === snapshot.isSyncing &&
      next.isRealtimeConnected === snapshot.isRealtimeConnected &&
      next.lastSyncedAt === snapshot.lastSyncedAt &&
      next.lastErrorMessage === snapshot.lastErrorMessage &&
      next.consecutiveFailures === snapshot.consecutiveFailures &&
      next.nextRetryAtMs === snapshot.nextRetryAtMs
    ) {
      return;
    }
    snapshot = next;
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  function clearTimer(timer: ReturnType<typeof setTimeout> | null): null {
    if (timer !== null) {
      clearTimeout(timer);
    }
    return null;
  }

  function clearAllTimers(): void {
    pushDebounceTimer = clearTimer(pushDebounceTimer);
    realtimePullDebounceTimer = clearTimer(realtimePullDebounceTimer);
    backoffRetryTimer = clearTimer(backoffRetryTimer);
    if (pollIntervalTimer !== null) {
      clearInterval(pollIntervalTimer);
      pollIntervalTimer = null;
    }
  }

  function resetErrorState(): void {
    backoffRetryTimer = clearTimer(backoffRetryTimer);
    emitSnapshot({
      consecutiveFailures: 0,
      lastErrorMessage: null,
      nextRetryAtMs: null
    });
  }

  function schedulePushDebounce(delayMs = AUTO_PUSH_DEBOUNCE_MS): void {
    if (!enabled || !isBrowserOnline()) {
      return;
    }
    pushDebounceTimer = clearTimer(pushDebounceTimer);
    pushDebounceTimer = setTimeout(() => {
      pushDebounceTimer = null;
      if (inFlightSync) {
        needsFollowUpPush = true;
        return;
      }
      void executeAutoPush();
    }, delayMs);
  }

  function scheduleBackoffRetry(mode: 'push' | 'pull', failureCount: number, errorMessage: string): void {
    backoffRetryTimer = clearTimer(backoffRetryTimer);
    const delayMs = computeSyncBackoffMs(failureCount);
    const nextRetryAtMs = delayMs > 0 ? Date.now() + delayMs : null;

    emitSnapshot({
      consecutiveFailures: failureCount,
      lastErrorMessage: errorMessage,
      nextRetryAtMs
    });

    if (!enabled || delayMs <= 0) {
      return;
    }

    backoffRetryTimer = setTimeout(() => {
      backoffRetryTimer = null;
      emitSnapshot({ nextRetryAtMs: null });
      if (!enabled || !isBrowserOnline()) {
        return;
      }
      if (mode === 'push') {
        void executeAutoPush();
      } else {
        void executeAutoPull('retry');
      }
    }, delayMs);
  }

  async function processPendingFollowUps(): Promise<void> {
    if (!enabled || !isBrowserOnline()) {
      needsFollowUpPull = false;
      needsFollowUpPush = false;
      return;
    }
    if (needsFollowUpPull) {
      needsFollowUpPull = false;
      needsFollowUpPush = false;
      await executeAutoPull('realtime');
      return;
    }
    if (needsFollowUpPush) {
      needsFollowUpPush = false;
      if (isDocumentVisible()) {
        schedulePushDebounce(AUTO_PUSH_DEBOUNCE_MS);
      } else {
        await executeAutoPush();
      }
    }
  }

  async function executeAutoPush(): Promise<void> {
    if (!enabled || !isBrowserOnline()) {
      return;
    }
    if (inFlightSync) {
      needsFollowUpPush = true;
      return;
    }

    inFlightSync = true;
    emitSnapshot({ isSyncing: true });

    try {
      const res = await flushSyncOutboxToCloud();
      if (!enabled) {
        return;
      }
      if (res.mode === 'CLOUD') {
        if (res.failedCount > 0) {
          const nextFailures = snapshot.consecutiveFailures + 1;
          scheduleBackoffRetry(
            'push',
            nextFailures,
            res.lastErrorMessage ?? `${res.failedCount} Änderung(en) konnten nicht gesendet werden.`
          );
        } else {
          resetErrorState();
          if (res.flushedCount > 0) {
            emitSnapshot({ lastSyncedAt: new Date().toISOString() });
          }
          const remainingCount = await db.syncOutbox.where('synced').equals(0).count();
          if (remainingCount > 0) {
            needsFollowUpPush = true;
          }
        }
      }
    } catch (err) {
      const nextFailures = snapshot.consecutiveFailures + 1;
      const msg = err instanceof Error ? err.message : 'Netzwerkfehler beim Auto-Push';
      scheduleBackoffRetry('push', nextFailures, msg);
    } finally {
      inFlightSync = false;
      emitSnapshot({ isSyncing: false });
      await processPendingFollowUps();
    }
  }

  async function executeAutoPull(_reason: AutoPullReason): Promise<void> {
    if (!enabled || !isBrowserOnline()) {
      return;
    }
    if (inFlightSync) {
      needsFollowUpPull = true;
      return;
    }

    inFlightSync = true;
    emitSnapshot({ isSyncing: true });

    try {
      const res = await syncWithSupabaseCloud();
      if (!enabled) {
        return;
      }
      lastPullCompletedAtMs = Date.now();
      const syncedIso = getLastSyncedAt() ?? snapshot.lastSyncedAt;

      if (res.mode === 'NO_CLUB') {
        onNeedsClubOnboarding?.();
        emitSnapshot({ lastSyncedAt: syncedIso });
      } else if (res.errorMessage) {
        const nextFailures = snapshot.consecutiveFailures + 1;
        scheduleBackoffRetry('pull', nextFailures, res.errorMessage);
      } else if (res.mode === 'CLOUD') {
        resetErrorState();
        emitSnapshot({ lastSyncedAt: syncedIso ?? new Date().toISOString() });
      }
    } catch (err) {
      const nextFailures = snapshot.consecutiveFailures + 1;
      const msg = err instanceof Error ? err.message : 'Netzwerkfehler beim Auto-Pull';
      scheduleBackoffRetry('pull', nextFailures, msg);
    } finally {
      inFlightSync = false;
      emitSnapshot({ isSyncing: false });
      await processPendingFollowUps();
    }
  }

  function handleOutboxWrite(): void {
    if (!enabled) {
      return;
    }
    resetErrorState();
    schedulePushDebounce(AUTO_PUSH_DEBOUNCE_MS);
  }

  function handlePushSuccess(flushedCount: number): void {
    if (!enabled || flushedCount <= 0) {
      return;
    }
    if (!activeChannel || !subscribedClubId || !snapshot.isRealtimeConnected) {
      return;
    }
    try {
      void activeChannel
        .send({
          type: 'broadcast',
          event: CLUB_SYNC_BROADCAST_EVENT,
          payload: {
            senderId: clientId,
            clubId: subscribedClubId,
            updatedAt: new Date().toISOString()
          }
        })
        .catch(() => undefined);
    } catch {
      // Ignore broadcast errors; polling & focus pull remain active as fallback
    }
  }

  function flushPendingOnBackground(): void {
    if (!enabled || !isBrowserOnline()) {
      return;
    }
    if (pushDebounceTimer !== null) {
      pushDebounceTimer = clearTimer(pushDebounceTimer);
      if (inFlightSync) {
        needsFollowUpPush = true;
      } else {
        void executeAutoPush();
      }
      return;
    }
    if (snapshot.nextRetryAtMs === null) {
      void db.syncOutbox
        .where('synced')
        .equals(0)
        .count()
        .then((count) => {
          if (count > 0 && enabled && isBrowserOnline()) {
            void executeAutoPush();
          }
        })
        .catch(() => undefined);
    }
  }

  function handleVisibilityChange(): void {
    if (!enabled) {
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      flushPendingOnBackground();
      return;
    }
    if (
      isDocumentVisible() &&
      isBrowserOnline() &&
      shouldAllowFocusPull(lastPullCompletedAtMs, Date.now())
    ) {
      void executeAutoPull('focus');
    }
  }

  function handleWindowFocus(): void {
    if (
      !enabled ||
      !isBrowserOnline() ||
      !isDocumentVisible() ||
      !shouldAllowFocusPull(lastPullCompletedAtMs, Date.now())
    ) {
      return;
    }
    void executeAutoPull('focus');
  }

  function handleWindowOnline(): void {
    if (!enabled) {
      return;
    }
    resetErrorState();
    pushDebounceTimer = clearTimer(pushDebounceTimer);
    void executeAutoPull('online');
  }

  function handlePageHide(): void {
    flushPendingOnBackground();
  }

  function attachListeners(): void {
    if (!unsubOutbox) {
      unsubOutbox = subscribeToOutboxWrites(handleOutboxWrite);
    }
    if (!unsubPushSuccess) {
      unsubPushSuccess = subscribeToCloudPushSuccess(handlePushSuccess);
    }
    if (!domListenersAttached && typeof window !== 'undefined' && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.addEventListener('focus', handleWindowFocus);
      window.addEventListener('online', handleWindowOnline);
      window.addEventListener('pagehide', handlePageHide);
      domListenersAttached = true;
    }
  }

  function detachListeners(): void {
    if (unsubOutbox) {
      unsubOutbox();
      unsubOutbox = null;
    }
    if (unsubPushSuccess) {
      unsubPushSuccess();
      unsubPushSuccess = null;
    }
    if (domListenersAttached && typeof window !== 'undefined' && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('online', handleWindowOnline);
      window.removeEventListener('pagehide', handlePageHide);
      domListenersAttached = false;
    }
  }

  function teardownRealtimeChannel(): void {
    realtimePullDebounceTimer = clearTimer(realtimePullDebounceTimer);
    const channelToRemove = activeChannel;
    activeChannel = null;
    subscribedClubId = null;
    emitSnapshot({ isRealtimeConnected: false });

    if (channelToRemove) {
      const supabase = getSupabaseClient();
      if (supabase) {
        try {
          void supabase.removeChannel(channelToRemove).catch(() => undefined);
        } catch {
          // Ignore channel cleanup errors
        }
      }
    }
  }

  function syncRealtimeChannel(targetClubId: string | null): void {
    const normalizedClubId =
      enabled && targetClubId && isValidUuid(targetClubId) ? targetClubId : null;

    if (normalizedClubId === subscribedClubId) {
      return;
    }

    teardownRealtimeChannel();

    if (!normalizedClubId) {
      return;
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      return;
    }

    subscribedClubId = normalizedClubId;
    const channel = supabase.channel(buildClubSyncChannelName(normalizedClubId), {
      config: {
        broadcast: { self: false }
      }
    });

    channel
      .on('broadcast', { event: CLUB_SYNC_BROADCAST_EVENT }, ({ payload }) => {
        if (
          !enabled ||
          !subscribedClubId ||
          !isBrowserOnline() ||
          !shouldProcessBroadcastSignal(
            payload as ClubSyncBroadcastPayload | null | undefined,
            clientId,
            subscribedClubId
          )
        ) {
          return;
        }
        realtimePullDebounceTimer = clearTimer(realtimePullDebounceTimer);
        realtimePullDebounceTimer = setTimeout(() => {
          realtimePullDebounceTimer = null;
          void executeAutoPull('realtime');
        }, REALTIME_PULL_DEBOUNCE_MS);
      })
      .subscribe((status) => {
        if (activeChannel !== channel) {
          return;
        }
        emitSnapshot({ isRealtimeConnected: status === 'SUBSCRIBED' });
      });

    activeChannel = channel;
  }

  function syncPollingInterval(isHallMode: boolean): void {
    if (pollIntervalTimer !== null) {
      clearInterval(pollIntervalTimer);
      pollIntervalTimer = null;
    }
    if (!enabled) {
      return;
    }
    const intervalMs = getAutoPullIntervalMs(isHallMode);
    pollIntervalTimer = setInterval(() => {
      if (
        !enabled ||
        !isBrowserOnline() ||
        !isDocumentVisible() ||
        inFlightSync ||
        pushDebounceTimer !== null
      ) {
        return;
      }
      if (snapshot.nextRetryAtMs !== null && Date.now() < snapshot.nextRetryAtMs) {
        return;
      }
      void executeAutoPull('interval');
    }, intervalMs);
  }

  function configure(config: AutoSyncConfig): void {
    const prevEnabled = enabled;
    const prevHallMode = hallLiveMode;

    enabled = config.enabled;
    configuredClubId = config.clubId;
    hallLiveMode = config.isHallLiveMode;
    onNeedsClubOnboarding = config.onNeedsClubOnboarding;

    if (!enabled) {
      clearAllTimers();
      needsFollowUpPull = false;
      needsFollowUpPush = false;
      detachListeners();
      teardownRealtimeChannel();
      resetErrorState();
      return;
    }

    attachListeners();
    syncRealtimeChannel(configuredClubId);

    if (!prevEnabled || prevHallMode !== hallLiveMode || pollIntervalTimer === null) {
      syncPollingInterval(hallLiveMode);
    }

    if (!prevEnabled) {
      emitSnapshot({ lastSyncedAt: getLastSyncedAt() ?? snapshot.lastSyncedAt });
    }
  }

  async function triggerManualSync(): Promise<CloudSyncResult> {
    pushDebounceTimer = clearTimer(pushDebounceTimer);
    realtimePullDebounceTimer = clearTimer(realtimePullDebounceTimer);
    resetErrorState();

    inFlightSync = true;
    emitSnapshot({ isSyncing: true });

    try {
      const res = await syncWithSupabaseCloud();
      lastPullCompletedAtMs = Date.now();
      const syncedIso = getLastSyncedAt() ?? snapshot.lastSyncedAt;

      if (res.errorMessage) {
        emitSnapshot({
          consecutiveFailures: 1,
          lastErrorMessage: res.errorMessage,
          lastSyncedAt: syncedIso
        });
      } else if (res.mode === 'CLOUD') {
        emitSnapshot({
          consecutiveFailures: 0,
          lastErrorMessage: null,
          nextRetryAtMs: null,
          lastSyncedAt: syncedIso ?? new Date().toISOString()
        });
      }

      return res;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unbekannter Fehler beim Sync';
      emitSnapshot({
        consecutiveFailures: 1,
        lastErrorMessage: message
      });
      return {
        mode: 'CLOUD',
        pushedCount: 0,
        pulledCount: 0,
        errorMessage: message
      };
    } finally {
      inFlightSync = false;
      emitSnapshot({ isSyncing: false });
      await processPendingFollowUps();
    }
  }

  function stop(): void {
    enabled = false;
    configuredClubId = null;
    needsFollowUpPull = false;
    needsFollowUpPush = false;
    clearAllTimers();
    detachListeners();
    teardownRealtimeChannel();
  }

  return {
    configure,
    triggerManualSync,
    stop,
    getSnapshot: (): AutoSyncSnapshot => snapshot,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

export const autoSyncService = createAutoSyncController();
