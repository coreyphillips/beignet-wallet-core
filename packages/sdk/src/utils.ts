import { WalletError } from "./core/index.js";

export function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const field of Object.values(value)) freeze(field);
  }
  return value;
}

export function ensure(ok: unknown, code: string, reason: string): asserts ok {
  if (!ok) throw new WalletError(reason, code);
}

export function networkCheck(network: unknown): void {
  ensure(network === "mainnet" || network === "testnet" || network === "regtest",
    "INVALID_NETWORK", "Choose mainnet, testnet or regtest explicitly.");
}
