import {
  DEMO_ASSETS,
  DemoWalletClient,
  EmbeddedWalletClient,
  WalletClient,
  WalletError,
  assetMessage,
  formatUnits,
  parsePayment,
  parseUnits,
  refusalMessage,
  type WalletClientInterface,
  type Activity,
  type AssetUnit,
  type Conversion,
  type ConversionLimits,
  type ConversionReview,
  type FeeRates,
  type FundingHold,
  type Connection,
  type SendResult,
  type ReceiveStatus,
  type WalletRecoveryStatus,
  type PrimariesPolicy,
  type PrimaryStatus,
  type ReceiveSteerSkip,
} from "../src/index.js";
const connection: Connection = {
  url: "http://127.0.0.1:8787",
  token: "local-test-token",
  walletId: "wallet-1",
};
const clients: WalletClientInterface[] = [
  new DemoWalletClient(),
  new DemoWalletClient({ unit: DEMO_ASSETS[0]?.assetId ?? null }),
  new DemoWalletClient({ unit: null, now: () => 0, switchEnds: "returned" }),
  new DemoWalletClient({ unit: DEMO_ASSETS[1]?.assetId, sendEnds: "uncertain", receiveEnds: "lost" }),
  new WalletClient(connection),
];
async function verifyContract(
  client: WalletClientInterface,
): Promise<SendResult> {
  const snapshot = await client.snapshot();
  const recovery: WalletRecoveryStatus = await client.getRecoveryStatus();
  void recovery;
  const primarySetupError: string | undefined = snapshot.primary.setupError;
  const walletSetupError: string | undefined = snapshot.wallet.lfbw?.setupError;
  void primarySetupError;
  void walletSetupError;
  const backupPending: boolean | undefined = snapshot.wallet.firstOpenBackupPending;
  void backupPending;
  void (await client.createWallet({ network: "testnet", seedFrom: { walletId: snapshot.wallet.id, network: "mainnet" } }));
  const activity: Activity[] = snapshot.activity;
  const hold: FundingHold | undefined = snapshot.fundingHold;
  const heldSats: number = snapshot.balance.heldSats ?? 0;
  void [heldSats, hold?.exit === "close" ? hold.channels[0]?.channelId : hold?.channels[0]?.blockedBy];
  const quote = await client.quoteReceive({
    amountSats: 1000,
    description: activity[0]?.description,
    mode: "unified",
  });
  const receive = await client.receive(quote);
  const receiveStatus: ReceiveStatus = await client.getReceiveStatus(receive);
  const restored = await client.importReceiveRequest(
    receive.uri,
    receive.paymentHash,
  );
  void restored;
  void receiveStatus;
  const review = await client.prepareSend({ request: receive.uri });
  const drainReview = await client.prepareDrain({ address: receive.address! });
  const drainProgress = await client.getDrain(drainReview.id);
  const cancelledDrain = await client.cancelDrain(drainReview.id);
  void drainProgress;
  void cancelledDrain;
  const maximum = await client.quoteMax({ request: receive.uri });
  const kept: number = maximum.keptSats;
  const maxReview = await client.prepareSend({ request: receive.uri, max: true });
  const exactBudget: string | undefined = maxReview.debitMsat;
  void kept;
  void exactBudget;
  const read = parsePayment(receive.bolt11);
  const exactAmount: string | undefined = read.kind === "bolt11" ? read.amountMsat : undefined;
  void exactAmount;
  const rated = await client.prepareSend({
    request: receive.address!,
    amountSats: 1000,
    feeRate: 3,
  });
  const rate: number | undefined = rated.feeRate;
  const marks: FeeRates | undefined = rated.feeRates;
  void rate;
  void marks;
  void (await client.quoteMax({ request: receive.address!, feeRate: 3 }));
  const policy: PrimariesPolicy = await client.listPrimaries();
  const target: boolean | undefined = policy.primaries[0]?.isReceiveTarget;
  const steered = await client.quoteReceive({ amountSats: 1000, peer: policy.primaries[0]?.pubkey });
  const skipped: ReceiveSteerSkip[] | undefined = steered.skipped;
  const composite: number | undefined = review.channelSend?.channels;
  const ranked: PrimaryStatus[] | undefined = snapshot.primaries;
  void target;
  void skipped;
  void composite;
  void ranked;
  void (await client.addPrimary({ uri: policy.primaries[0]?.uri ?? "", rank: 1 }));
  void (await client.reorderPrimaries(policy.primaries.map((p) => p.pubkey)));
  void (await client.setPrimariesThreshold(null));
  void (await client.removePrimary(policy.primaries[0]?.pubkey ?? ""));
  const assets: AssetUnit[] = await client.listAssets();
  const holdsAssets: true | undefined = snapshot.wallet.assets;
  // An app that has narrowed the unit can show the amount and nothing less.
  const { unit, assetBalance } = snapshot;
  const shown: string =
    unit == null
      ? String(snapshot.balance.totalSats)
      : unit === "unknown" || !assetBalance
        ? "Not known"
        : formatUnits(assetBalance.totalUnits, unit.decimals);
  const stopped: string | undefined = snapshot.assetSend?.reason && assetMessage(snapshot.assetSend.reason);
  const running: Conversion | null | undefined = snapshot.conversion;
  const gave: number | null | undefined = running?.gives?.unit === null ? running.gives.sats : undefined;
  const got: string | null | undefined = running?.gets?.unit ? running.gets.units : undefined;
  const paid: string | null | undefined = activity[0]?.asset?.units;
  const typed: string = parseUnits("12.50", assets[0]?.decimals ?? null);
  const check = await client.canConvert(assets[0]?.assetId ?? null);
  const again: number | undefined = check.can ? undefined : check.retryAt;
  const why: string | undefined = check.message ?? check.warnings[0]?.message;
  // What an app has of a refusal: a check, an error, or the module's own words beside the code.
  const waits: string[] = [
    refusalMessage(check.reason ?? "", check),
    refusalMessage("PRIMARY_DAILY_LIMIT", new WalletError("", "PRIMARY_DAILY_LIMIT")),
    refusalMessage("PRIMARY_DAILY_LIMIT", { retryAt: 3600000, now: 0 }),
    refusalMessage("SWITCH_BELOW_RESERVE", { needs: { side: "wallet" }, retryAt: null, now: null }, 0),
    refusalMessage("SWITCH_BELOW_LIMIT", { limits: { leastSats: 1, mostSats: 2 }, givesAbout: { sats: 0 } }),
  ];
  const bounds: ConversionLimits | undefined = check.limits;
  const about: number | undefined = check.givesAbout?.sats;
  const price: ConversionReview = await client.quoteConversion({ to: null }).catch((error: WalletError) =>
    client.quoteConversion({ to: null, satPerVbyte: error.satPerVbyte }));
  const least: number | undefined = (price.limits ?? bounds)?.leastSats;
  const pays: string =
    price.gives.unit === null ? String(price.gives.sats) : formatUnits(price.gives.units, price.gives.unit.decimals);
  const switched: Conversion = await client.convert(price);
  const stands: string = (await client.getConversion(switched.id ?? price.id)).message;
  // An app shows a payment in the unit of its review, and a request in the unit of its quote.
  const inUnits = await client.prepareSend({ request: receive.bolt11, amountUnits: typed });
  const leaves: string =
    inUnits.unit && inUnits.totalUnits
      ? formatUnits(inUnits.totalUnits, inUnits.unit.decimals)
      : String(inUnits.totalSats);
  const carrier: number | undefined = inUnits.carrierSats;
  const took: string | null | undefined = (await client.send(inUnits)).asset?.units;
  const asked = await client.receive(await client.quoteReceive({ amountUnits: typed }));
  const asks: string = asked.unit && asked.units ? formatUnits(asked.units, asked.unit.decimals) : String(asked.amountSats);
  const outcome = await client.getReceiveStatus(asked);
  const takenBack: boolean = outcome.phase === "failed" && outcome.asset?.lost === true;
  void leaves;
  void carrier;
  void took;
  void asks;
  void takenBack;
  void again;
  void why;
  void waits;
  void about;
  void least;
  void pays;
  void stands;
  void holdsAssets;
  void shown;
  void stopped;
  void gave;
  void got;
  void paid;
  void typed;
  return client.send(review);
}
const localClient: WalletClientInterface = new EmbeddedWalletClient({
  runtime: { request: async () => ({}) },
});
void localClient;
void clients;
void verifyContract;

import { createPairedAssets, projectAssetSnapshot, type PairedAssets, type AssetSwapQuote } from "../src/index.js";
async function verifyPairedAssets(wallet: WalletClientInterface) {
  const snapshot = await wallet.snapshot();
  const assets: PairedAssets = createPairedAssets({
    walletId: snapshot.wallet.id,
    network: snapshot.wallet.network,
    canSpend: () => true,
    request: async () => null,
  });
  const state = await assets.state();
  const unit = state.selected;
  projectAssetSnapshot(snapshot, state, (await assets.history({ unit })).rows);
  const quote: AssetSwapQuote = await assets.swapQuote({ from: unit, to: "bitcoin", gets: 2 });
  await assets.swap({ quoteId: quote.quoteId });
  // @ts-expect-error A swap fixes one side.
  await assets.swapQuote({ from: unit, to: "bitcoin", gets: 2, gives: "1" });
  // @ts-expect-error The wallet never signs a payment in units with a number.
  await assets.send({ quoteId: "opaque", maxUnits: 2 });
}
