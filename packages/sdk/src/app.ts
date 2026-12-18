import { type CreateWalletInput, type Network, type WalletRecord } from "./core/index.js";
import { type WalletAdapter, type WalletConnection, type Purpose } from "./adapters.js";
import { createPaymentHistory, type OfflineDraftStore } from "./payments.js";
import { startSession, type WalletSession } from "./session.js";
import { ensure, freeze, networkCheck } from "./utils.js";

export interface SessionStore {
  load(key: string): string | null | Promise<string | null>;
  save(key: string, value: string): void | Promise<void>;
}

export interface WalletOptions {
  adapter: WalletAdapter;
  network: Network;
  /** Supply durable storage across app launches. Only selection and backup flags are saved. */
  sessionStore?: SessionStore;
  offlineStore?: OfflineDraftStore;
  /** Foreground polling in milliseconds. Zero disables periodic reads. */
  pollIntervalMs?: number;
}
export type NewWallet = Omit<CreateWalletInput, "mnemonic" | "network" | "recoveryAutoApply"> & {
  /** Live wallets require explicit trust in the configured primary. */
  trustPrimary?: true;
};
export type RestoreWallet = NewWallet & { mnemonic: string; recoveryAutoApply?: boolean };
export type ResumeResult =
  | { status: "needs-setup" }
  | { status: "locked" | "missing"; id: string }
  | { status: "opened"; wallet: WalletSession };

export interface WalletApp {
  readonly network: Network;
  readonly current: WalletSession | undefined;
  /** Call even during startup so a late connection cannot open in the foreground. */
  setBackgrounded(value: boolean): void;
  /** Lists Lightning-first wallets on this network while no session is open. */
  list(): Promise<readonly WalletRecord[]>;
  /** Provision only on explicit first use. A disconnected wallet still has an identity. */
  create(input?: NewWallet): Promise<WalletSession>;
  /** Import into a separate, empty device vault. */
  restore(input: RestoreWallet): Promise<WalletSession>;
  /** Open only the named wallet. The caller handles authentication. */
  open(input: { id: string }): Promise<WalletSession>;
  /** Resume the saved selection. Never creates a wallet. */
  resume(): Promise<ResumeResult>;
  switchNetwork(next: Network): Promise<ResumeResult>;
  close(): Promise<void>;
}

const validId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);

function copyInput<T extends NewWallet>(input: T) {
  return { ...input, electrum: input.electrum && { ...input.electrum } };
}

