// End-to-end testnet proof for the stateless multi-payer receipt:
// a 10 XLM bill split equally across 4 people. Ana pays exactly (creating
// the destination account), Ben pays in two parts, Citra overpays, Dimas
// underpays by the same amount — then settlement is read back from Horizon
// using only the receipt link token. Secret keys live only in this process.
const fs = require("fs");
const StellarSdk = require("@stellar/stellar-sdk");
const { buildReceipt, receiptView, memosFor, scanStatus, core } = require("./server");

const server = new StellarSdk.Horizon.Server("https://horizon-testnet.stellar.org");
async function fund(pub) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(pub)}`);
  if (!r.ok) throw new Error(`friendbot ${r.status} for ${pub}`);
}
async function pay(payer, receipt, memoHex, amountXlm, createDest) {
  const account = await server.loadAccount(payer.publicKey());
  const op = createDest
    ? StellarSdk.Operation.createAccount({ destination: receipt.destination, startingBalance: amountXlm })
    : StellarSdk.Operation.payment({ destination: receipt.destination, asset: StellarSdk.Asset.native(), amount: amountXlm });
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE, networkPassphrase: StellarSdk.Networks.TESTNET,
  }).addOperation(op).addMemo(StellarSdk.Memo.hash(Buffer.from(memoHex, "hex"))).setTimeout(120).build();
  tx.sign(payer);
  const result = await server.submitTransaction(tx);
  return { txHash: result.hash, ledger: result.ledger, amountXlm,
    explorer: `https://stellar.expert/explorer/testnet/tx/${result.hash}` };
}

(async () => {
  const destination = StellarSdk.Keypair.random(); // intentionally unfunded
  const names = ["Ana", "Ben", "Citra", "Dimas"];
  const payers = names.map(() => StellarSdk.Keypair.random());
  for (const p of payers) await fund(p.publicKey());

  const receipt = buildReceipt({
    title: "Team dinner (demo)", totalXlm: "10",
    destination: destination.publicKey(),
    participants: names.map((name, i) => ({ name, address: payers[i].publicKey() })),
  });
  const view = receiptView(receipt, "");
  const { participantMemos } = memosFor(receipt);
  console.log("Receipt token:", view.token);
  console.log("Shares:", view.participants.map((p) => `${p.name} ${p.shareXlm} XLM`).join(", "));

  const payments = [];
  payments.push({ participant: "Ana", kind: "exact (creates destination)",
    ...await pay(payers[0], receipt, participantMemos[0], "2.5", true) });
  payments.push({ participant: "Ben", kind: "partial 1 of 2",
    ...await pay(payers[1], receipt, participantMemos[1], "1", false) });
  payments.push({ participant: "Ben", kind: "partial 2 of 2 (completes)",
    ...await pay(payers[1], receipt, participantMemos[1], "1.5", false) });
  payments.push({ participant: "Citra", kind: "overpaid by 0.5",
    ...await pay(payers[2], receipt, participantMemos[2], "3", false) });
  payments.push({ participant: "Dimas", kind: "underpaid by 0.5",
    ...await pay(payers[3], receipt, participantMemos[3], "2", false) });
  payments.forEach((p) => console.log(`${p.participant} ${p.kind}: ${p.amountXlm} XLM ledger ${p.ledger} ${p.txHash}`));

  const status = await scanStatus(receipt, participantMemos, 200);
  status.participants.forEach((p) =>
    console.log(`Status ${p.name}: ${p.status} paid ${p.paidXlm}/${p.dueXlm} XLM`));
  console.log(`Total ${status.totalPaidXlm}/${status.totalDueXlm} XLM settled=${status.settled} exact=${status.exact}`);

  const proof = {
    network: "testnet", generatedAt: new Date().toISOString(),
    receipt, token: view.token, sharePath: `/?r=${view.token}`,
    participantMemos, destination: receipt.destination,
    payers: names.map((name, i) => ({ name, address: payers[i].publicKey() })),
    payments, txHash: payments[0].txHash,
    status: { participants: status.participants, totalPaidXlm: status.totalPaidXlm,
      totalDueXlm: status.totalDueXlm, settled: status.settled, exact: status.exact,
      scannedTransactions: status.scannedTransactions },
    verify: "Open sharePath on the live demo, or GET /api/status?r=<token> on a fresh server — no stored state is needed.",
  };
  fs.writeFileSync(__dirname + "/proof.json", JSON.stringify(proof, null, 2) + "\n");
  console.log("Wrote proof.json");
  const expect = ["paid", "paid", "overpaid", "partial"];
  if (!status.participants.every((p, i) => p.status === expect[i]) || !status.settled || !status.exact)
    process.exit(1);
})().catch((e) => {
  console.error("DEMO FAILED:", e.response?.data?.extras?.result_codes || e.message);
  process.exit(1);
});
