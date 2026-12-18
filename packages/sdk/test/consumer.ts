import {
  canAutoPay, createWalletApp, embedded, host, isShareable, normalizePaymentLink,
  paymentNotes, type PaymentNoteStore, type WalletSession, type WalletState, type WalletApp, type SendResult,
} from "@beignet/sdk";
import { demo } from "@beignet/sdk/demo";
import { useWalletState } from "@beignet/sdk/react";
import { paired, type ControllerProfile, type ControllerTransport } from "@beignet/sdk/paired";
import { createPortableRuntime, type PortableRuntimeOptions } from "@beignet/sdk/portable";

export const preview: WalletApp = createWalletApp({ network: "regtest", adapter: demo() });
export const remote = (token: string) => host({ url: "https://wallet.example", token });
export const controller = (profile: ControllerProfile, transport: ControllerTransport) =>
  createWalletApp({ adapter: paired({ ...profile, transport }), network: profile.network });
export const readNotes = (wallet: WalletSession, store: PaymentNoteStore) => paymentNotes(wallet, store).read();
export const device = (options: PortableRuntimeOptions) =>
  embedded({ openRuntime: () => createPortableRuntime(options) });

export function useHome(wallet: WalletSession): WalletState {
  return useWalletState(wallet);
}

export async function checkout(wallet: WalletSession, approve: () => Promise<boolean>) {
  const quote = await wallet.quoteReceive({ amountSats: 2500 });
  const request = await wallet.receive(quote);
  isShareable(request, await wallet.getReceiveStatus(request));
  const review = await wallet.prepareSend({ request: "demo:coffee", amountSats: 1200 });
  const link = normalizePaymentLink("lightning:example");
  if (link) canAutoPay({ ...link, review, availableSats: 1000, policy: { enabled: false, percent: 1 } });
  if (await approve()) {
    const result: SendResult = await wallet.send(review);
    return result.status;
  }
}

async function invalid(wallet: WalletSession) {
  // @ts-expect-error Creating a wallet cannot import a phrase.
  await preview.create({ mnemonic: "word" });
  // @ts-expect-error Dispatch must take a review.
  await wallet.send("demo:coffee");
  // @ts-expect-error Do not expose recovery phrases on a wallet.
  return wallet.mnemonic;
}
