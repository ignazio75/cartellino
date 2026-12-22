/* Service worker: tiene l'app in memoria sul dispositivo per usarla anche offline.
   Quando pubblichi una nuova versione dei file, aumenta il numero in VERSIONE. */
const VERSIONE = "cartellino-v48";
const FILE = ["./", "index.html", "app.js", "engine.js", "sap.js", "defaults.js", "xlsimport.js", "simr.js", "config.js", "manifest.webmanifest", "lib/pdf.min.js", "lib/pdf.worker.min.js", "lib/xlsx.full.min.js", "icone/icona-192.png", "icone/icona-512.png", "icone/icona-maskable-512.png", "icone/icona-180.png"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(VERSIONE).then((c) => c.addAll(FILE)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n !== VERSIONE).map((n) => caches.delete(n)))).then(() => self.clients.claim())); });
/* prima la rete (così gli aggiornamenti arrivano subito), poi la copia salvata se sei offline */
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  const copia = () => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("index.html"));
  /* solo le risposte valide aggiornano la copia; se il sito non risponde o non esiste più (404) si usa la copia salvata */
  e.respondWith(fetch(e.request).then((r) => {
    if (!r.ok) return copia().then((c) => c || r);
    const c = r.clone(); caches.open(VERSIONE).then((k) => k.put(e.request, c)); return r;
  }).catch(copia));
});
