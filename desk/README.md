# Orbit Receipt — Group Bill Settlement

One bill, every share exact, nobody overpays.

Orbit Receipt is a public settlement desk other websites can call. It splits a
group bill in integer minor units (1–64 people, optional weights,
largest-remainder exact), checks recorded payments without counting a
duplicate reference twice, and seals the receipt with a SHA-256 hash anyone
can recompute. Deterministic code decides every number; the desk works fully
with no key.

## Published files

- `agent-manifest.json` — site index: network name, front desk, actions.
- `orbit_receipt.network.json` — the resolved network definition (data only).
- `links.json` — peer bindings (empty by default; contact needs consent).
- `runtime.js` — browser runtime: validates the network, bounds delegation
  steps, fails closed, loads a peer definition only after visitor consent.
- `core.js` — exact split, settlement check, receipt hash. No dependencies.
- `index.html` — chat interface, workbench, optional model settings.

## Run locally

```sh
python3 -m http.server 8080
node test.mjs
```

## Privacy

Nothing leaves the browser for a split or a settlement check. Optional model
settings are stored only in the visitor's browser, can be deleted on the page,
and a key is sent only to the router the visitor picks — never to a peer
website. Peer definitions are treated as untrusted data; peer code is never
executed.

StamfordZkc · MIT
