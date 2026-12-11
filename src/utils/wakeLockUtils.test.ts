import { describe, expect, it, vi } from 'vitest';
import {
  createScreenWakeLockController,
  getWakeLockUiMeta,
  type WakeLockApiLike,
  type WakeLockDocumentLike,
  type WakeLockEnvironment,
  type WakeLockSentinelLike,
  type WakeLockState,
  type WakeLockWindowLike
} from './wakeLockUtils';

interface MockSentinel extends WakeLockSentinelLike {
  triggerRelease(): void;
  releaseMock: ReturnType<typeof vi.fn>;
}

function createMockSentinel(): MockSentinel {
  let released = false;
  const listeners = new Set<() => void>();
  const releaseMock = vi.fn(async () => {
    if (released) return;
    released = true;
    for (const listener of [...listeners]) {
      listener();
    }
  });

  return {
    get released() {
      return released;
    },
    release: releaseMock,
    releaseMock,
    addEventListener(type, listener) {
      if (type === 'release') {
        listeners.add(listener);
      }
    },
    removeEventListener(type, listener) {
      if (type === 'release') {
        listeners.delete(listener);
      }
    },
    triggerRelease() {
      released = true;
      for (const listener of [...listeners]) {
        listener();
      }
    }
  };
}

function createMockEnv(options?: {
  isSecureContext?: boolean;
  visibilityState?: DocumentVisibilityState;
  requestImpl?: () => Promise<WakeLockSentinelLike>;
}) {
  const docListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();
  let visibilityState: DocumentVisibilityState = options?.visibilityState ?? 'visible';

  const doc: WakeLockDocumentLike = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener(type, listener) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(listener);
    },
    removeEventListener(type, listener) {
      docListeners.get(type)?.delete(listener);
    }
  };

  const win: WakeLockWindowLike = {
    addEventListener(type, listener) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(listener);
    },
    removeEventListener(type, listener) {
      winListeners.get(type)?.delete(listener);
    }
  };

  const sentinels: MockSentinel[] = [];
  const requestMock = vi.fn(async () => {
    if (options?.requestImpl) {
      return options.requestImpl();
    }
    const sentinel = createMockSentinel();
    sentinels.push(sentinel);
    return sentinel;
  });

  const wakeLock: WakeLockApiLike = {
    request: requestMock
  };

  const env: WakeLockEnvironment = {
    isSecureContext: options?.isSecureContext ?? true,
    wakeLock,
    document: doc,
    window: win
  };

  return {
    env,
    requestMock,
    sentinels,
    setVisibility(next: DocumentVisibilityState) {
      visibilityState = next;
      for (const listener of [...(docListeners.get('visibilitychange') ?? [])]) {
        listener();
      }
    },
    emitWindow(type: 'focus' | 'pageshow' | 'pointerdown' | 'keydown') {
      for (const listener of [...(winListeners.get(type) ?? [])]) {
        listener();
      }
    }
  };
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('createScreenWakeLockController', () => {
  it('reports unsupported with insecure_context when not in a secure context', async () => {
    const states: WakeLockState[] = [];
    const { env, requestMock } = createMockEnv({ isSecureContext: false });

    const controller = createScreenWakeLockController((s) => states.push(s), env);
    controller.start();
    await flushPromises();

    expect(requestMock).not.toHaveBeenCalled();
    expect(states[states.length - 1]).toEqual({
      status: 'unsupported',
      enabled: false,
      reason: 'insecure_context'
    });
    expect(controller.getState()).toEqual({
      status: 'unsupported',
      enabled: false,
      reason: 'insecure_context'
    });
    controller.dispose();
  });

  it('reports unsupported when navigator.wakeLock is missing', async () => {
    const states: WakeLockState[] = [];
    const controller = createScreenWakeLockController((s) => states.push(s), {
      isSecureContext: true,
      wakeLock: null
    });

    controller.start();
    await flushPromises();

    expect(states[states.length - 1]).toEqual({
      status: 'unsupported',
      enabled: false,
      reason: 'unsupported'
    });
    controller.dispose();
  });

  it('acquires wake lock on start when document is visible', async () => {
    const states: WakeLockState[] = [];
    const { env, requestMock } = createMockEnv();

    const controller = createScreenWakeLockController((s) => states.push(s), env);
    controller.start();
    await flushPromises();

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith('screen');
    expect(states[states.length - 1]).toEqual({
      status: 'active',
      enabled: true
    });
    controller.dispose();
  });

  it('updates state to inactive when sentinel fires release externally', async () => {
    const states: WakeLockState[] = [];
    const { env, sentinels } = createMockEnv();

    const controller = createScreenWakeLockController((s) => states.push(s), env);
    controller.start();
    await flushPromises();

    expect(sentinels).toHaveLength(1);
    sentinels[0].triggerRelease();

    expect(states[states.length - 1]).toEqual({
      status: 'inactive',
      enabled: true
    });
    controller.dispose();
  });

  it('re-acquires wake lock on visibilitychange, focus, and pageshow when enabled', async () => {
    const states: WakeLockState[] = [];
    const { env, requestMock, sentinels, setVisibility, emitWindow } = createMockEnv();

    const controller = createScreenWakeLockController((s) => states.push(s), env);
    controller.start();
    await flushPromises();
    expect(requestMock).toHaveBeenCalledTimes(1);

    // Simulate OS releasing on hide, then returning visible
    sentinels[0].triggerRelease();
    setVisibility('hidden');
    await flushPromises();
    expect(requestMock).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await flushPromises();
    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(states[states.length - 1]).toEqual({ status: 'active', enabled: true });

    // Simulate external release followed by window focus
    sentinels[1].triggerRelease();
    emitWindow('focus');
    await flushPromises();
    expect(requestMock).toHaveBeenCalledTimes(3);

    // Simulate external release followed by pageshow
    sentinels[2].triggerRelease();
    emitWindow('pageshow');
    await flushPromises();
    expect(requestMock).toHaveBeenCalledTimes(4);

    controller.dispose();
  });

  it('deduplicates concurrent acquire() calls', async () => {
    let resolveSentinel!: (s: WakeLockSentinelLike) => void;
    const pendingSentinel = createMockSentinel();
    const { env, requestMock } = createMockEnv({
      requestImpl: () =>
        new Promise<WakeLockSentinelLike>((resolve) => {
          resolveSentinel = resolve;
        })
    });

    const controller = createScreenWakeLockController(() => {}, env);
    const p1 = controller.acquire();
    const p2 = controller.acquire();
    expect(requestMock).toHaveBeenCalledTimes(1);

    resolveSentinel(pendingSentinel);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    controller.dispose();
  });

  it('releases newly resolved sentinel immediately if disposed or paused while pending', async () => {
    // Case 1: dispose() while request is pending
    {
      let resolveSentinel!: (s: WakeLockSentinelLike) => void;
      const pendingSentinel = createMockSentinel();
      const states: WakeLockState[] = [];
      const { env } = createMockEnv({
        requestImpl: () =>
          new Promise<WakeLockSentinelLike>((resolve) => {
            resolveSentinel = resolve;
          })
      });

      const controller = createScreenWakeLockController((s) => states.push(s), env);
      controller.start();
      controller.dispose();

      resolveSentinel(pendingSentinel);
      await flushPromises();

      expect(pendingSentinel.releaseMock).toHaveBeenCalledTimes(1);
      expect(states.some((s) => s.status === 'active')).toBe(false);
    }

    // Case 2: setEnabled(false) while request is pending
    {
      let resolveSentinel!: (s: WakeLockSentinelLike) => void;
      const pendingSentinel = createMockSentinel();
      const states: WakeLockState[] = [];
      const { env } = createMockEnv({
        requestImpl: () =>
          new Promise<WakeLockSentinelLike>((resolve) => {
            resolveSentinel = resolve;
          })
      });

      const controller = createScreenWakeLockController((s) => states.push(s), env);
      controller.start();
      await controller.setEnabled(false);

      resolveSentinel(pendingSentinel);
      await flushPromises();

      expect(pendingSentinel.releaseMock).toHaveBeenCalledTimes(1);
      expect(states[states.length - 1]).toEqual({ status: 'paused', enabled: false });
      controller.dispose();
    }
  });

  it('records NotAllowedError and retries once on next user gesture', async () => {
    let shouldFail = true;
    const states: WakeLockState[] = [];
    const { env, requestMock, emitWindow } = createMockEnv({
      requestImpl: async () => {
        if (shouldFail) {
          const err = new Error('Permission denied');
          err.name = 'NotAllowedError';
          throw err;
        }
        return createMockSentinel();
      }
    });

    const controller = createScreenWakeLockController((s) => states.push(s), env);
    controller.start();
    await flushPromises();

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(states[states.length - 1]).toEqual({
      status: 'inactive',
      enabled: true,
      reason: 'not_allowed'
    });

    // First tap triggers single retry (fails again)
    emitWindow('pointerdown');
    await flushPromises();
    expect(requestMock).toHaveBeenCalledTimes(2);

    // Subsequent taps must not keep spamming request() after retry already failed
    emitWindow('pointerdown');
    emitWindow('keydown');
    await flushPromises();
    expect(requestMock).toHaveBeenCalledTimes(2);

    // Explicit manual acquire succeeds once allowed
    shouldFail = false;
    const acquired = await controller.acquire();
    expect(acquired).toBe(true);
    expect(states[states.length - 1]).toEqual({ status: 'active', enabled: true });

    controller.dispose();
  });

  it('pauses on setEnabled(false), skips visibility re-acquire while paused, and resumes on setEnabled(true)', async () => {
    const states: WakeLockState[] = [];
    const { env, requestMock, sentinels, setVisibility } = createMockEnv();

    const controller = createScreenWakeLockController((s) => states.push(s), env);
    controller.start();
    await flushPromises();
    expect(requestMock).toHaveBeenCalledTimes(1);

    await controller.setEnabled(false);
    expect(sentinels[0].releaseMock).toHaveBeenCalledTimes(1);
    expect(states[states.length - 1]).toEqual({ status: 'paused', enabled: false });

    // Visibility changes while paused must not re-acquire
    setVisibility('hidden');
    setVisibility('visible');
    await flushPromises();
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(states[states.length - 1]).toEqual({ status: 'paused', enabled: false });

    // Re-enabling acquires again
    const ok = await controller.setEnabled(true);
    expect(ok).toBe(true);
    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(states[states.length - 1]).toEqual({ status: 'active', enabled: true });

    controller.dispose();
  });
});

