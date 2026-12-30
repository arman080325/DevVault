export interface ClsCoalescerOptions {
  coalesceMs?: number;
  maxRetries?: number;
  send: (value: number) => Promise<boolean>;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export function createClsCoalescer(options: ClsCoalescerOptions) {
  const coalesceMs = options.coalesceMs ?? 2500;
  const maxRetries = options.maxRetries ?? 3;
  const setTimerFn = options.setTimer ?? setTimeout;
  const clearTimerFn = options.clearTimer ?? clearTimeout;

  let active = true;
  let pendingCls: number | null = null;
  let lastAcceptedCls: number | null = null;
  let clsTimer: ReturnType<typeof setTimeout> | null = null;
  let clsInFlight = false;
  let clsRetryCount = 0;
  let finalFlushRequested = false;

  const clearScheduled = () => {
    if (clsTimer !== null) {
      clearTimerFn(clsTimer);
      clsTimer = null;
    }
  };

  const scheduleFlush = (delayMs: number) => {
    if (!active || clsTimer !== null) return;
    clsTimer = setTimerFn(() => {
      clsTimer = null;
      void flush(false);
    }, delayMs);
  };

  const flush = async (isFinal = false): Promise<void> => {
    if (isFinal) finalFlushRequested = true;
    if (clsInFlight) {
      return;
    }
    if (!active && !finalFlushRequested) return;
    if (pendingCls === null) {
      finalFlushRequested = false;
      return;
    }

    const targetValue = pendingCls;
    if (lastAcceptedCls !== null && targetValue <= lastAcceptedCls) {
      pendingCls = null;
      finalFlushRequested = false;
      return;
    }

    clsInFlight = true;
    let accepted = false;
    try {
      accepted = await options.send(targetValue);
    } catch {
      accepted = false;
    }
    clsInFlight = false;

    if (accepted) {
      clsRetryCount = 0;
      lastAcceptedCls =
        lastAcceptedCls === null ? targetValue : Math.max(lastAcceptedCls, targetValue);
      if (pendingCls !== null && pendingCls <= lastAcceptedCls) {
        pendingCls = null;
        finalFlushRequested = false;
      } else if (pendingCls !== null) {
        if (finalFlushRequested) {
          finalFlushRequested = false;
          await flush(true);
        } else if (active) {
          scheduleFlush(coalesceMs);
        }
      } else {
        finalFlushRequested = false;
      }
      return;
    }

    if (clsRetryCount < maxRetries && (active || finalFlushRequested)) {
      clsRetryCount += 1;
      if (active) {
        scheduleFlush(coalesceMs * Math.pow(2, clsRetryCount - 1));
      } else {
        finalFlushRequested = false;
      }
    } else {
      pendingCls = null;
      finalFlushRequested = false;
    }
  };

  return {
    record(value: number) {
      if (!active || !Number.isFinite(value) || value < 0 || value > 25) return;
      const normalized = Number(value.toFixed(4));
      if (lastAcceptedCls !== null && normalized <= lastAcceptedCls) return;
      if (pendingCls === null || normalized > pendingCls) {
        pendingCls = normalized;
      }
      scheduleFlush(coalesceMs);
    },
    flushFinal() {
      clearScheduled();
      return flush(true);
    },
    destroy() {
      clearScheduled();
      if (pendingCls !== null) {
        void flush(true);
      }
      active = false;
    },
    getState() {
      return {
        pendingCls,
        lastAcceptedCls,
        clsInFlight,
        clsRetryCount,
      };
    },
  };
}
