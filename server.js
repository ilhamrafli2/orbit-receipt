// Orbit Receipt — split-bill payment requests settled & verified on Stellar.
// Zero dependencies beyond @stellar/stellar-sdk. Testnet by default.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const StellarSdk = require("@stellar/stellar-sdk");

const HORIZON = process.env.HORIZON_URL || "https://horizon-testnet.stellar.org";
const NETWORK = process.env.STELLAR_NETWORK === "public"
  ? StellarSdk.Networks.PUBLIC : StellarSdk.Networks.TESTNET;
const server = new StellarSdk.Horizon.Server(HORIZON);
const requests = new Map(); // id -> {title, amount, destination, memoHash, createdAt}
const EXPLORER_NET = process.env.STELLAR_NETWORK === "public" ? "public" : "testnet";
const HOME_HTML = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");

function memoFor(id) {
  return crypto.createHash("sha256").update("orbit-receipt:" + id).digest("hex").slice(0, 64);
}
function json(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj, null, 2));
}
function body(req) {
  return new Promise((resolve) => {
    let d = ""; req.on("data", (c) => { d += c; if (d.length > 16384) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(d || "{}")); } catch { resolve({}); } });
  });
}

const app = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(HOME_HTML);
    }
    if (req.method === "POST" && url.pathname === "/requests") {
      const { title, amount, destination } = await body(req);
      const amt = Number(amount);
      if (typeof title !== "string" || !title.trim() || title.trim().length > 120
        || !isFinite(amt) || amt <= 0 || !/^\d+(\.\d{1,7})?$/.test(String(amount).trim())
        || !StellarSdk.StrKey.isValidEd25519PublicKey(destination || ""))
        return json(res, 400, { error: "title (1-120 chars), a positive XLM amount (max 7 decimals) and a valid Stellar destination are required" });
      const id = crypto.randomBytes(6).toString("hex");
      const entry = { id, title: title.trim(), amount: String(amount).trim(), destination,
        memoHash: memoFor(id), createdAt: new Date().toISOString(), status: "open" };
      requests.set(id, entry);
      return json(res, 201, { ...entry,
        payHint: `Send ${amount} XLM to ${destination} with memo hash ${entry.memoHash}` });
    }
    const mReq = url.pathname.match(/^\/requests\/([a-f0-9]+)$/);
    if (req.method === "GET" && mReq) {
      const entry = requests.get(mReq[1]);
      return entry ? json(res, 200, entry) : json(res, 404, { error: "not found" });
    }
    const mTx = url.pathname.match(/^\/verify\/([a-f0-9]{64})$/);
    if (req.method === "GET" && mTx) {
      const tx = await server.transactions().transaction(mTx[1]).call();
      const ops = await server.operations().forTransaction(mTx[1]).call();
      const payments = ops.records.filter((o) => o.type === "payment")
        .map((o) => ({ from: o.from, to: o.to, amount: o.amount, asset: o.asset_type }));
      let matchedRequest = null, settled = false;
      for (const r of requests.values())
        if (tx.memo_type === "hash" && Buffer.from(tx.memo, "base64").toString("hex") === r.memoHash) {
          matchedRequest = r.id;
          // Memo alone is not settlement: amount and destination must match.
          settled = tx.successful && payments.some((p) => p.to === r.destination
            && p.asset === "native" && Number(p.amount) >= Number(r.amount));
        }
      return json(res, 200, { hash: tx.hash, successful: tx.successful, settled,
        // SDK shadows tx.ledger with a call-builder; the sequence is the
        // high 32 bits of the paging token.
        ledger: Number(BigInt(tx.paging_token) >> 32n),
        createdAt: tx.created_at, memoType: tx.memo_type,
        payments, matchedRequest,
        explorer: `https://stellar.expert/explorer/${EXPLORER_NET}/tx/${tx.hash}` });
    }
    return json(res, 404, { error: "not found" });
  } catch (e) {
    return json(res, 502, { error: String(e.message || e) });
  }
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`Orbit Receipt on http://localhost:${port} (${HORIZON})`));
}
module.exports = { app, memoFor, NETWORK, HORIZON };
