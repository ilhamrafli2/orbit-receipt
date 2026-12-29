// Orbit Receipt core: exact minor-unit split + settlement checks. No dependencies.
export function splitExact(totalMinor, people) {
  if (!Number.isSafeInteger(totalMinor) || totalMinor < 0) throw new Error("total must be a non-negative integer of minor units");
  if (!Array.isArray(people) || people.length < 1 || people.length > 64) throw new Error("people must be 1..64");
  const weights = people.map(p => {
    const w = p.weight ?? 1;
    if (!(typeof w === "number" && w > 0 && Number.isFinite(w))) throw new Error("weight must be positive");
    return w;
  });
  const sumW = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map(w => (totalMinor * w) / sumW);
  const base = raw.map(Math.floor);
  let rest = totalMinor - base.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - base[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; rest > 0; k++, rest--) base[order[k % order.length][1]]++;
  return people.map((p, i) => ({ name: String(p.name || `Person ${i + 1}`), shareMinor: base[i] }));
}
export function settlementStatus(shares, payments) {
  // payments: [{name, amountMinor, ref}] — duplicate refs counted once.
  const seen = new Set(); const paid = new Map();
  for (const pay of payments || []) {
    if (!pay || !Number.isSafeInteger(pay.amountMinor) || pay.amountMinor < 0) throw new Error("payment amount must be a non-negative integer");
    const ref = String(pay.ref || "");
    if (ref && seen.has(ref)) continue;
    if (ref) seen.add(ref);
    paid.set(pay.name, (paid.get(pay.name) || 0) + pay.amountMinor);
  }
  const rows = shares.map(s => {
    const got = paid.get(s.name) || 0;
    const state = got === 0 ? "unpaid" : got < s.shareMinor ? "partial" : got === s.shareMinor ? "paid" : "overpaid";
    return { name: s.name, shareMinor: s.shareMinor, paidMinor: got, remainingMinor: Math.max(0, s.shareMinor - got), state };
  });
  const totalShare = rows.reduce((a, r) => a + r.shareMinor, 0);
  const totalPaid = rows.reduce((a, r) => a + r.paidMinor, 0);
  return { rows, totalShare, totalPaid, settled: rows.every(r => r.state === "paid" || r.state === "overpaid") };
}
export function canonicalReceipt(title, shares) {
  return JSON.stringify({ title: String(title || "Group receipt"), shares: shares.map(s => [s.name, s.shareMinor]) });
}
export async function receiptHash(title, shares) {
  const data = new TextEncoder().encode(canonicalReceipt(title, shares));
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", data);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  }
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(data).digest("hex");
}
export function fmt(minor, currency = "USD") {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100);
}
