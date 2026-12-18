import type {
  AddPrimaryInput, HostConfig, Network, WalletRecord, WalletSnapshot,
} from "./core/index.js";
import type { WalletAdapter, WalletConnection } from "./adapters.js";
import { createPayments, type OfflineDraftStore, type createPaymentHistory } from "./payments.js";
import { ensure, freeze } from "./utils.js";
import { WalletError } from "./core/index.js";

const STALE_MS = 45_000;

export interface Capabilities {
  readonly canSpend: boolean;
  readonly rankedPrimaries: boolean;
  readonly offlineReceive: boolean;
  readonly concurrentOfflineReceive: boolean;
  readonly directFunding: boolean;
  readonly channelSend: boolean;
  readonly drain: boolean;
  readonly earlyChannelFunding: boolean;
  readonly recovery: boolean;
  readonly iroh: boolean;
  readonly porch: boolean;
}

export interface WalletState {
  readonly id: string;
  readonly name: string;
  readonly network: Network;
  readonly mode: WalletAdapter["mode"];
  readonly phase: "starting" | "ready" | "stale" | "offline" | "background" | "closed";
  readonly capabilities: Capabilities;
  readonly snapshot: WalletSnapshot | null;
  readonly backupPending: boolean;
  readonly warnings: readonly string[];
  /** A short code only. Transport error messages may contain private data. */
  readonly error?: string;
}

interface SessionOptions {
  connection: WalletConnection;
  mode: WalletAdapter["mode"];
  record: WalletRecord;
  config: HostConfig;
  scope: string;
  backupPending: boolean;
  warnings: readonly string[];
  history: ReturnType<typeof createPaymentHistory>;
  offlineStore?: OfflineDraftStore;
  interval: number;
  saveBackup(): Promise<void>;
  release(locked: boolean): Promise<void>;
}

type Timer = ReturnType<typeof setTimeout>;
function schedule(callback: () => void, delay: number): Timer {
  const timer = setTimeout(callback, delay);
  (timer as { unref?(): void }).unref?.();
  return timer;
}

