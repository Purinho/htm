export type WakeLockStatus = 'active' | 'inactive' | 'paused' | 'unsupported';

export type WakeLockErrorReason =
  | 'unsupported'
  | 'insecure_context'
  | 'not_allowed'
  | 'unknown';

export interface WakeLockState {
  status: WakeLockStatus;
  enabled: boolean;
  reason?: WakeLockErrorReason;
}

export interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
  removeEventListener(type: 'release', listener: () => void): void;
}

export interface WakeLockApiLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export interface WakeLockDocumentLike {
  readonly visibilityState: DocumentVisibilityState | string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface WakeLockWindowLike {
  addEventListener(
    type: 'focus' | 'pageshow' | 'pointerdown' | 'keydown',
    listener: () => void,
    options?: AddEventListenerOptions | boolean
  ): void;
  removeEventListener(
    type: 'focus' | 'pageshow' | 'pointerdown' | 'keydown',
    listener: () => void,
    options?: EventListenerOptions | boolean
  ): void;
}

export interface WakeLockEnvironment {
  isSecureContext?: boolean;
  wakeLock?: WakeLockApiLike | null;
  document?: WakeLockDocumentLike | null;
  window?: WakeLockWindowLike | null;
}

export interface ScreenWakeLockController {
  start(): void;
  acquire(): Promise<boolean>;
  setEnabled(enabled: boolean): Promise<boolean>;
  getState(): WakeLockState;
  dispose(): void;
}

export interface WakeLockUiMeta {
  label: string;
  title: string;
  clickable: boolean;
}

function resolveEnvironment(env?: WakeLockEnvironment): {
  isSecureContext: boolean;
  wakeLock: WakeLockApiLike | null;
  doc: WakeLockDocumentLike | null;
  win: WakeLockWindowLike | null;
} {
  if (env) {
    return {
      isSecureContext: env.isSecureContext ?? true,
      wakeLock: env.wakeLock ?? null,
      doc: env.document ?? null,
      win: env.window ?? null
    };
  }

  const hasWindow = typeof window !== 'undefined';
  const hasDocument = typeof document !== 'undefined';
  const hasNavigator = typeof navigator !== 'undefined';

  return {
    isSecureContext: hasWindow ? window.isSecureContext : false,
    wakeLock:
      hasNavigator && 'wakeLock' in navigator && navigator.wakeLock
        ? (navigator.wakeLock as unknown as WakeLockApiLike)
        : null,
    doc: hasDocument ? document : null,
    win: hasWindow ? (window as unknown as WakeLockWindowLike) : null
  };
}

function classifyWakeLockError(error: unknown): WakeLockErrorReason {
  if (
    error &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name?: unknown }).name === 'NotAllowedError'
  ) {
    return 'not_allowed';
  }
  return 'unknown';
}

/**
 * Creates a resilient Screen Wake Lock controller that handles automatic OS/browser
 * releases, re-acquisition on visibility/focus/pageshow, single user-gesture retries
 * after permission blocks, and clean disposal of async requests.
 */
