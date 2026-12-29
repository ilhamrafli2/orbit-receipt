// Browser runtime: validates the published network, runs it with bounded steps.
// Deterministic-first: exact math never needs a key. Optional visitor key stays
// in this browser and is sent only to the router the visitor picks.
import { splitExact, settlementStatus, receiptHash, fmt } from "./core.js";

export function validateNetwork(net) {
  const errors = [];
  if (!net || !Array.isArray(net.tools) || net.tools.length < 2) errors.push("network needs at least two tools");
  const names = new Set();
  for (const t of net?.tools || []) {
    if (!t.name || names.has(t.name)) errors.push(`duplicate or missing name: ${t.name}`);
    names.add(t.name);
    if (!t.function?.description) errors.push(`${t.name}: missing description`);
  }
  const front = net?.metadata?.front_man;
  if (!front || !names.has(front)) errors.push("front_man must name a tool in the network");
  for (const t of net?.tools || []) for (const ref of t.tools || [])
    if (typeof ref === "string" && !ref.startsWith("http") && !ref.startsWith("website_") && !names.has(ref)) errors.push(`${t.name} references unknown ${ref}`);
  return errors;
}

export const actions = {
  split_bill: ({ totalMinor, people }) => splitExact(totalMinor, people),
  check_settlement: ({ shares, payments }) => settlementStatus(shares, payments),
  receipt_hash: ({ title, shares }) => receiptHash(title, shares),
};

export async function runRequest(text, state, maxSteps = 4) {
  // Bounded delegation: front desk -> one specialist -> answer. Fails closed.
  let steps = 0;
  const trace = [];
  const lower = String(text || "").toLowerCase();
  if (++steps > maxSteps) throw new Error("step budget exceeded");
  trace.push("receipt_desk");
  if (/(paid|pay|settle|remaining|owe)/.test(lower) && state.shares?.length) {
    trace.push("settlement_checker");
    const result = actions.check_settlement({ shares: state.shares, payments: state.payments || [] });
    const lines = result.rows.map(r => `${r.name}: ${r.state}, remaining ${fmt(r.remainingMinor, state.currency)}`);
    return { trace, answer: lines.join("\n") + `\nTotal paid ${fmt(result.totalPaid, state.currency)} of ${fmt(result.totalShare, state.currency)}.` };
  }
  const amount = lower.match(/(\d+(?:[.,]\d{1,2})?)/);
  const names = [...String(text).matchAll(/\b([A-Z][a-z]{1,20})\b/g)].map(m => m[1])
    .filter(n => !["Split", "The", "USD", "EUR"].includes(n));
  if (amount && names.length) {
    trace.push("split_calculator");
    const totalMinor = Math.round(parseFloat(amount[1].replace(",", ".")) * 100);
    const shares = actions.split_bill({ totalMinor, people: names.map(name => ({ name })) });
    const hash = await actions.receipt_hash({ title: state.title || "Group receipt", shares });
    state.shares = shares;
    return { trace, shares, hash, answer: shares.map(s => `${s.name}: ${fmt(s.shareMinor, state.currency)}`).join("\n") + `\nReceipt hash ${hash.slice(0, 16)}…` };
  }
  return { trace, answer: "Tell me a total and who shares it, for example: Split 84.50 between Ana, Ben and Cy. Or record payments in the workbench and ask who still owes." };
}

export async function loadPeerNetwork(url, askConsent) {
  // Consent first, exact-name match, fail closed. Peer code is never executed:
  // only its published JSON definition is read.
  const u = new URL(url);
  if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1")
    throw new Error("peer must be https");
  const approved = await askConsent(u.origin, url);
  if (!approved) throw new Error("visitor declined peer contact");
  const base = url.replace(/\/[^/]*$/, "/");
  const wanted = url.split("/").filter(Boolean).pop();
  const manifest = await (await fetch(base + "agent-manifest.json", { credentials: "omit" })).json();
  const entry = (manifest.networks || []).find(n => n.name === wanted);
  if (!entry) throw new Error(`no network named ${wanted} at that site`);
  const net = await (await fetch(new URL(entry.hocon, base), { credentials: "omit" })).json();
  const errors = validateNetwork(net);
  if (errors.length) throw new Error("peer network invalid: " + errors.join("; "));
  return net;
}

const shareItems = { type: "array", items: { type: "object", required: ["name", "shareMinor"],
  properties: { name: { type: "string" }, shareMinor: { type: "integer" } } } };
const fn = (name, description, required, properties) =>
  ({ type: "function", function: { name, description,
     parameters: { type: "object", required, properties } } });
export const actionSchemas = [
  fn("website_split_bill", "Split a total in minor units across named people, exact to the cent.",
     ["totalMinor", "people"], {
       totalMinor: { type: "integer", minimum: 0 },
       people: { type: "array", minItems: 1, maxItems: 64,
         items: { type: "object", required: ["name"], properties: {
           name: { type: "string" }, weight: { type: "number", exclusiveMinimum: 0 } } } } }),
  fn("website_check_settlement", "Check payments against shares; duplicate references counted once.",
     ["shares", "payments"], {
       shares: shareItems,
       payments: { type: "array", items: { type: "object", required: ["name", "amountMinor"],
         properties: { name: { type: "string" }, amountMinor: { type: "integer" },
                       ref: { type: "string" } } } } }),
  fn("website_receipt_hash", "SHA-256 hash binding a receipt title to its exact shares.",
     ["title", "shares"], { title: { type: "string" }, shares: shareItems }),
];

// Model path: the front desk instructions go to the visitor's chosen router;
// every number still comes from the deterministic actions above.
export async function runWithModel(text, settings, net, fetchFn = fetch) {
  const front = net.tools.find(t => t.name === net.metadata.front_man);
  const base = String(settings.router || "https://api.otari.ai/api/v1").replace(/\/$/, "");
  const messages = [
    { role: "system", content: `${front.instructions}\nUse the website_* tools for every amount. Never invent a number.` },
    { role: "user", content: String(text || "") },
  ];
  const trace = [front.name];
  for (let step = 0; step < 4; step++) {
    const res = await fetchFn(base + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.key}` },
      body: JSON.stringify({ model: settings.model || "alibaba/qwen3.8-flash", messages, tools: actionSchemas, tool_choice: "auto" }),
    });
    if (!res.ok) throw new Error(`router answered ${res.status}`);
    const data = await res.json();
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error("router returned no message");
    if (!msg.tool_calls?.length) return { trace, answer: msg.content || "" };
    messages.push(msg);
    for (const call of msg.tool_calls) {
      const name = call.function.name.replace(/^website_/, "");
      trace.push(call.function.name);
      let result;
      try { result = await actions[name](JSON.parse(call.function.arguments || "{}")); }
      catch (e) { result = { error: e.message }; }
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  throw new Error("step budget exceeded");
}
