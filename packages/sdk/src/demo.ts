import { DemoWalletClient } from "./core/index.js";
import type { CreateWalletInput, Network } from "./core/index.js";
import type { WalletAdapter } from "./adapters.js";
import { ensure } from "./utils.js";

// The underlying preview is pre-populated. Reveal it only after explicit creation.
class Preview extends DemoWalletClient {
  private created = false;
  override async listWallets() {
    return this.created ? super.listWallets() : [];
  }
  override async createWallet(input?: CreateWalletInput) {
    ensure(!this.created, "WALLET_EXISTS", "Open the existing demo wallet.");
    const wallet = await super.createWallet(input);
    this.created = true;
    return wallet;
  }
}

/** Every adapter has its own in-memory wallets. A new process starts empty. */
export function demo(): WalletAdapter {
  const clients = new Map<Network, Preview>();
  const busy = new Set<Network>();
  return {
    mode: "demo",
    namespace: "demo",
    async connect(network) {
      ensure(!busy.has(network), "WALLET_BUSY", "Close the previous demo session first.");
      const client = clients.get(network) ?? new Preview();
      clients.set(network, client);
      busy.add(network);
      let released = false;
      return { client, async close() {
        if (!released) busy.delete(network);
        released = true;
      } };
    },
  };
}