export function createScreenWakeLockController(
  onStateChange: (state: WakeLockState) => void,
  env?: WakeLockEnvironment
): ScreenWakeLockController {
  const { isSecureContext, wakeLock, doc, win } = resolveEnvironment(env);

  const unsupportedReason: WakeLockErrorReason | null = !isSecureContext
    ? 'insecure_context'
    : !wakeLock || typeof wakeLock.request !== 'function'
      ? 'unsupported'
      : null;

  let currentState: WakeLockState = unsupportedReason
    ? { status: 'unsupported', enabled: false, reason: unsupportedReason }
    : { status: 'inactive', enabled: true };

  let enabled = unsupportedReason === null;
  let disposed = false;
  let started = false;
  let retryOnNextGesture = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let releaseListener: (() => void) | null = null;
  let inFlight: Promise<boolean> | null = null;

  function emitState(next: WakeLockState): void {
    currentState = next;
    onStateChange(next);
  }

  function detachSentinelListener(): WakeLockSentinelLike | null {
    const active = sentinel;
    if (active && releaseListener) {
      active.removeEventListener('release', releaseListener);
    }
    sentinel = null;
    releaseListener = null;
    return active;
  }

  function releaseActiveSentinel(): void {
    const active = detachSentinelListener();
    if (active && !active.released) {
      void active.release().catch(() => {});
    }
  }

  const handleResume = (): void => {
    if (disposed || !enabled) return;
    if (doc && doc.visibilityState !== 'visible') return;
    if (sentinel && !sentinel.released) return;
    void acquire();
  };

  const handleUserGesture = (): void => {
    if (disposed || !enabled || !retryOnNextGesture) return;
    if (doc && doc.visibilityState !== 'visible') return;
    if (sentinel && !sentinel.released) return;
    if (inFlight) return;
    retryOnNextGesture = false;
    void acquireInternal(false);
  };

  async function acquireInternal(armGestureRetryOnError: boolean): Promise<boolean> {
    if (disposed || unsupportedReason || !enabled || !wakeLock) {
      return false;
    }

    if (doc && doc.visibilityState !== 'visible') {
      emitState({ status: 'inactive', enabled: true });
      return false;
    }

    if (sentinel && !sentinel.released) {
      emitState({ status: 'active', enabled: true });
      return true;
    }

    if (inFlight) {
      return inFlight;
    }

    inFlight = (async () => {
      try {
        const newSentinel = await wakeLock.request('screen');

        if (disposed || !enabled) {
          if (!newSentinel.released) {
            void newSentinel.release().catch(() => {});
          }
          return false;
        }

        if (newSentinel.released) {
          emitState({ status: 'inactive', enabled: true });
          return false;
        }

        detachSentinelListener();

        const onRelease = (): void => {
          newSentinel.removeEventListener('release', onRelease);
          if (sentinel === newSentinel) {
            sentinel = null;
            releaseListener = null;
          }
          retryOnNextGesture = true;
          if (!disposed && enabled) {
            emitState({ status: 'inactive', enabled: true });
          }
        };

        sentinel = newSentinel;
        releaseListener = onRelease;
        newSentinel.addEventListener('release', onRelease);
        retryOnNextGesture = false;
        emitState({ status: 'active', enabled: true });
        return true;
      } catch (error) {
        if (disposed) {
          return false;
        }
        const reason = classifyWakeLockError(error);
        retryOnNextGesture = armGestureRetryOnError && enabled;
        emitState({
          status: enabled ? 'inactive' : 'paused',
          enabled,
          reason
        });
        return false;
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  function acquire(): Promise<boolean> {
    return acquireInternal(true);
  }

  function start(): void {
    if (disposed) return;

    if (unsupportedReason) {
      emitState({ status: 'unsupported', enabled: false, reason: unsupportedReason });
      return;
    }

    if (!started) {
      started = true;
      doc?.addEventListener('visibilitychange', handleResume);
      win?.addEventListener('focus', handleResume);
      win?.addEventListener('pageshow', handleResume);
      win?.addEventListener('pointerdown', handleUserGesture, { passive: true });
      win?.addEventListener('keydown', handleUserGesture, { passive: true });
    }

    void acquire();
  }

  async function setEnabled(nextEnabled: boolean): Promise<boolean> {
    if (disposed || unsupportedReason) {
      return false;
    }

    enabled = nextEnabled;

    if (!nextEnabled) {
      retryOnNextGesture = false;
      releaseActiveSentinel();
      emitState({ status: 'paused', enabled: false });
      return false;
    }

    return acquire();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    retryOnNextGesture = false;

    if (started) {
      started = false;
      doc?.removeEventListener('visibilitychange', handleResume);
      win?.removeEventListener('focus', handleResume);
      win?.removeEventListener('pageshow', handleResume);
      win?.removeEventListener('pointerdown', handleUserGesture);
      win?.removeEventListener('keydown', handleUserGesture);
    }

    releaseActiveSentinel();
  }

  return {
    start,
    acquire,
    setEnabled,
    getState: () => currentState,
    dispose
  };
}

/**
 * Maps the current WakeLockState to German button labels, tooltips, and clickability.
 */
export function getWakeLockUiMeta(state: WakeLockState): WakeLockUiMeta {
  switch (state.status) {
    case 'active':
      return {
        label: 'Display bleibt an',
        title: 'Display-WakeLock aktiv – tippen zum Pausieren',
        clickable: true
      };
    case 'paused':
      return {
        label: 'Display-Sperre aus',
        title: 'Display-WakeLock pausiert – tippen zum Aktivieren',
        clickable: true
      };
    case 'inactive':
      return {
        label: 'Display-Sperre aktivieren',
        title:
          state.reason === 'not_allowed'
            ? 'Vom Browser oder Energiesparmodus blockiert – tippen zum erneuten Aktivieren'
            : 'Display-WakeLock inaktiv – tippen zum Aktivieren',
        clickable: true
      };
    case 'unsupported':
      return {
        label: 'Wake-Lock nicht verfügbar',
        title:
          state.reason === 'insecure_context'
            ? 'Display-WakeLock benötigt eine sichere HTTPS-Verbindung'
            : 'Dieser Browser unterstützt keinen Display-WakeLock',
        clickable: false
      };
  }
}
