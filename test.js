// Smoke test: boots the server on an ephemeral port and checks the three
// endpoints, including live verification of the proof transaction.
const assert = require("assert");
const proof = require("./proof.json");
const { app } = require("./server");

(async () => {
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const home = await fetch(base + "/");
    assert.strictEqual(home.status, 200);
    const homeHtml = await home.text();
    assert.ok(homeHtml.includes("Create a request") && homeHtml.includes("Verify a receipt") && homeHtml.includes('name="viewport"'));
    console.log("GET / 200 with create+verify UI");

    const created = await fetch(base + "/requests", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Split dinner", amount: "2.5", destination: proof.payee }),
    });
    assert.strictEqual(created.status, 201);
    const reqBody = await created.json();
    assert.ok(reqBody.memoHash && reqBody.id); console.log("POST /requests 201", reqBody.id);

    const bad = await fetch(base + "/requests", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "x", amount: "1", destination: "not-a-key" }),
    });
    assert.strictEqual(bad.status, 400); console.log("POST /requests invalid destination 400");

    const verify = await fetch(`${base}/verify/${proof.txHash}`);
    assert.strictEqual(verify.status, 200);
    const v = await verify.json();
    assert.strictEqual(v.successful, true);
    assert.strictEqual(v.payments[0].amount, "2.5000000");
    assert.strictEqual(v.payments[0].to, proof.payee);
    assert.strictEqual(v.matchedRequest, null);
    assert.strictEqual(v.settled, false); // no matching request in this process
    console.log("GET /verify/:txHash 200 successful payment", v.payments[0].amount, "XLM");
    for (const amount of ["-5", "abc", "0", "1.12345678"]) {
      const badAmt = await fetch(base + "/requests", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "x", amount, destination: proof.payee }),
      });
      assert.strictEqual(badAmt.status, 400, "amount " + amount);
    }
    console.log("POST /requests invalid amounts 400 (4 cases)");
    console.log("ALL TESTS PASS (9/9)");
  } finally { srv.close(); }
})().catch((e) => { console.error("TEST FAILED:", e.message); process.exit(1); });
