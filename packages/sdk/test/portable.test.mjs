import test from "node:test";
import assert from "node:assert/strict";
import { createWalletApp, embedded } from "@beignet/sdk";
import { createPortableRuntime } from "@beignet/sdk/portable";

// This disposable volume deliberately cannot reach a server or process funds.
function disconnected() {
  const data = new Map();
  const volume = {
    write: (path, bytes) => data.set(path, new Uint8Array(bytes)),
    read: path => data.get(path)?.slice() ?? null,
    remove: path => data.delete(path),
    rename(from, to) { data.set(to, data.get(from)); data.delete(from); },
  };
  return embedded({
    openRuntime: () => createPortableRuntime({
      volume, databaseFactory() { throw Error("Disconnected"); },
      socketFactory() { throw Error("Offline"); },
      electrum: { host: "127.0.0.1", port: 60001, tls: false },
    }),
  });
}

const options = {
  name: "SDK test", trustPrimary: true,
  primaryUri: "028c6651b7759f24585df5864b4f1eaa2fc32acd17eecfef316199bf9a7606ba67@127.0.0.1:19846",
};

test("offline creation retains a recoverable identity and imports only the approved phrase", async t => {
  const app = createWalletApp({ adapter: disconnected(), network: "regtest" });
  t.after(() => app.close());
  assert.deepEqual(await app.list(), []);
  const wallet = await app.create(options);
  assert.equal(wallet.getState().phase, "offline");
  assert.equal(wallet.capabilities.directFunding, true);
  assert.equal(wallet.capabilities.earlyChannelFunding, false);
  assert.equal(wallet.backupPending, true);
  await assert.rejects(wallet.prepareSend({ request: "demo" }), { code: "STALE_WALLET" });
  await assert.rejects(wallet.recovery.reveal(async () => false, assert.fail), { code: "AUTH_REQUIRED" });
  let words;
  await wallet.recovery.reveal(async () => true, phrase => { words = phrase; });
  assert.ok(words.split(" ").length >= 12);
  assert.ok(!JSON.stringify([wallet, wallet.getState()]).includes(words));
  await wallet.recovery.acknowledgeBackup();
  await wallet.close();
  const reopened = await app.resume();
  assert.equal(reopened.wallet.id, wallet.id);
  assert.equal(reopened.wallet.backupPending, false);
  await app.close();

  const restore = createWalletApp({ adapter: disconnected(), network: "regtest" });
  t.after(() => restore.close());
  const input = { ...options, mnemonic: words };
  const restoring = restore.restore(input);
  // Clearing the UI after submit cannot change the imported identity.
  input.mnemonic = "";
  input.primaryUri = "";
  const imported = await restoring;
  assert.equal(imported.backupPending, false);
  await imported.recovery.reveal(async () => true, phrase => { assert.ok(phrase === words); });
  await imported.lock();
  assert.deepEqual(await restore.resume(), { status: "locked", id: imported.id });
});
