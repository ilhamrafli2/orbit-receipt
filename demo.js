// End-to-end testnet proof: friendbot-fund two fresh accounts, settle a
// split-bill request with a memo-hash payment, then verify it via Horizon.
// Secret keys live only in this process memory and are never written to disk.
const fs = require("fs");
const StellarSdk = require("@stellar/stellar-sdk");
const { memoFor } = require("./server");

const server = new StellarSdk.Horizon.Server("https://horizon-testnet.stellar.org");

async function fund(pub) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(pub)}`);
  if (!r.ok) throw new Error(`friendbot ${r.status} for ${pub}`);
}

(async () => {
  const payer = StellarSdk.Keypair.random();
  const payee = StellarSdk.Keypair.random();
  await fund(payer.publicKey());
  await fund(payee.publicKey());

  const requestId = "demo-split-dinner";
  const memoHash = memoFor(requestId);
  const account = await server.loadAccount(payer.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE, networkPassphrase: StellarSdk.Networks.TESTNET,
  })
    .addOperation(StellarSdk.Operation.payment({
      destination: payee.publicKey(), asset: StellarSdk.Asset.native(), amount: "2.5000000",
    }))
    .addMemo(StellarSdk.Memo.hash(Buffer.from(memoHash, "hex")))
    .setTimeout(120)
    .build();
  tx.sign(payer);
  const result = await server.submitTransaction(tx);

  const fetched = await server.transactions().transaction(result.hash).call();
  const proof = {
    network: "testnet",
    request: { id: requestId, title: "Split dinner (demo)", amountXLM: "2.5", memoHash },
    payer: payer.publicKey(),
    payee: payee.publicKey(),
    txHash: result.hash,
    ledger: result.ledger,
    successful: fetched.successful,
    explorer: `https://stellar.expert/explorer/testnet/tx/${result.hash}`,
    verifiedAt: new Date().toISOString(),
  };
  fs.writeFileSync(__dirname + "/proof.json", JSON.stringify(proof, null, 2) + "\n");
  console.log(JSON.stringify(proof, null, 2));
  if (!fetched.successful) process.exit(1);
})().catch((e) => {
  console.error("DEMO FAILED:", e.response?.data?.extras?.result_codes || e.message);
  process.exit(1);
});
