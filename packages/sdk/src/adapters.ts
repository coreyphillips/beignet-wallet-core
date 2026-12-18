import { EmbeddedWalletClient, WalletClient, normalizeConnection } from "./core/index.js";
import type {
  ActivityStore, Connection, EmbeddedRuntime as CoreRuntime, Network, WalletClientInterface,
} from "./core/index.js";
import { ensure } from "./utils.js";

export type Purpose = "list" | "open" | "create" | "restore";
export interface EmbeddedRuntime extends CoreRuntime {
  close(): void | Promise<void>;
  setAppBackgrounded?(backgrounded: boolean): void;
}
export interface WalletConnection {
  client: WalletClientInterface;
  readonly canSpend?: boolean;
  close(): Promise<void>;
  setBackgrounded?(backgrounded: boolean): void;
}
export interface WalletAdapter {
  readonly mode: "demo" | "embedded" | "host";
  /** Stable public name for storage isolation. Never use an access token here. */
  readonly namespace: string;
  connect(network: Network, purpose: Purpose): Promise<WalletConnection>;
}

interface EmbeddedOptions {
  namespace?: string;
  store?: ActivityStore;
  /** Acquire an exclusive vault, then open one runtime. Release it after successful close. */
  openRuntime(network: Network, purpose: Purpose): EmbeddedRuntime | Promise<EmbeddedRuntime>;
}

export function embedded({ namespace = "device", store, openRuntime }: EmbeddedOptions): WalletAdapter {
  ensure(typeof openRuntime === "function", "ENGINE_REQUIRED", "Provide an openRuntime factory.");
  return {
    mode: "embedded",
    namespace,
    async connect(network, purpose) {
      const runtime = await openRuntime(network, purpose);
      ensure(typeof runtime?.close === "function", "ENGINE_REQUIRED", "Provide a runtime with close().");
      try {
        const client = new EmbeddedWalletClient({ runtime, store });
        return {
          client,
          close: () => client.close(),
          setBackgrounded: (value) => runtime.setAppBackgrounded?.(value),
        };
      } catch (error) {
        await runtime?.close?.();
        throw error;
      }
    },
  };
}

/** Connect to an existing wallet on a compatible wallet manager. Credentials stay in memory. */
export function host(
  connection: Pick<Connection, "url" | "token">,
  options: { fetch?: typeof globalThis.fetch; store?: ActivityStore; namespace?: string } = {},
): WalletAdapter {
  const origin = normalizeConnection({ url: connection.url, token: connection.token });
  return {
    mode: "host",
    namespace: options.namespace ?? origin.url,
    async connect() {
      return { client: new WalletClient(origin, options), async close() {} };
    },
  };
}
