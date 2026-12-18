import type { WalletSession, WalletState } from "./index.js";

export function useWalletState(wallet: Pick<WalletSession, "subscribe" | "getState">): WalletState;
