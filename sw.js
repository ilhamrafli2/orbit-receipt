// Orbit Receipt service worker — offline app shell only.
// Receipt status is NEVER cached: settlement truth comes from Horizon,
// and a stale "paid" would be a lie. API/Horizon/Friendbot/CoinGecko
// requests always go to the network; /api/ and docs are network-only; only the static shell is cached so
// the bill creator and a saved receipt link open offline. Shell entries
// are cached under their bare path — a receipt token in the query string
// is never written into Cache Storage.
const CACHE = "orbit-receipt-shell-v2.10.2";
const SHELL = ["./", "./index.html", "./core.js", "./app.js", "./manifest.webmanifest", "./icon.svg", "./icon-192.png"];
const SHELL_PATHS = new Set(SHELL.map((s) => new URL(s, self.location.href).pathname));
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return; // network only
  if (!SHELL_PATHS.has(url.pathname)) return; // API/docs/proof/token pages: network only
  const shellKey = url.origin + url.pathname; // query (receipt token) stripped
  e.respondWith(
    caches.match(shellKey).then((hit) => {
      const refresh = fetch(shellKey).then((res) => {
        if (res.ok) caches.open(CACHE).then((c) => c.put(shellKey, res.clone()));
        return res;
      }).catch(() => hit);
      return hit || refresh;
    })
  );
});

// Local reminders only: the page schedules them, this worker displays them.
// There is no push server and no PushManager subscription in this build.
self.addEventListener("message", (e) => {
  const d = e.data || {};
  if (d.type !== "SHOW_NOTIFICATION") return;
  e.waitUntil(self.registration.showNotification(d.title || "Orbit Receipt", {
    body: d.body || "", icon: "icon-192.png", badge: "icon-192.png",
    data: { url: d.url || "./" }, tag: d.tag || "orbit-reminder",
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  // Same-origin only: a notification must never open an external URL.
  let url = "./";
  try {
    const u = new URL((e.notification.data && e.notification.data.url) || "./", self.location.href);
    if (u.origin === self.location.origin) url = u.href;
  } catch (err) {}
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if ("focus" in c) { c.navigate(url); return c.focus(); }
    return clients.openWindow(url);
  }));
});