export function createWalletApp(options: WalletOptions): WalletApp {
  const { adapter, sessionStore, offlineStore, pollIntervalMs = 12_000 } = options;
  ensure(adapter && ["demo", "host", "embedded"].includes(adapter.mode) &&
    typeof adapter.namespace === "string" && adapter.namespace.length > 0 && typeof adapter.connect === "function",
    "INVALID_ADAPTER", "Choose an explicit wallet adapter.");
  ensure(Number.isSafeInteger(pollIntervalMs) && pollIntervalMs >= 0 && pollIntervalMs <= 2_147_483_647,
    "INVALID_INTERVAL", "Choose a valid poll interval.");
  let network = options.network;
  networkCheck(network);
  const history = createPaymentHistory();
  const memory = new Map<string, string>();
  const store = sessionStore ?? {
    load: (key: string) => memory.get(key) ?? null,
    save: (key: string, value: string) => { memory.set(key, value); },
  };
  const scope = () => JSON.stringify([adapter.mode, adapter.namespace, network]);
  let active: WalletSession | undefined;
  let backgrounded = false;
  let opening: Promise<unknown> | undefined;
  let detached: WalletConnection | undefined;

  // A failed close retains the connection for retry. An overlapping open must
  // never take the same vault while its previous runtime may still be writing.
  async function closeDetached() {
    if (detached) {
      await detached.close();
      detached = undefined;
    }
  }

  async function exclusive<T>(action: () => Promise<T>): Promise<T> {
    ensure(!opening, "WALLET_BUSY", "Wait for the current wallet operation to finish.");
    const task = Promise.resolve().then(action);
    opening = task;
    try { return await task; } finally { opening = undefined; }
  }

  async function connect<T>(purpose: Purpose, operation: (c: WalletConnection) => Promise<T>): Promise<T> {
    ensure(!active, "WALLET_OPEN", "Close the current wallet before opening another.");
    await closeDetached();
    detached = await adapter.connect(network, purpose);
    try {
      ensure(detached.client.demo === (adapter.mode === "demo"), "INVALID_ADAPTER", "Wallet mode mismatch.");
      return await operation(detached);
    } finally {
      await closeDetached();
    }
  }

  async function records(connection: WalletConnection) {
    const wallets = await connection.client.listWallets();
    return wallets.filter(wallet => wallet.network === network && wallet.lfbw?.enabled === true);
  }

  async function activate(purpose: "open" | "create" | "restore", input: NewWallet | RestoreWallet, id?: string) {
    ensure(!backgrounded, "BACKGROUND", "Return to the foreground to open a wallet.");
    const live = adapter.mode !== "demo";
    if (purpose === "open") {
      ensure(validId(id), "INVALID_WALLET", "Specify an existing wallet ID.");
    } else {
      ensure(adapter.mode !== "host", "HOST_MANAGED", "Create or restore this wallet on its host.");
      if (live) {
        ensure(input.trustPrimary === true && input.primaryUri?.trim(), "TRUST_REQUIRED",
          "Choose a primary URI and explicitly accept its trust policy.");
      }
      if (purpose === "restore") {
        ensure(live && "mnemonic" in input && typeof input.mnemonic === "string" && input.mnemonic.trim(),
          "INVALID_MNEMONIC", "Restoration requires a device wallet and recovery phrase.");
      } else {
        ensure(!("mnemonic" in input) && !("recoveryAutoApply" in input),
          "INVALID_PARAMS", "Use restore to import an existing phrase.");
      }
    }
    return connect(purpose, async (connection) => {
      const { client } = connection;
      const config = await client.getConfig();
      ensure(config?.lfbwAvailable === true && Array.isArray(config.supportedNetworks) &&
        config.supportedNetworks.includes(network), "UNSUPPORTED_WALLET",
        "This adapter does not support a Lightning-first wallet on the selected network.");
      let record: WalletRecord;
      let warnings: string[] = [];
      if (purpose === "open") {
        const found = (await records(connection)).find(wallet => wallet.id === id);
        ensure(found, "WALLET_NOT_FOUND", "The saved wallet is missing. No wallet was created.");
        client.selectWallet(found.id);
        record = found;
      } else {
        ensure(!backgrounded, "BACKGROUND", "Return to the foreground to set up a wallet.");
        const result = await client.createWallet({
          name: input.name, primaryUri: input.primaryUri, electrum: input.electrum, network,
          ...(purpose === "restore" && "mnemonic" in input
            ? { mnemonic: input.mnemonic, recoveryAutoApply: input.recoveryAutoApply } : {}),
        });
        // Retain only public metadata. The runtime stores the phrase for deliberate reveal.
        record = { id: result.id, name: result.name, network: result.network, status: result.status };
        warnings = result.warnings ?? [];
      }
      ensure(validId(record.id) && record.network === network && client.connection.walletId === record.id,
        "INVALID_RESPONSE", "Wallet identity does not match the selection.");

      const key = scope();
      const walletKey = JSON.stringify([adapter.mode, adapter.namespace, network, record.id]);
      const backupKey = "backup:" + walletKey;
      const saveSelection = (locked: boolean) =>
        store.save(key, JSON.stringify({ id: record.id, locked }));
      let backupPending = adapter.mode === "embedded" && purpose !== "restore";
      try {
        if (purpose === "restore") await store.save(backupKey, "saved");
        if (backupPending && purpose === "open") backupPending = await store.load(backupKey) !== "saved";
        if (backupPending && purpose !== "open") await store.save(backupKey, "pending");
        await saveSelection(false);
      } catch {
        // The wallet may already exist. Return its identity instead of inviting another create.
        warnings = [...warnings, "Selection could not be saved. Keep the wallet ID to reopen it."];
      }
      const session = startSession({
        connection, mode: adapter.mode, record, config, history, offlineStore,
        scope: walletKey, backupPending, warnings, interval: pollIntervalMs,
        saveBackup: async () => { await store.save(backupKey, "saved"); },
        async release(locked) {
          try {
            if (locked) await saveSelection(true);
          } finally {
            await closeConnection();
          }
          if (active === session.wallet) active = undefined;
        },
      });
      let released = false;
      async function closeConnection() {
        if (released) return;
        await connection.close();
        released = true;
      }
      detached = undefined;
      active = session.wallet;
      if (backgrounded) active.setBackgrounded(true);
      await session.start(purpose === "open");
      return session.wallet;
    });
  }

  async function resume(): Promise<ResumeResult> {
    ensure(!active, "WALLET_OPEN", "Close the current wallet before resuming.");
    const saved = await store.load(scope());
    if (saved == null) return { status: "needs-setup" };
    let selection: { id: string; locked: boolean } | undefined;
    try { selection = JSON.parse(saved); } catch { /* validate below */ }
    ensure(selection && validId(selection.id) && typeof selection.locked === "boolean",
      "INVALID_SELECTION", "The saved selection is invalid. No new wallet was created.");
    if (selection.locked) return { status: "locked", id: selection.id };
    try {
      const wallet = await activate("open", {}, selection.id);
      return { status: "opened", wallet };
    } catch (error) {
      if ((error as { code?: string })?.code === "WALLET_NOT_FOUND")
        return { status: "missing", id: selection.id };
      throw error;
    }
  }

  return Object.freeze({
    get network() { return network; },
    get current() { return active; },
    setBackgrounded(value: boolean) {
      backgrounded = value;
      if (active && active.getState().phase !== "closed") active.setBackgrounded(value);
    },
    list: () => exclusive(() => connect("list", async connection => freeze(await records(connection)))),
    create: (input: NewWallet = {}) => {
      const request = copyInput(input);
      return exclusive(() => activate("create", request));
    },
    restore: (input: RestoreWallet) => {
      const request = copyInput(input);
      return exclusive(() => activate("restore", request));
    },
    open: ({ id }: { id: string }) => exclusive(() => activate("open", {}, id)),
    resume: () => exclusive(resume),
    switchNetwork: (next: Network) => exclusive(async () => {
      networkCheck(next);
      const previous = network;
      await active?.close();
      network = next;
      try {
        const result = await resume();
        if (result.status === "missing") network = previous;
        return result;
      } catch (error) {
        network = previous;
        throw error;
      }
    }),
    close: () => exclusive(async () => {
      await active?.close();
      await closeDetached();
    }),
  });
}
