// Opt in with node scripts/regtest.mjs after building the SDK and both sibling projects.
// A disposable regtest only. Never accept an existing node, wallet, network or port.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createWalletApp, embedded } from "@beignet/sdk";
import { createPortableRuntime } from "@beignet/sdk/portable";
import { BeignetNode } from "../../../../beignet/dist/cli/beignet-node.js";
import sql from "../../../../beignet-portable-engine/dist/sqljs.cjs";

const host = "127.0.0.1";
const bitcoinImage = "btcpayserver/bitcoin:31.0";
const electrsImage = "getumbrel/electrs:v0.10.10";
const network = "sdk-regtest-" + randomUUID();
const dir = mkdtempSync(join(tmpdir(), "sdk-regtest-"));
let stage = "local Docker setup";
let dockerHost, networkId, bitcoin, electrs, app, primary;
function docker(...args) {
  if (dockerHost) args.unshift("--host", dockerHost);
  return execFileSync("docker", args, {
    encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
function btc(...args) {
  assert.match(bitcoin, /^[a-f0-9]{64}$/);
  return docker("exec", bitcoin, "bitcoin-cli", "-datadir=/data", "-regtest",
    "-rpccookiefile=/ipc/.cookie", ...args);
}
function cleanup() {
  function remove(...args) {
    try { docker(...args); } catch {
      console.error("Check disposable Docker resource", args.at(-1));
      process.exitCode = 1;
    }
  }
  for (const id of [electrs, bitcoin]) {
    if (id) remove("rm", "-fv", id);
  }
  if (networkId) remove("network", "rm", networkId);
  rmSync(dir, { recursive: true, force: true });
}
process.once("exit", cleanup);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
setTimeout(() => {
  console.error("Timed out during", stage);
  process.exit(1);
}, 150_000).unref();

async function wait(label, check) {
  stage = label;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) {
      console.log("PASS", label);
      return result;
    }
    await delay(500);
  }
  throw Error("Timeout");
}

async function stack() {
  const endpoint = process.env.DOCKER_HOST || docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
  assert.match(endpoint, /^unix:\/\/\//);
  dockerHost = endpoint;
  docker("image", "inspect", "--format", "{{.Id}}", bitcoinImage, electrsImage);
  networkId = docker("network", "create", "--opt", "com.docker.network.bridge.enable_ip_masquerade=false",
    "--opt", "com.docker.network.bridge.enable_icc=false", network);
  // Both services share a private loopback. Only Electrum is published locally.
  bitcoin = docker("run", "-d", "--pull=never", "--network", networkId,
    "-p", "127.0.0.1::60001", "-v", "/ipc", "--entrypoint", "bitcoind",
    bitcoinImage, "-regtest", "-datadir=/data", "-server=1", "-listen=1",
    "-bind=127.0.0.1:18444", "-dnsseed=0", "-connect=0", "-listenonion=0",
    "-rpccookiefile=/ipc/.cookie", "-rpccookieperms=all", "-fallbackfee=0.00001");
  stage = "fresh Bitcoin regtest";
  const chain = JSON.parse(btc("-rpcwait", "-rpcwaittimeout=10", "getblockchaininfo"));
  assert.equal(chain.chain, "regtest");
  assert.equal(chain.blocks, 0);
  btc("createwallet", "miner");
  btc("-generate", "101");
  stage = "isolated Electrum";
  electrs = docker("run", "-d", "--pull=never", "--network", "container:" + bitcoin,
    "--volumes-from", bitcoin + ":ro", "--workdir", "/tmp",
    "-e", "ELECTRS_NETWORK=regtest", "-e", "ELECTRS_DB_DIR=/tmp/db",
    "-e", "ELECTRS_COOKIE_FILE=/ipc/.cookie", "-e", "ELECTRS_ELECTRUM_RPC_ADDR=0.0.0.0:60001",
    "-e", "ELECTRS_DAEMON_RPC_ADDR=127.0.0.1:18443", "-e", "ELECTRS_DAEMON_P2P_ADDR=127.0.0.1:18444",
    electrsImage);
  const binding = docker("port", bitcoin, "60001/tcp");
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  const port = Number(binding.split(":")[1]);
  console.log("PASS fresh isolated regtest at height 101");
  await wait("Electrum synced with disposable regtest", () => new Promise(resolve => {
    if (docker("inspect", "--format", "{{.State.Running}}", electrs) !== "true") throw Error("Electrs exited");
    const socket = net.connect({ host, port });
    const finish = ok => { socket.destroy(); resolve(ok); };
    socket.setTimeout(1000);
    socket.on("timeout", () => finish(false)).on("error", () => finish(false)).on("end", () => finish(false));
    socket.on("data", line => finish(/"height"\s*:\s*101\b/.test(line.toString())));
    socket.write('{"id":1,"method":"blockchain.headers.subscribe","params":[]}\n');
  }));
  return { host, port, tls: false };
}

async function run() {
  const electrum = await stack();
  stage = "regtest primary";
  const probe = net.createServer();
  await new Promise((resolve, reject) => probe.on("error", reject).listen(0, host, resolve));
  const peerPort = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  primary = await BeignetNode.create({
    network: "regtest", dataDir: join(dir, "primary"), allowMultipleInstances: true,
    electrumHost: host, electrumPort: electrum.port, electrumTls: false,
    autoBootstrap: false, autoGossipSync: false, forwardingEnabled: true,
    jitReceive: { enabled: true, flatFeeSat: 0, feePpm: 0 },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  await primary.getNode().listen(peerPort, host);
  await primary.refreshWallet();
  const address = await primary.getNewAddress();
  assert.match(address, /^bcrt1/);
  btc("sendtoaddress", address, "0.05000000");
  btc("-generate", "1");
  await wait("funded primary", async () => {
    await primary.refreshWallet();
    return primary.getBalance().onchain >= 5_000_000;
  });

  stage = "SDK wallet creation";
  const file = path => join(dir, "vault-" + Buffer.from(path).toString("hex"));
  const volume = {
    write(path, bytes) {
      const dest = file(path);
      writeFileSync(dest + ".tmp", bytes, { mode: 0o600 });
      renameSync(dest + ".tmp", dest);
    },
    read: path => existsSync(file(path)) ? readFileSync(file(path)) : null,
    remove: path => rmSync(file(path), { force: true }),
    rename(from, to) { renameSync(file(from), file(to)); },
  };
  const databaseFactory = await sql.createSqlJsDatabaseFactory({ load: volume.read, save: volume.write });
  const socketFactory = target => {
    assert.equal(target.host, host);
    assert.ok(!target.tls && [peerPort, electrum.port].includes(target.port));
    return net.connect({ host, port: target.port });
  };
  const openApp = () => createWalletApp({
    network: "regtest", pollIntervalMs: 0,
    sessionStore: {
      save: (key, value) => volume.write("selection-" + key, value),
      load: key => volume.read("selection-" + key)?.toString() ?? null,
    },
    adapter: embedded({ openRuntime: () => createPortableRuntime({ volume, databaseFactory, electrum, socketFactory }) }),
  });
  app = openApp();
  const wallet = await app.create({
    name: "Disposable regtest", trustPrimary: true,
    primaryUri: primary.getInfo().nodeId + "@" + host + ":" + peerPort,
  });
  const peer = await wait("SDK peer connected", () => primary.listPeers().find(p => p.state === "ready"));
  primary.addTrustedPeer(peer.pubkey);
  primary.openChannel(peer.pubkey, 200_000, 0, 2, false, true);
  await wait("usable Lightning channel", async () => (await wallet.diagnostics()).channels?.some(c => c.htlcUsable));
  btc("-generate", "1");
  await wallet.refresh();
  stage = "receive quote and issuance";
  const quote = await wallet.quoteReceive({ amountSats: 12_000, description: "Regtest receive" });
  const request = await wallet.receive(quote);
  assert.match(request.uri, /^bitcoin:bcrt1/);
  const paid = await primary.payInvoiceSafe(request.bolt11, 30_000, 100);
  assert.equal(paid.status, "COMPLETED");
  const settled = async (kind, hash) => (await wallet.snapshot()).activity.some(
    row => row.kind === kind && row.paymentHash === hash && row.status === "completed");
  await wait("12,000 sat SDK receive settled", () => settled("received", request.paymentHash));
  const invoice = primary.createInvoice(3000, "Regtest send", 300);
  const payment = { request: invoice.bolt11 };
  const review = await wait("Lightning review", async () => {
    try { return await wallet.prepareSend(payment); } catch (error) {
      if (!["NO_ROUTE", "INSUFFICIENT_FUNDS"].includes(error.code)) throw error;
    }
  });
  assert.equal(review.route, "lightning");
  assert.equal(review.amountSats, 3000);
  stage = "reviewed Lightning send";
  const result = await wallet.send(review);
  assert.equal(result.status, "completed");
  await wait("3,000 sat SDK send settled", () => settled("sent", invoice.paymentHash));
  await assert.rejects(wallet.prepareSend(payment), { code: "ALREADY_SUBMITTED" });
  console.log("PASS duplicate invoice held");

  stage = "reopening the saved vault";
  await app.close();
  app = openApp();
  const resumed = await app.resume();
  assert.equal(resumed.status, "opened");
  assert.equal(resumed.wallet.id, wallet.id);
  await wait("channel restored after SDK restart", async () =>
    (await resumed.wallet.diagnostics()).channels?.some(c => c.htlcUsable));
  const { activity } = await resumed.wallet.snapshot();
  for (const hash of [request.paymentHash, invoice.paymentHash]) {
    assert.ok(activity.some(row => row.paymentHash === hash && row.status === "completed"));
  }
  await assert.rejects(resumed.wallet.prepareSend(payment), { code: "ALREADY_SUBMITTED" });
  console.log("PASS history restored and duplicate invoice held after restart");

  stage = "Bitcoin address review";
  const recipient = btc("getnewaddress", "sdk-regtest", "bech32");
  assert.match(recipient, /^bcrt1/);
  const reviewBitcoin = await resumed.wallet.prepareSend({ request: recipient, amountSats: 2000 });
  assert.equal(reviewBitcoin.route, "bitcoin");
  assert.equal(reviewBitcoin.destination, recipient);
  assert.equal(reviewBitcoin.amountSats, 2000);
  stage = "Bitcoin splice submission";
  const splice = await resumed.wallet.send(reviewBitcoin);
  assert.equal(splice.status, "pending");
  const payout = async () => (await resumed.wallet.snapshot()).activity.find(
    row => row.kind === "sent" && row.address === recipient && row.amountSats === 2000 && row.txid);
  const { txid } = await wait("splice payment observed", payout);
  await wait("splice transaction in regtest mempool", () => JSON.parse(btc("getrawmempool")).includes(txid));
  btc("-generate", "1");
  const tx = JSON.parse(btc("gettransaction", txid));
  assert.ok(tx.confirmations >= 1);
  assert.ok(tx.details.some(d => d.address === recipient && d.category === "receive" && d.amount === 0.00002));
  // Let both wallets process the new block before closing the Electrum connections.
  const height = Number(btc("getblockcount"));
  await wait("both peers synchronized to the mined block", async () =>
    primary.getInfo().blockHeight === height && (await resumed.wallet.diagnostics()).blockHeight === height);
  await resumed.wallet.refresh();
  await wait("2,000 sat Bitcoin payment confirmed in SDK and recipient wallet", async () => {
    const row = await payout();
    return row?.status === "completed" && row.txid === txid;
  });
}

try {
  await run();
} catch (error) {
  console.error("FAIL", stage, error.code ?? "timeout or transport error");
  process.exitCode = 1;
} finally {
  try { await app?.close(); } catch { console.error("FAIL SDK shutdown"); process.exitCode = 1; }
  try { await primary?.gracefulShutdown(5000); } catch { console.error("FAIL primary shutdown"); process.exitCode = 1; }
}