describe('getWakeLockUiMeta', () => {
  it('returns German labels, tooltips, and clickability for all states', () => {
    expect(getWakeLockUiMeta({ status: 'active', enabled: true })).toEqual({
      label: 'Display bleibt an',
      title: 'Display-WakeLock aktiv – tippen zum Pausieren',
      clickable: true
    });

    expect(getWakeLockUiMeta({ status: 'paused', enabled: false })).toEqual({
      label: 'Display-Sperre aus',
      title: 'Display-WakeLock pausiert – tippen zum Aktivieren',
      clickable: true
    });

    expect(
      getWakeLockUiMeta({ status: 'inactive', enabled: true, reason: 'not_allowed' })
    ).toEqual({
      label: 'Display-Sperre aktivieren',
      title: 'Vom Browser oder Energiesparmodus blockiert – tippen zum erneuten Aktivieren',
      clickable: true
    });

    expect(getWakeLockUiMeta({ status: 'inactive', enabled: true })).toEqual({
      label: 'Display-Sperre aktivieren',
      title: 'Display-WakeLock inaktiv – tippen zum Aktivieren',
      clickable: true
    });

    expect(
      getWakeLockUiMeta({
        status: 'unsupported',
        enabled: false,
        reason: 'insecure_context'
      })
    ).toEqual({
      label: 'Wake-Lock nicht verfügbar',
      title: 'Display-WakeLock benötigt eine sichere HTTPS-Verbindung',
      clickable: false
    });

    expect(
      getWakeLockUiMeta({
        status: 'unsupported',
        enabled: false,
        reason: 'unsupported'
      })
    ).toEqual({
      label: 'Wake-Lock nicht verfügbar',
      title: 'Dieser Browser unterstützt keinen Display-WakeLock',
      clickable: false
    });
  });
});
