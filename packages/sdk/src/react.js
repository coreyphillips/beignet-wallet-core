import { useSyncExternalStore } from "react";

/** Subscribe to an existing wallet. React never owns its runtime or sends a command. */
export function useWalletState(wallet) {
  return useSyncExternalStore(wallet.subscribe, wallet.getState, wallet.getState);
}