export function startSession(options: SessionOptions) {
  const { connection, config, mode, record } = options;
  const { client } = connection;
  const { id, network } = record;
  const offlineReceive = config.offlineReceiveAvailable === true && !!options.offlineStore;
  let capabilities: Capabilities = freeze({
    canSpend: connection.canSpend !== false,
    rankedPrimaries: config.primariesAvailable === true,
    offlineReceive,
    concurrentOfflineReceive: offlineReceive && config.concurrentOfflineReceiveAvailable === true,
    directFunding: config.directFundingPaymentGuardAvailable === true,
    channelSend: config.channelSendAvailable === true,
    drain: config.drainAvailable === true,
    earlyChannelFunding: config.earlyChannelFundingAvailable === true,
    recovery: config.recoveryAvailable === true && mode !== "demo",
    iroh: config.irohAvailable === true,
    porch: config.porchPrimaryAvailable === true,
  });
  let state: WalletState = freeze({
    id, network, name: record.name, mode, phase: "starting", capabilities,
    snapshot: null, backupPending: options.backupPending, warnings: options.warnings,
  });
  const listeners = new Set<(value: WalletState) => void>();
  let generation = 0;
  let observedAt = 0;
  let background = false;
  let closed = false;
  let lockRequested = false;
  let closing: Promise<void> | undefined;
  let timer: Timer | undefined;
  let expiry: Timer | undefined;
  let reading: Promise<WalletSnapshot> | undefined;
  let needsStart = false;
  const pending = new Set<Promise<unknown>>();

  function publish(change: Partial<WalletState>) {
    const canSpend = connection.canSpend !== false;
    if (canSpend !== capabilities.canSpend) capabilities = freeze({ ...capabilities, canSpend });
    state = freeze({ ...state, ...change, capabilities });
    for (const listener of listeners) {
      try { listener(state); } catch { /* Views cannot interrupt a payment or shutdown. */ }
    }
  }

  function assertOpen() {
    ensure(!closed, "SESSION_CLOSED", "Open the wallet again.");
    ensure(client.connection.walletId === id, "WALLET_CHANGED", "Open the selected wallet again.");
  }
  function assertFresh() {
    assertOpen();
    const age = Date.now() - observedAt;
    ensure(!background && state.phase === "ready" && age >= 0 && age < STALE_MS,
      "STALE_WALLET", "Refresh the wallet before continuing.");
  }

  // Register work before calling the transport. Closing waits for actual settlement
  // of all admitted commands, including submitted payments whose view has gone away.
  async function run<T>(
    operation: () => Promise<T>,
    { fresh = false, refreshAfter = false } = {},
  ): Promise<T> {
    assertOpen();
    if (fresh) assertFresh();
    const work = Promise.resolve().then(() => {
      assertOpen();
      if (fresh) assertFresh();
      return operation();
    });
    pending.add(work);
    try {
      const result = await work;
      // A submitted payment has its own result. Never delay it on a second
      // potentially slow balance read, or replace it with a refresh failure.
      if (refreshAfter && !closed && !background) void refreshView();
      return result;
    } finally {
      pending.delete(work);
      if (!closed && (connection.canSpend !== false) !== capabilities.canSpend) publish({});
    }
  }

  async function refreshView() {
    if (reading) await reading.catch(() => {});
    if (!closed && !background) await snapshot().catch(() => {});
  }

  function reportFailure(error: unknown) {
    if (!closed && !background) {
      const code = (error as { code?: unknown })?.code;
      publish({ phase: "offline", error: typeof code === "string" && /^[A-Z_0-9]{1,64}$/.test(code)
        ? code : "READ_FAILED" });
    }
  }

  function snapshot(): Promise<WalletSnapshot> {
    if (reading) return reading;
    const epoch = generation;
    const task = run(async () => {
      ensure(!background, "BACKGROUND", "Return to the foreground to refresh.");
      const started = Date.now();
      const value = await client.snapshot();
      ensure(!closed && generation === epoch && !background, "READ_CANCELLED", "Wallet read ended.");
      ensure(value.wallet.id === id && value.wallet.network === network &&
        value.demo === (mode === "demo") && Number.isFinite(value.updatedAt),
        "INVALID_RESPONSE", "The snapshot does not match this wallet.");
      const now = Date.now();
      observedAt = Math.min(started, value.updatedAt);
      const age = now - observedAt;
      const current = value.updatedAt <= now && age >= 0 && age < STALE_MS;
      clearTimeout(expiry);
      if (current) {
        expiry = schedule(() => {
          if (!closed && !background && state.snapshot === value && state.phase === "ready")
            publish({ phase: "stale" });
        }, STALE_MS - age);
      }
      publish({ snapshot: value, phase: current ? "ready" : "stale", error: undefined });
      return value;
    });
    reading = task;
    const finish = () => { if (reading === task) reading = undefined; };
    task.then(finish, (error) => {
      finish();
      if (epoch === generation) reportFailure(error);
    });
    return task;
  }

  function poll() {
    clearTimeout(timer);
    if (!closed && !background && options.interval) {
      timer = schedule(() => { void snapshot().catch(() => {}).then(poll); }, options.interval);
    }
  }

  function setBackgrounded(value: boolean) {
    assertOpen();
    if (background === value) return;
    background = value;
    generation++;
    clearTimeout(timer);
    clearTimeout(expiry);
    reading = undefined;
    publish({ phase: value ? "background" : "starting" });
    connection.setBackgrounded?.(value);
    if (!value) void start();
  }

  const { dispose, ...payments } = createPayments({
    client, history: options.history, activity: () => state.snapshot?.activity ?? [],
    isActive: () => !closed && !background, run, assertFresh,
    offlineStore: offlineReceive ? options.offlineStore : undefined,
    offlineScope: options.scope, now: Date.now, directFunding: capabilities.directFunding,
  });

  function close(locked = false): Promise<void> {
    if (locked && !lockRequested && closed) {
      return Promise.reject(new WalletError("Lock before closing the wallet.", "SESSION_CLOSED"));
    }
    lockRequested ||= locked;
    if (closing) return closing;
    closed = true;
    generation++;
    clearTimeout(timer);
    clearTimeout(expiry);
    dispose();
    closing = Promise.resolve().then(async () => {
      await Promise.allSettled([...pending]);
      await options.release(lockRequested);
    }).catch((error) => {
      closing = undefined; // permit a failed runtime shutdown to be retried
      throw error;
    });
    publish({ phase: "closed", snapshot: null });
    listeners.clear();
    return closing;
  }

  async function refresh() {
    return run(async () => {
      ensure(!background, "BACKGROUND", "Return to the foreground to refresh.");
      const epoch = generation;
      try {
        await client.refreshWallet();
      } catch (error) {
        if (epoch === generation) reportFailure(error);
        throw error;
      }
      ensure(epoch === generation, "READ_CANCELLED", "Wallet read ended.");
      if (reading) await reading.catch(() => {});
      return snapshot();
    });
  }

  async function start(reopen = false) {
    if (reopen && record.status !== "running") needsStart = true;
    if (background) return;
    try {
      if (needsStart) {
        needsStart = false;
        await run(() => client.startWallet());
      }
      await snapshot().catch(() => {}); // The read reports its own error once.
    } catch (error) {
      // Setup and backup remain available when initial synchronization fails.
      reportFailure(error);
    }
    poll();
  }

  const wallet = {
    id, network, mode, scope: options.scope, ...payments,
    get capabilities() { return capabilities; },
    getState: () => state,
    get backupPending() { return state.backupPending; },
    subscribe(listener: (value: WalletState) => void) {
      assertOpen();
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot,
    refresh,
    setBackgrounded,
    retrySetup: () => run(() => client.retrySetup(), { refreshAfter: true }),
    diagnostics: () => run(() => client.diagnostics()),
    close: () => close(),
    lock: () => close(true),
    recovery: {
      status: () => run(() => client.getRecoveryStatus()),
      reveal: (authenticate: () => Promise<boolean>, display: (phrase: string) => void | Promise<void>) =>
        run(async () => {
          ensure(mode === "embedded" && !background, "RECOVERY_UNAVAILABLE",
            "Only an unlocked device wallet can reveal its backup.");
          const epoch = generation;
          ensure(await authenticate() === true, "AUTH_REQUIRED", "Unlock to continue.");
          assertOpen();
          ensure(epoch === generation, "AUTH_REQUIRED", "Unlock to continue.");
          const phrase = await client.getRecoveryPhrase();
          assertOpen();
          ensure(epoch === generation, "AUTH_REQUIRED", "Unlock to continue.");
          await display(phrase);
        }),
      acknowledgeBackup: () => run(async () => {
        await options.saveBackup();
        if (!closed) publish({ backupPending: false });
      }),
    },
    primaries: {
      list: () => run(() => client.listPrimaries()),
      update: (uri: string, fallbackUri?: string) =>
        run(() => client.updatePrimary(uri, fallbackUri), { refreshAfter: true }),
      add: (input: AddPrimaryInput) => run(() => client.addPrimary(input), { refreshAfter: true }),
      remove: (pubkey: string) => run(() => client.removePrimary(pubkey), { refreshAfter: true }),
      reorder: (pubkeys: string[]) => run(() => client.reorderPrimaries(pubkeys), { refreshAfter: true }),
      setThreshold: (sats: number | null) =>
        run(() => client.setPrimariesThreshold(sats), { refreshAfter: true }),
    },
  };

  return { wallet: Object.freeze(wallet), start };
}

export type WalletSession = ReturnType<typeof startSession>["wallet"];
