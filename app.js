{
"use strict";
const E = window.Engine, SAP = window.Sap, DEF = window.DEFAULTS;
const MESI = E.MESI, LS = "cartellino-presenze-v1";
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hm = E.hm, hhmm = E.hhmm;
const clone = (o) => JSON.parse(JSON.stringify(o));
const sgn = (x) => (x > 0 ? "+" : "") + hm(x);
/* orario scritto come 8:57, 08.57, 857 o 0857 → minuti; "" → null; non valido → NaN */
const toMin = (v) => {
  v = String(v || "").trim().replace(/[.,]/g, ":"); if (!v) return null;
  let h, m;
  if (v.includes(":")) [h, m] = v.split(":").map((x) => +x);
  else if (/^\d{3,4}$/.test(v)) { h = +v.slice(0, -2); m = +v.slice(-2); }
  else if (/^\d{1,2}$/.test(v)) { h = +v; m = 0; }
  else return NaN;
  return h >= 0 && h < 24 && m >= 0 && m < 60 ? h * 60 + m : NaN;
};
const dec = (x) => (x === null || x === undefined || x === "" ? "" : (Math.round(x * 100) / 100).toLocaleString("it-IT", { maximumFractionDigits: 2 }));

/* ---------------- dati ---------------- */
let store = { current: null, years: {} };
const anniSalvati = new Set();
let db = null, uid = null, saving = new Map(), dirty = new Set(), flushTimer = null, undo = null;

function newYear(anno, from) {
  const y = { anno, params: clone(DEF.params), codes: clone(DEF.codes), fest: clone(DEF.fest), monte: clone(DEF.monte), mesi: {} };
  for (let m = 1; m <= 12; m++) y.mesi[m] = { rientri: "Me", banca: null, giorni: {} };
  if (from) {
    y.params = clone(from.params); y.codes = clone(from.codes); y.fest = clone(from.fest);
    const Y = E.calcYear(from), MO = E.calcMonte(from, Y, 12);
    for (const [c, v] of Object.entries(from.monte)) y.monte[c] = { H: v.H, I: 0, S: null };
    y.monte.FAP = { H: Math.round(((MO.FER?.L || 0) + (MO.FAP?.L || 0)) * 100) / 100, I: 0, S: null };
    y.params.SaldoIniziale = Math.min(0, Y.months[11].sum.sal);
    y.params.BancaIniziale = 0;
    for (let m = 1; m <= 12; m++) y.mesi[m].rientri = from.mesi[12]?.rientri || "Me";
  }
  return y;
}
const cur = () => store.years[store.current];

function markDirty(key) {
  /* il primo salvataggio di un mese porta con sé anche le impostazioni dell'anno */
  const a = +key.slice(1, 5); if (key.length > 5 && !anniSalvati.has(a)) { anniSalvati.add(a); dirty.add("y" + a); }
  dirty.add(key); saveLocal(); clearTimeout(flushTimer); flushTimer = setTimeout(flush, 700); }
function markYear() { const y = cur(); if (y) y.mody = Date.now(); markDirty("y" + store.current); }
/* orari di modifica, per unire le copie di telefono e PC giorno per giorno */
function tocca(mm, d) { (mm.mod = mm.mod || {})[d] = Date.now(); }
function toccaMese(mm) { mm.modm = Date.now(); }
function markMonth(m) { markDirty("y" + store.current + "m" + String(m).padStart(2, "0")); }
function saveLocal() { try { localStorage.setItem(LS, JSON.stringify(store)); } catch (e) {} if (window.Drive) Drive.modificato(); }
function docFor(key) {
  const a = +key.slice(1, 5), y = store.years[a]; if (!y) return null;
  if (key.length > 5) { const m = +key.slice(6); return { anno: a, m, data: y.mesi[m] }; }
  const { mesi, ...rest } = y; return { anno: a, data: rest };
}
async function flush() {
  if (!db || !uid) return;
  for (const key of [...dirty]) {
    if (saving.get(key)) continue;
    dirty.delete(key);
    const d = docFor(key); if (!d) continue;
    saving.set(key, true);
    try { await db.doc(`data/users/${uid}/${key}`).set({ json: JSON.stringify(d.data), at: Date.now() }); }
    catch (e) { dirty.add(key); note("Non riesco a salvare online: i dati restano in questo browser. Riprovo tra poco.", true); setTimeout(flush, 5000); }
    saving.delete(key);
  }
  if (dirty.size) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, 700); }
  try { await db.doc(`data/users/${uid}/meta`).set({ json: JSON.stringify({ current: store.current, years: Object.keys(store.years) }) }); } catch (e) {}
}
function markAll() { for (const a of Object.keys(store.years)) { dirty.add("y" + a); for (let m = 1; m <= 12; m++) dirty.add("y" + a + "m" + String(m).padStart(2, "0")); } saveLocal(); flush(); }

async function load() {
  let local = null;
  try { local = JSON.parse(localStorage.getItem(LS) || "null"); } catch (e) {}
  db = window.claude ? await window.claude.use("db").catch(() => null) : null;
  const user = window.claude ? await window.claude.use("user").catch(() => null) : null;
  if (db && user) { try { uid = await user.id(); } catch (e) { uid = null; } }
  if (db && uid) {
    try {
      const snap = await Promise.race([db.collection(`data/users/${uid}`).get(), new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 10000))]);
      const years = {}, mancanti = new Set(); let meta = null;
      for (const doc of snap.docs) {
        const id = doc.id, v = JSON.parse(doc.data().json || "null");
        if (id === "meta") meta = v;
        else if (/^y\d{4}$/.test(id)) { const a = +id.slice(1); years[a] = Object.assign(years[a] || { mesi: {} }, v); }
        else if (/^y\d{4}m\d\d$/.test(id)) { const a = +id.slice(1, 5); years[a] = years[a] || { mesi: {} }; years[a].mesi[+id.slice(6)] = v; }
      }
      if (Object.keys(years).length) {
        for (const [a, y] of Object.entries(years)) {
          /* anno salvato senza impostazioni (regole, codici, monte ore): si completano con i valori predefiniti */
          const base = newYear(+a);
          for (const k of ["params", "codes", "fest", "monte"]) if (!y[k]) { y[k] = base[k]; mancanti.add(+a); }
          if (!y.anno) y.anno = +a;
          y.params = Object.assign({}, base.params, y.params);
          for (let m = 1; m <= 12; m++) y.mesi[m] = y.mesi[m] || { rientri: "Me", banca: null, giorni: {} };
        }
        store = { current: meta?.current && years[meta.current] ? +meta.current : +Object.keys(years).sort().pop(), years };
        for (const a of mancanti) dirty.add("y" + a);
      } else if (!snap.metadata?.fromCache && local && Object.keys(local.years || {}).length) {
        store = local; markAll();
      }
      $("#who").textContent = "· salvato nel tuo spazio privato";
    } catch (e) {
      if (local) store = local;
      note("Il salvataggio online non risponde: uso i dati salvati in questo browser.", true);
    }
  } else {
    if (local) store = local;
    $("#who").textContent = window.PWA ? "· dati solo su questo dispositivo" : "· salvato solo in questo browser";
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
  if (!store.current) { const a = new Date().getFullYear(); store.years[a] = newYear(a); store.current = a; store.nuovo = true; }
  route();
  if (dirty.size) flush();
  if (window.PWA && !store.nuovo) {
    let last = 0; try { last = +localStorage.getItem(LS + ":backup") || 0; } catch (e) {}
    if (Date.now() - last > 30 * 864e5) note("I dati sono salvati solo su questo dispositivo: ogni tanto salva una copia.", false, [["Salva copia", () => act("backup")]]);
  }
}

/* ---------------- messaggi e dialoghi ---------------- */
function note(t, err, actions) {
  const el = $("#msg"); el.hidden = !t; el.className = "msg" + (err ? " err" : ""); el.textContent = t || "";
  if (actions) for (const [lab, fn] of actions) { const b = document.createElement("button"); b.className = "btn"; b.style.marginLeft = "10px"; b.textContent = lab; b.onclick = fn; el.append(b); }
}
function dialog(html, buttons) {
  const d = $("#dlg"); $("#dlgBody").innerHTML = html; const f = $("#dlgFoot"); f.innerHTML = "";
  return new Promise((res) => {
    for (const [lab, val, pri] of buttons) { const b = document.createElement("button"); b.className = "btn" + (pri ? " pri" : ""); b.textContent = lab; b.onclick = () => { d.close(); res(val); }; f.append(b); }
    d.onclose = () => res(null); d.showModal();
  });
}

/* ---------------- navigazione ---------------- */
const slug = (m) => MESI[m - 1].toLowerCase();
function route() {
  const h = location.hash.slice(1);
  let v = "anno", m = 0;
  const i = MESI.findIndex((x) => x.toLowerCase() === h);
  if (i >= 0) { v = "mese"; m = i + 1; } else if (h === "monte-ore") v = "monte"; else if (h === "parametri") v = "param";
  else if (h === "trasferte" || h.startsWith("trasferte-")) { v = "trasf"; const j = MESI.findIndex((x) => "trasferte-" + x.toLowerCase() === h); const t = oggi(); m = j >= 0 ? j + 1 : VIEW.m || (cur().anno === t.y ? t.m : 1); }
  else if (!h) { const Y = E.calcYear(cur()), t = oggi(); if (store.nuovo && !Y.months.some((r) => r.sum.compilato)) v = "anno"; else if (cur().anno === t.y) { v = "mese"; m = t.m; } else if (Y.months.some((r) => r.sum.compilato)) { v = "mese"; m = Y.meseRif; } }
  render(v, m);
}
window.addEventListener("hashchange", route);
let VIEW = { v: "anno", m: 0 };

function renderTop(Y) {
  const sel = $("#anno"); const anni = Object.keys(store.years).map(Number).sort();
  const mn = anni[0], mx = anni[anni.length - 1];
  sel.innerHTML = `<option value="${mn - 1}">${mn - 1} – nuovo</option>` + anni.map((a) => `<option value="${a}"${a === store.current ? " selected" : ""}>${a}</option>`).join("") + `<option value="${mx + 1}">${mx + 1} – nuovo</option>`;
  const t = [["anno", "Anno", VIEW.v === "anno"]].concat(MESI.map((n, i) => [slug(i + 1), n.slice(0, 3), VIEW.v === "mese" && VIEW.m === i + 1, Y.months[i].sum.compilato]));
  $("#tabs").innerHTML = t.map(([h, l, on, done]) => `<a href="#${h}"${on ? ' aria-current="page"' : ""}${done ? ' class="done"' : ""}>${l}</a>`).join("") +
    `<span class="sep"></span><a href="#trasferte"${VIEW.v === "trasf" ? ' aria-current="page"' : ""}>Trasferte</a><a href="#monte-ore"${VIEW.v === "monte" ? ' aria-current="page"' : ""}>Monte ore</a><a href="#parametri"${VIEW.v === "param" ? ' aria-current="page"' : ""}>Parametri</a>`;
  const a = $("#tabs a[aria-current]"); if (a) a.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function render(v, m) {
  { const st0 = cur(); if (st0 && st0.params && +st0.params.TrasfDiaria === 38.81) { st0.params.TrasfDiaria = 42.04; markYear(); } if (st0 && st0.params && +st0.params.TrasfOraria === 1.24) { st0.params.TrasfOraria = null; markYear(); } }
  const sp = document.getElementById("stampa"); if (sp) sp.classList.remove("pronta"); document.body.classList.remove("printing");
  VIEW = { v, m };
  const st = cur(), Y = E.calcYear(st);
  renderTop(Y);
  const el = $("#view");
  if (store.nuovo && !Y.months.some((r) => r.sum.compilato) && v === "anno") { el.innerHTML = emptyView(); return; }
  if (v === "mese") el.innerHTML = monthView(st, Y, m);
  else if (v === "monte") el.innerHTML = monteView(st, Y);
  else if (v === "trasf") el.innerHTML = trasfView(st, Y, m);
  else if (v === "param") el.innerHTML = paramView(st);
  else el.innerHTML = yearView(st, Y);
  document.body.classList.toggle("u2", UI2()); if (UI2()) u2Nav(); else { const nv = document.getElementById("u2nav"); if (nv) nv.remove(); }
  if (v === "mese" && inDock()) {
    const t = oggi(), nd = E.daysInMonth(st.anno, m);
    if (pannello && (pannelloM !== m || pannello > nd)) pannello = 0;
    if (pannello) disegnaPannello(true); else chiudiDock();
    const tp = document.querySelector(".top"); if (tp) document.documentElement.style.setProperty("--toph", tp.offsetHeight + 12 + "px");
  } else if (pannello) { if (v === "mese") disegnaPannello(true); else { $("#dlg").close(); if (DOCK.matches) pannello = 0; } }
}

function emptyView() {
  return `<section class="empty"><h2>Controlla il tuo cartellino SAP</h2>
  <p>Carica il PDF del cartellino di un mese: l'app legge timbrature e giustificativi e calcola saldo, buoni pasto e monte ore con orario di 36 ore settimanali e rientro il mercoledì (modificabili in Parametri).</p>
  <p>Se usi già il file Excel del cartellino, puoi importarlo per ritrovare tutti i mesi compilati.</p>
  <p style="display:flex;gap:10px;flex-wrap:wrap"><label class="btn pri" for="pdf" style="display:inline-flex;align-items:center">Carica PDF SAP</label>
  <button class="btn" data-act="xlsx">Importa dal file Excel</button><a class="btn" href="#${slug(new Date().getMonth() + 1)}" style="display:inline-flex;align-items:center;text-decoration:none;color:inherit">Inserisci a mano</a></p>
  <p class="muted">${window.PWA ? "I dati restano solo su questo dispositivo, non vengono inviati a nessun server. Per portarli su un altro dispositivo usa «Altro… → Salva copia (backup)» e poi «Ripristina copia»." : "I dati restano nel tuo spazio privato: chi apre questa app vede solo i propri."}</p></section>`;
}

/* ---------------- vista mese ---------------- */
const GGR = ["Lu", "Ma", "Me", "Gi", "Ve"];
const parseRie = (v) => GGR.filter((g) => String(v || "").toLowerCase().includes(g.toLowerCase()));
/* selettore come il tasto "Giorni di rientro" dell'Excel: 1 o 2 rientri e i giorni */
function rientriPicker(key, val, forceTwo) {
  const g = parseRie(val), n = g.length >= 2 || forceTwo ? 2 : 1, g1 = g[0] || "Me", g2 = g[1] || "";
  const o = (list, v) => list.map((x) => `<option${x === v ? " selected" : ""}>${x}</option>`).join("");
  return `<span class="rie" data-rie="${key}"><select data-rp="n" aria-label="Numero di rientri">${`<option value="1"${n === 1 ? " selected" : ""}>1 rientro</option><option value="2"${n === 2 ? " selected" : ""}>2 rientri</option>`}</select>
    <select data-rp="g1" aria-label="Primo giorno di rientro">${o(GGR, g1)}</select>${n === 2 ? `<select data-rp="g2" aria-label="Secondo giorno di rientro">${g2 ? "" : '<option value="" selected>e…</option>'}${o(GGR.filter((x) => x !== g1), g2)}</select>` : ""}</span>`;
}
function readPicker(box) {
  const n = +box.querySelector('[data-rp="n"]').value, g1 = box.querySelector('[data-rp="g1"]').value;
  if (n === 1) return g1;
  const g2 = box.querySelector('[data-rp="g2"]')?.value;
  if (!g2 || g2 === g1) return null;
  return GGR.filter((x) => x === g1 || x === g2).join(", ");
}
const orarioRie = (st, v) => { const n = parseRie(v).length; return `${n} ${n === 1 ? "rientro" : "rientri"}: ${E.tm(st.params.DovutoMe)} nei giorni di rientro, ${E.tm(E.dovutoNoRientro(st.params, v))} negli altri`; };
const CAMPI = [["H", "E1"], ["I", "U1"], ["J", "E2"], ["K", "U2"], ["L", "E3"], ["M", "U3"], ["N", "E4"], ["O", "U4"]];

/* giorni "da controllare": evidenziati in giallo come le anomalie dell'Excel */
const INFO = (a) => /^[A-Z]{2,4} \d/.test(a) || /^(Pasto rimborsato|PNR \d|Pausa \d|Trasferta oltre)/.test(a);
const oggi = () => { const n = new Date(); return { y: n.getFullYear(), m: n.getMonth() + 1, d: n.getDate() }; };
function stato(st, m, r) {
  const t = oggi(), key = st.anno * 10000 + m * 100 + r.d, now = t.y * 10000 + t.m * 100 + t.d;
  const futuro = key > now, today = key === now;
  const note = r.anomalie.filter((a) => !(futuro || today) || a !== "Nessuna timbratura/giustificativo");
  const sapd = sapDiverso(st, m, r);
  if (sapd) { const s = sapDi(st, m, r.d); note.push(`⚠ Diverso da SAP: SAP ${sgn(s[0] + s[1])}, calcolo ${sgn(r.sg)}`); }
  const attn = !futuro && (sapd || note.some((a) => !INFO(a) && !(today && /Uscita \d mancante/.test(a))));
  const grave = note.some((a) => a.startsWith("⚠") || /mancante|Codice non/.test(a));
  const sv = sapDi(st, m, r.d);
  return { futuro, today, note, attn, grave, sapd, sap: sv ? sv[0] + sv[1] : null };
}
let soloAttn = false, extraOn = null;
function alertsOf(st, s, m) {
  const al = [];
  if (s.t15 > 0) al.push(["w", `${hm(s.t15)} ore lavorate senza pausa pranzo non accreditate (taglio alle ${E.tm(st.params.LimiteNoPausa)})`]);
  if (s.npsap > 0) al.push(["w", `${hm(s.npsap)} ore dopo le 15:00 contate qui ma non da SAP: da segnalare all'ufficio personale`]);
  if (s.oltre > 0) al.push(["w", `${hm(s.oltre)} ore dopo le ${E.tm(st.params.UscitaMax)} non accreditate (timbrature e giustificativi)`]);
  if (s.serCut > 0) al.push(["w", `${hm(s.serCut)} ore di uscita di servizio (SER) oltre ${E.tm(st.params.MaxBlocco)} continue non accreditate`]);
  if (s.adg > 0) al.push(["a", `Ore da giustificare (ADG): ${hm(s.adg)} – inserisci PNR o il giustificativo`]);
  if (s.prr > 0) al.push(["i", `PNR da recuperare entro ${m < 12 ? MESI[m].toLowerCase() : "gennaio"}: ${hm(s.prr)}`]);
  return al.map(([k, a]) => `<li class="${k}">${esc(a)}</li>`).join("");
}
/* "Timbra ora": scrive l'ora attuale nella prima casella vuota di oggi (E1, U1, E2, U2, E3…) */
const ORDINE = [["H", "entrata"], ["I", "uscita"], ["J", "rientro"], ["K", "uscita"], ["L", "rientro"], ["M", "uscita"], ["N", "rientro"], ["O", "uscita"]];
function timbraBtn(i) {
  const nx = ORDINE.find(([f]) => i[f] === undefined);
  return nx ? `<button class="btn timbra" data-act="timbra"><span aria-hidden="true">⏱</span> Timbra ${nx[1]} adesso</button>` : "";
}
async function timbraOra() {
  const t = oggi(), now = new Date(), min = now.getHours() * 60 + now.getMinutes();
  let y = store.years[t.y];
  if (!y) { await creaAnno(t.y); y = store.years[t.y]; if (!y) return; }
  const mm = y.mesi[t.m], g = (mm.giorni[t.d] = mm.giorni[t.d] || {});
  const nx = ORDINE.find(([f]) => g[f] === undefined);
  if (!nx) { note("Oggi sono già piene tutte e 4 le coppie di entrata/uscita.", true); return; }
  const last = ORDINE.slice().reverse().find(([f]) => g[f] !== undefined);
  if (last && g[last[0]] > min) { note(`L'ultima timbratura di oggi (${hhmm(g[last[0]])}) è dopo l'ora attuale: controlla gli orari.`, true); return; }
  g[nx[0]] = min; tocca(mm, t.d); store.current = t.y; store.nuovo = false;
  markDirty("y" + t.y + "m" + String(t.m).padStart(2, "0"));
  if (location.hash !== "#" + slug(t.m)) location.hash = slug(t.m); else render("mese", t.m);
  setTimeout(() => note(`Timbrata ${nx[1]} alle ${hhmm(min)}.`, false, [["Annulla", () => { delete g[nx[0]]; if (!Object.keys(g).length) delete mm.giorni[t.d]; markDirty("y" + t.y + "m" + String(t.m).padStart(2, "0")); note("Timbratura annullata."); route(); }]]), 0);
}
function oggiCard(st, mr, m) {
  const t = oggi(); if (t.y !== st.anno || t.m !== m) return "";
  const r = mr.days[t.d - 1], i = r.inp || {};
  const head = `<span class="lab">Oggi · ${r.ggNome} ${t.d} ${MESI[m - 1].toLowerCase()}${r.rie ? " · rientro" : ""}</span>`;
  if (r.dov === 0 && !(r.inp && Object.keys(r.inp).length)) return `<div class="today">${head}<span class="big">—</span><span class="note">Giornata non lavorativa${r.fest ? ": " + esc(r.fest) : ""}</span>${timbraBtn(i).replace('class="btn timbra"', 'class="btn timbra sec"').replace("adesso", "comunque")}</div>`;
  if (r.giust) return `<div class="today">${head}<span class="big">${esc(r.D)}</span><span class="note">Giornata giustificata</span></div>`;
  const uscito = r.inp && [i.O, i.M, i.K, i.I].find((x) => x !== undefined && x !== null);
  return `<div class="today">${head}
    ${timbraBtn(i)}
    <div class="ents"><label class="ent">Entrata <input class="tm" inputmode="numeric" maxlength="5" placeholder="--:--" data-d="${t.d}" data-f="H" value="${hhmm(i.H)}" aria-label="Entrata di oggi"></label>
    <label class="ent">Pausa <input class="tm" inputmode="numeric" maxlength="5" placeholder="--:--" data-d="${t.d}" data-f="I" value="${hhmm(i.I)}" aria-label="Uscita per la pausa pranzo"> – <input class="tm" inputmode="numeric" maxlength="5" placeholder="--:--" data-d="${t.d}" data-f="J" value="${hhmm(i.J)}" aria-label="Rientro dalla pausa pranzo"></label></div>
    <span class="sub">Uscita prevista</span><span class="big" id="kOggi">${r.uscitaPrevista !== null ? hhmm(r.uscitaPrevista) : "--:--"}</span>
    <span class="note" id="kOggiN">${r.uscitaPrevista === null ? (i.H === undefined ? "Scrivi l'orario di entrata" : "Oltre l'uscita massima: controlla gli orari") : `Dovuto ${hm(r.dov)}${i.I !== undefined && i.J !== undefined && i.J > i.I && i.I >= st.params.PausaDa ? ` · pausa ${hm(r.pausaShow ?? i.J - i.I)} conteggiata` : r.rie ? ` con pausa di ${E.tm(st.params.PausaMin)}` : ""}${uscito !== undefined && i.H !== undefined && r.sg && i.K !== undefined ? ` · saldo ${sgn(r.sg)}` : ""}`}</span></div>`;
}
/* saldo del mese calcolato fino al giorno prima di oggi (solo per il mese in corso) */
function saldoIeriHtml(st, mr, m) {
  const t = oggi();
  if (st.anno !== t.y || m !== t.m) return "";
  const s = mr.sum, v = mr.days.filter((r) => r.d < t.d).reduce((a, r) => a + (Number(r.ecc) || 0) - (Number(r.deb) || 0), 0) + (Number(s.prev) || 0);
  const etich = t.d === 1 ? `a fine ${MESI[(m + 10) % 12].toLowerCase()}` : `al ${t.d - 1} ${MESI[m - 1].toLowerCase()}`;
  return `Saldo ${etich} (giorno precedente): <b>${sgn(v)}</b>`;
}
/* ---------- trasferte e straordinari ---------- */
const eu = (x) => (Number(x) || 0).toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const haMIS = (g) => !!g && (g.D === "MIS" || (g.X || []).some((x) => x && x.D === "MIS"));
function trasfBlocco(st, d, i) {
  if (!haMIS(i)) return "";
  const ck = (f, l, v) => `<label class="chk"><input type="checkbox" data-d="${d}" data-f="${f}"${i[f] === true ? " checked" : ""}> ${l} <span class="muted">(${eu(v)})</span></label>`;
  const P = st.params, T = E.TRASF_DEF, pv = (k) => (P[k] === undefined || P[k] === "" ? T[k] : +P[k]);
  return `<div class="pblock trasf"><h3>Trasferta (MIS)</h3>
    <div class="trg"><label>Destinazione (opere SIMR in elenco o testo libero)<input data-d="${d}" data-f="Tdest" autocomplete="off" value="${esc(i.Tdest || "")}" placeholder="scrivi parte del nome: «villanovatulo», «pranu», «traversa»…"><div class="dsug" id="destSug" hidden></div></label>
    <label>Distanza (km)<input data-d="${d}" data-f="Tkm" inputmode="numeric" value="${i.Tkm ?? ""}" placeholder="km"></label></div>
    <p style="margin:6px 0 0;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button class="btn" data-act="calckm" title="Km stradali di sola andata dalla sede, sul percorso più breve">📍 Calcola km</button><span class="muted" id="kmInfo">${i.TkmInfo ? esc(i.TkmInfo) : ""}</span></p>
    <div class="trg"><label class="chk" style="flex-direction:row;align-items:center;color:var(--ink);font-size:14px"><input type="checkbox" data-d="${d}" data-f="P"${i.P ? " checked" : ""}> Pasto da rimborsare</label>
    <label>Importo pasto (€)<input data-d="${d}" data-f="Tpasto" inputmode="decimal" value="${i.Tpasto !== undefined ? String(i.Tpasto).replace(".", ",") : ""}" placeholder="es. 12,50"></label></div>
    <p class="muted" style="margin:6px 0">Oltre ${pv("TrasfKm")} km: diaria ${eu(pv("TrasfDiaria"))} · fino a ${pv("TrasfKm")} km: ${eu(E.orariaDi(st.params))}/ora (1/24 della diaria) · serve più di ${E.hm(pv("TrasfMinOre"))} ore dall'uscita al rientro · pasto rimborsato: −1/3.</p>
    ${ck("Tr", "Indennità di rischio", pv("IndRischio"))}${ck("Tc", "Indennità di campagna", pv("IndCampagna"))}${ck("Tg", "Indennità di guida", pv("IndGuida"))}
    <div id="trRes">${trasfRisultato(st, i)}</div></div>`;
}
function destinazioniTutte(st) {
  const usate = new Set();
  for (const mm of Object.values(st.mesi || {})) for (const g of Object.values(mm.giorni || {})) if (g && g.Tdest) usate.add(g.Tdest);
  return [...usate, ...(window.SIMR || []).filter((x) => !usate.has(x))];
}
function mostraSuggerimenti(inp) {
  const box = $("#destSug"); if (!box) return;
  const st = cur(), q = norm(inp.value);
  const parole = q.split(" ").filter(Boolean);
  const lista = destinazioniTutte(st).filter((x) => { const n = norm(x); return parole.every((p) => n.includes(p)); }).slice(0, 12);
  if (!lista.length || (lista.length === 1 && norm(lista[0]) === q)) { box.hidden = true; box.innerHTML = ""; return; }
  box.innerHTML = lista.map((x) => { const k = kmNoto(st, x); return `<button type="button" data-dest="${esc(x)}">${esc(x)}${k !== undefined ? ` <span class="muted">${k} km</span>` : ""}</button>`; }).join("");
  box.hidden = false;
}
document.addEventListener("input", (ev) => { const t = ev.target; if (t.dataset && t.dataset.f === "Tdest") mostraSuggerimenti(t); });
document.addEventListener("focusin", (ev) => { const t = ev.target; if (t.dataset && t.dataset.f === "Tdest") mostraSuggerimenti(t); });
document.addEventListener("mousedown", (ev) => {
  const b = ev.target.closest && ev.target.closest("#destSug button[data-dest]");
  if (b) { ev.preventDefault(); const inp = document.querySelector('#dlg input[data-f="Tdest"], #dock input[data-f="Tdest"]'); if (inp) { inp.value = b.dataset.dest; $("#destSug").hidden = true; inp.dispatchEvent(new Event("change", { bubbles: true })); } return; }
  if (!(ev.target.closest && ev.target.closest('#destSug, input[data-f="Tdest"]'))) { const bx = $("#destSug"); if (bx) bx.hidden = true; }
});
function simrDatalist(st) {
  const usate = new Set();
  for (const mm of Object.values(st.mesi || {})) for (const g of Object.values(mm.giorni || {})) if (g && g.Tdest) usate.add(g.Tdest);
  const tutte = [...usate, ...(window.SIMR || []).filter((x) => !usate.has(x))];
  return `<datalist id="simrList">${tutte.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>`;
}
const kmCache = (() => { try { return JSON.parse(localStorage.getItem("cartellino-km") || "{}"); } catch (e) { return {}; } })();
const sedeKm = (st) => ((st.params.SedePartenza || "").trim() || E.TRASF_DEF.SedePartenza);
const kmKey = (sede, dest) => (sede || "").trim().toLowerCase() + "|" + (dest || "").trim().toLowerCase();
const norm = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
function kmSIMR(st, dest) { const t = st.params.KmSIMR || {}; const n = norm(dest); for (const [k, v] of Object.entries(t)) if (norm(k) === n && v && v.km !== undefined && v.km !== null) return v.km; return undefined; }
function kmNoto(st, dest) {
  const s0 = kmSIMR(st, dest); if (s0 !== undefined) return s0;
  const k = kmCache[kmKey(sedeKm(st), dest)]; if (k !== undefined) return k;
  for (const mm of Object.values(st.mesi || {})) for (const g of Object.values(mm.giorni || {})) if (g && g.Tdest && g.Tkm !== undefined && g.Tdest.trim().toLowerCase() === (dest || "").trim().toLowerCase()) return g.Tkm;
  return undefined;
}
function trasfRisultato(st, i) {
  const t = E.trasfertaGiorno(st.params, i);
  if (!t) return "";
  if (!t.valida) return `<p class="trno">Durata ${E.hm(t.min)}: non supera ${E.hm(st.params.TrasfMinOre ?? E.TRASF_DEF.TrasfMinOre)} ore, nessuna trasferta.</p>`;
  return `<div class="trok"><div><span>Durata ${hhmm(t.dalle)}–${hhmm(t.alle)}${t.daTimbr ? " (da timbrature)" : " (dalle/alle MIS)"}</span><b>${E.hm(t.min)}</b></div><div><span>${t.tipo === "diaria" ? "Diaria" : `Oraria: ${t.ore} h × ${eu(E.orariaDi(st.params))}`}</span><b>${eu(t.base)}</b></div>
    ${t.rid ? `<div><span>Riduzione 1/3 (pasto rimborsato)</span><b>− ${eu(t.rid)}</b></div>` : ""}
    <div><span>Indennità</span><b>${eu(t.indTot)}</b></div><div><span>Totale trasferta${t.km === null ? " (km non indicati: calcolata come oraria)" : ""}</span><b>${eu(t.tot)}</b></div>
    ${t.pasto ? `<div><span>Rimborso pasto${t.pastoEur ? "" : " (scrivi l'importo)"}</span><b>${eu(t.pastoEur)}</b></div>` : ""}
    <div class="tt"><span>Totale da liquidare</span><b>${eu(t.totPasto)}</b></div></div>`;
}
/* ore.minuti -> ore decimali come in busta paga (12.31 = 12,52) */
const oreDec = (min) => (Math.round((Number(min) || 0) / 60 * 100) / 100).toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const bustaDi = (anno, m) => { const k = m + 2; return k > 12 ? `${MESI[k - 13].toLowerCase()} ${anno + 1}` : `${MESI[k - 1].toLowerCase()} ${anno}`; };
function bustaQuiHtml(st, Y, m) {
  if (m <= 2) return "";
  const c = E.calcCompensi(st, Y.months[m - 3], m - 2);
  if (!c.totale) return "";
  return `<p class="msg" style="margin:10px 0">Nella busta paga di ${MESI[m - 1].toLowerCase()} arrivano le trasferte di ${MESI[m - 3].toLowerCase()}: <b>${eu(c.totale)}</b>${c.pasto ? ` (indennità ${eu(c.tot)} + rimborso pasti ${eu(c.pasto)})` : ""}.</p>`;
}
const eur2 = (x) => Math.round(x * 100) / 100;
/* nel mese solo un rimando: il riquadro completo è nella sezione Trasferte del menu */
function trasfLink(st, mr, m) {
  const c = E.calcCompensi(st, mr, m); if (!c.trasf.length) return "";
  return `<p class="msg trlink"><a href="#trasferte-${slug(m)}"><b>${c.n} ${c.n === 1 ? "trasferta" : "trasferte"}</b> a ${MESI[m - 1].toLowerCase()} · totale ${eu(c.totale)}${c.daLiq > 0 ? ` · da liquidare ${eu(c.daLiq)}` : c.n ? " · ✓ liquidato" : ""} → apri Trasferte</a></p>`;
}
function trasfView(st, Y, m) {
  const tabs = MESI.map((nm, k) => { const c = E.calcCompensi(st, Y.months[k], k + 1); return `<a href="#trasferte-${nm.toLowerCase()}" class="tmese${k + 1 === m ? " on" : ""}"${k + 1 === m ? ' aria-current="true"' : ""}>${nm.slice(0, 3)}${c.n ? `<i>${c.n}</i>` : ""}</a>`; }).join("");
  const mr = Y.months[m - 1], box = compensiHtml(st, mr, m);
  return `<section class="sec"><h1 style="margin:0 0 10px">Trasferte ${st.anno}</h1><nav class="tmesi" aria-label="Mese">${tabs}</nav></section>
  <div id="compBox">${bustaQuiHtml(st, Y, m)}${box || `<section class="sec"><h2>Trasferte di ${MESI[m - 1].toLowerCase()}</h2><p class="muted">Nessuna trasferta. Per inserirla apri il giorno nel mese e scegli «Trasferta» (codice MIS).</p></section>`}</div>
  ${compAnnoHtml(st, Y)}`;
}
function compensiHtml(st, mr, m) {
  const c = E.calcCompensi(st, mr, m);
  if (!c.trasf.length) return "";
  const P = st.params;
  const calcolo = (t) => {
    if (!t.valida) return `<span class="muted">non è trasferta: durata non oltre ${E.hm(P.TrasfMinOre ?? E.TRASF_DEF.TrasfMinOre)} ore</span>`;
    const parti = [t.tipo === "diaria" ? `diaria ${eu(t.base)}` : `${t.ore} h × ${eu(E.orariaDi(P))}`];
    if (t.rid) parti.push(`− 1/3 ${eu(t.rid)}`);
    if (t.indTot) parti.push(`+ indennità ${eu(t.indTot)}`);
    if (t.pastoEur) parti.push(`+ pasto ${eu(t.pastoEur)}`); else if (t.pasto) parti.push('<span class="muted">+ pasto (importo?)</span>');
    return parti.join(" ");
  };
  const v = (x) => (x ? eu(x) : '<span class="muted">—</span>');
  const tipoM = (t) => !t.valida ? `<span class="muted">non è trasferta (≤ ${E.hm(P.TrasfMinOre ?? E.TRASF_DEF.TrasfMinOre)} ore)</span>`
    : `<small class="muted">${t.tipo === "diaria" ? "diaria" : `${t.ore} h × ${eu(E.orariaDi(P))}`}${t.rid ? " −1/3" : ""}</small>`;
  const ck = (t, k, val, extra) => !t.valida ? "" : !(val > 0) ? (extra || '<span class="muted">—</span>')
    : `<label class="vck${t.lq[k] ? " on" : ""}" title="Spunta quando trovi questa voce in busta paga"><input type="checkbox" data-d="${t.d}" data-f="Tl${k}"${t.lq[k] ? " checked" : ""}><span>${eu(val)}</span></label>${extra || ""}`;
  const righe = c.trasf.map((t) => `<tr class="${t.valida ? "" : "muted"}${t.liq ? " liq" : t.liqParz ? " liqp" : ""}"><td><button class="lnk" data-giorno="${t.d}">${t.d} ${t.gg || ""}</button></td>
    <td style="text-align:left">${esc(t.dest) || '<span class="muted">—</span>'}${t.km !== null ? ` <span class="muted">· ${t.km} km</span>` : ' <span class="muted">· km?</span>'}<br><small class="muted">${hhmm(t.dalle)}–${hhmm(t.alle)} (${E.hm(t.min)})</small></td>
    <td>${t.valida ? ck(t, "M", t.miss, `<br>${tipoM(t)}`) : tipoM(t)}</td><td>${ck(t, "C", t.eurC)}</td><td>${ck(t, "G", t.eurG)}</td><td>${ck(t, "R", t.eurR)}</td>
    <td>${t.pastoEur ? ck(t, "P", t.pastoEur) : t.pasto && t.valida ? '<span class="muted">importo?</span>' : '<span class="muted">—</span>'}</td>
    <td><b>${t.valida ? eu(t.totPasto) : ""}</b>${t.valida && t.daLiq > 0 && t.daLiq < t.totPasto ? `<br><small class="muted">mancano ${eu(t.daLiq)}</small>` : ""}</td>
    <td class="ckc">${t.valida ? `<input type="checkbox" data-d="${t.d}" data-f="Tliq" title="Spunta tutte le voci"${t.liq ? " checked" : ""}>${t.liqParz ? '<br><small class="muted">in parte</small>' : ""}` : ""}</td></tr>`).join("");
  const ok = c.trasf.filter((t) => t.valida), nonL = (k, f) => eur2(ok.filter((t) => !t.lq[k]).reduce((a, t) => a + (t[f] || 0), 0));
  const daLiq = c.daLiq;
  return `<section class="sec comp"><h2>Trasferte di ${MESI[m - 1].toLowerCase()}</h2>
  <p class="compsum"><span><b>${c.n}</b> ${c.n === 1 ? "trasferta" : "trasferte"}${c.n ? ` (${[c.nDiaria ? c.nDiaria + " a diaria" : "", c.nOraria ? c.nOraria + " orari" + (c.nOraria === 1 ? "a" : "e") : ""].filter(Boolean).join(", ")})` : ""}</span>
  <span>Totale <b>${eu(c.totale)}</b> <span class="muted">· busta paga di ${bustaDi(st.anno, m)}</span></span>
  ${c.n ? `<span>${daLiq <= 0 ? '<b class="ok">✓ tutto liquidato</b>' : `liquidati ${eu(c.liqTot)} · ancora da liquidare <b>${eu(daLiq)}</b>`}</span>` : ""}</p>
  <div class="scroll"><table class="t ctab"><thead><tr><th>Giorno</th><th style="text-align:left">Destinazione · uscita–rientro</th><th>Indennità di missione</th><th>Indennità di campagna</th><th>Indennità di guida</th><th>Indennità di rischio</th><th>Rimborso pasto</th><th>Totale</th><th title="Spunta quando la trovi in busta paga">Liquidata ✓</th></tr></thead><tbody>${righe}</tbody>
  <tfoot><tr><td colspan="2" style="text-align:right">Totale del mese</td><td><b>${eu(c.miss)}</b></td><td><b>${eu(c.eurC)}</b></td><td><b>${eu(c.eurG)}</b></td><td><b>${eu(c.eurR)}</b></td><td><b>${eu(c.pasto)}</b></td><td><b>${eu(c.totale)}</b></td><td class="ckc">${c.nLiq}/${c.n}</td></tr>
  ${daLiq > 0 ? `<tr class="dal"><td colspan="2" style="text-align:right">Ancora da liquidare</td><td>${eu(nonL("M", "miss"))}</td><td>${eu(nonL("C", "eurC"))}</td><td>${eu(nonL("G", "eurG"))}</td><td>${eu(nonL("R", "eurR"))}</td><td>${eu(nonL("P", "pastoEur"))}</td><td><b>${eu(daLiq)}</b></td><td></td></tr>` : ""}</tfoot></table></div>
  <p class="muted">Importi lordi da confrontare con le voci della busta paga di ${bustaDi(st.anno, m)} (indennità di missione, campagna, guida, rischio). Spunta ogni importo quando lo trovi in busta paga, anche in mesi diversi; l'ultima colonna spunta tutte le voci della trasferta. Clicca il giorno per modificare destinazione, km, pasto e indennità.</p></section>`;
}
/* straordinario del mese: ore.minuti e ore decimali come in busta paga (una sola riga, nel riquadro del saldo) */
function strLinea(st, s, m) {
  if (!(s.str > 0)) return "";
  return `Straordinario da liquidare <b>${hm(s.str)}</b> · in busta paga di ${bustaDi(st.anno, m)}: <b>${oreDec(s.str)}</b> ore decimali`;
}
function monthView(st, Y, m) {
  const mr = Y.months[m - 1], s = mr.sum, mm = st.mesi[m];
  const hasExtra = mr.days.some((r) => r.inp && ["L", "M", "N", "O"].some((f) => r.inp[f] !== undefined));
  const ext = extraOn === null ? hasExtra : extraOn;
  const st8 = mr.days.map((r) => stato(st, m, r)), nAttn = st8.filter((x) => x.attn).length, uso = usoCodici(st);
  const ex = ext ? CAMPI : CAMPI.slice(0, 4);
  return `
  <section class="hero">
    <div class="slab${s.sal < 0 ? " neg" : ""}"><span class="lab">Saldo di ${MESI[m - 1].toLowerCase()} ${st.anno}</span>
      <span class="big" id="kSal">${s.compilato ? sgn(s.sal) : "—"}</span>
      <span class="note" id="kNote">${noteSaldo(s, m)}</span>
      <span class="ieri" id="kIeri">${saldoIeriHtml(st, mr, m)}</span></div>
    ${oggiCard(st, mr, m)}
    ${UI2() ? `<div class="figs u2figs">
      <div class="strbp${s.incarico ? " azz" : ""}"><b id="kStr">${hm(s.str)}</b><span>straordinario (ore.minuti)${s.incarico ? ` · <span class="azzn">azzerato per incarico (erano ${hm(s.strAzz)})</span>` : ""}</span>${s.incarico ? "" : `<em>💶 in busta paga di ${bustaDi(st.anno, m)}:<br><strong id="kStrD">${oreDec(s.str)}</strong> ore decimali</em>`}<label class="inc"><input type="checkbox" id="incarico"${s.incarico ? " checked" : ""}> Incarico conferito nel mese: azzera lo straordinario</label></div>
      <div><b id="kPnr">${hm(s.prr)}</b><span>PNR da recuperare</span></div>
      <details class="u2altri"><summary>Altri dati del mese</summary><div class="figs">
      <div><b id="kDov">${hm(s.dov)}</b><span>ore dovute</span></div>
      <div><b id="kPre">${hm(s.prest)}</b><span>ore timbrate</span></div>
      <div><b id="kBuo">${s.buoni}</b><span>buoni pasto</span></div>
      <div><b id="kPrev">${s.prev ? hm(s.prev) : "0.00"}</b><span>saldo negativo mese prima</span></div>
      <div class="wide"><span>giorni di rientro</span>${rientriPicker("m" + m, mm.rientri)}</div>
      <div style="grid-column:1 / -1"><span>ore in banca ore (h:mm)</span><input id="banca" class="tm" inputmode="numeric" placeholder="0:00" value="${mm.banca ? E.tm(mm.banca) : ""}" aria-label="Ore da trasferire in banca ore"></div>
      </div></details>
    </div>` : `    <div class="figs">
      <div><b id="kDov">${hm(s.dov)}</b><span>ore dovute</span></div>
      <div><b id="kPre">${hm(s.prest)}</b><span>ore timbrate</span></div>
      <div><b id="kBuo">${s.buoni}</b><span>buoni pasto</span></div>
      <div><b id="kPrev">${s.prev ? hm(s.prev) : "0.00"}</b><span>saldo negativo mese prima</span></div>
      <div class="strbp${s.incarico ? " azz" : ""}"><b id="kStr">${hm(s.str)}</b><span>straordinario (ore.minuti)${s.incarico ? ` · <span class="azzn">azzerato per incarico (erano ${hm(s.strAzz)})</span>` : ""}</span>${s.incarico ? "" : `<em>💶 in busta paga di ${bustaDi(st.anno, m)}:<br><strong id="kStrD">${oreDec(s.str)}</strong> ore decimali</em>`}<label class="inc"><input type="checkbox" id="incarico"${s.incarico ? " checked" : ""}> Incarico conferito nel mese: azzera lo straordinario</label></div>
      <div><b id="kPnr">${hm(s.prr)}</b><span>PNR da recuperare</span></div>
      <div class="wide"><span>giorni di rientro</span>${rientriPicker("m" + m, mm.rientri)}</div>
      <div style="grid-column:1 / -1"><span>ore in banca ore (h:mm)</span><input id="banca" class="tm" inputmode="numeric" placeholder="0:00" value="${mm.banca ? E.tm(mm.banca) : ""}" aria-label="Ore da trasferire in banca ore"></div>
    </div>
    `}
  </section>
  <ul class="alerts" id="alerts">${alertsOf(st, s, m)}</ul>
  ${UI2() ? u2FixHtml(st, mr, m, st8) : ""}
  <div class="mgrid ${vistaPC() === "cal" ? "vcal" : "vtab"}"><aside class="side">${calHtml(st, mr, m, st8)}<section class="dock" id="dock" aria-label="Dettaglio del giorno selezionato"><div id="dockBody"></div></section></aside>
  <div class="mmain">
  <div class="bar2">
    <span class="vsw" role="group" aria-label="Vista del mese"><button data-act="vtab" aria-pressed="${vistaPC() !== "cal"}">▤ Tabella</button><button data-act="vcal" aria-pressed="${vistaPC() === "cal"}">▦ Calendario</button></span>
    ${oggi().y === st.anno && oggi().m === m ? '<button class="chip" data-act="vaioggi">Vai a oggi</button>' : ""}
    <button class="chip" data-act="piugiorni">Codice su più giorni…</button>
    <button class="chip${soloAttn ? " on" : ""}" data-act="soloattn" id="kAttn" ${nAttn ? "" : "disabled"}><i class="dot"></i>${nAttn ? `${nAttn} ${nAttn === 1 ? "giorno" : "giorni"} da controllare` : "Nessun giorno da controllare"}</button>
    <button class="chip desk${ext ? " on" : ""}" data-act="extra" aria-pressed="${ext}">${ext ? "Nascondi" : "Mostra"} entrate/uscite 3 e 4</button>
    <button class="chip del" data-act="clearmonth">Cancella il mese</button>
    <span class="leg"><i class="sw attn"></i>da controllare <i class="sw tod"></i>oggi <i class="sw off"></i>non lavorativo</span>
  </div>
  <div class="tw"><table class="days${soloAttn ? " solo" : ""}" id="days"><thead><tr>
    <th class="g">Giorno</th><th>Cod.</th><th class="dk">Dalle</th><th class="dk">Alle</th>
    ${ex.map(([, l], i) => `<th data-x="${l}"${i === 0 ? ' class="grp"' : ""}>${l}</th>`).join("")}
    <th class="grp pvh">Uscita<br>prevista</th><th>Saldo</th><th class="anh">Note</th><th class="dk">Dovuto</th><th class="dk">Timbr.</th><th class="dk">Pausa</th><th>Buono<br>pasto</th><th class="dk">Rimb.<br>pasto</th>
  </tr></thead><tbody>${mr.days.map((r, k) => dayRow(st, r, st8[k], ex, uso)).join("")}</tbody></table></div>
  <div class="cardsday${soloAttn ? " solo" : ""}" id="kds">${cardsHtml(st, mr, m, st8)}</div>
  <p class="legend dockhint">Clicca il numero di un giorno (nella tabella o nel calendario) per aprire la finestra del giorno, con il dettaglio, i giustificativi (anche più di uno nello stesso giorno) e come è calcolato il saldo.</p>
  <p class="legend">Dovuto ${E.tm(st.params.DovutoMe)} nei giorni di rientro (${esc(mm.rientri)}), ${E.tm(s.dovNR)} negli altri. Orari: scrivi 8:57 oppure 0857. "Cod." vuoto: se c'è un ritardo l'app mette ADG da sola. Per una trasferta (MIS) con pasto rimborsato spunta "Rimb. pasto".</p>
  </div></div>
  ${UI2() ? u2ConsHtml(st, Y, m) : ""}
  <div id="compBox">${bustaQuiHtml(st, Y, m)}${trasfLink(st, mr, m)}</div>
  ${weeksHtml(s)}`;
}
function noteSaldo(s, m) {
  if (!s.compilato) return "Mese non ancora compilato";
  if (s.sal < 0) return `Da recuperare: passa a ${m < 12 ? MESI[m].toLowerCase() : "gennaio"}`;
  if (s.banca > 0) return `${hm(s.banca)} in banca ore`;
  if (s.incarico && s.sal > 0) return "Straordinario azzerato: incarico nel mese";
  return s.sal > 0 ? "Straordinario da liquidare" : "In pareggio";
}
function rowClass(r, x) { return [r.dov === 0 ? "off" : "", x.attn ? "attn" : "", x.grave ? "grave" : "", x.today ? "tod" : "", x.futuro ? "fut" : ""].filter(Boolean).join(" "); }
function dayRow(st, r, x, ex, uso) {
  const i = r.inp || {};
  const t = (f) => `<input class="tm${i[f] !== undefined ? " v" : ""}" inputmode="numeric" maxlength="5" placeholder="--:--" data-d="${r.d}" data-f="${f}" value="${hhmm(i[f])}" aria-label="${f} giorno ${r.d}">`;
  const nasc = ex.length === 4 && ["L", "M", "N", "O"].some((f) => i[f] !== undefined);
  return `<tr id="r${r.d}" class="${rowClass(r, x)}"><td class="g"><b>${r.d}</b> ${r.ggNome}${r.rie && r.dov ? '<em title="giorno di rientro">R</em>' : ""}${nasc ? '<em class="x" title="ci sono entrate/uscite 3 e 4 nascoste">+E3</em>' : ""}${r.fest ? `<i>${esc(r.fest)}</i>` : ""}</td>
  <td><select data-d="${r.d}" data-f="D" aria-label="Codice giorno ${r.d}">${codiceOpzioni(st, i.D, r.Dauto ? "auto" : "—", uso)}</select><div class="auto" id="a${r.d}">${r.Dauto ? "ADG" : ""}</div>${xbHtml(r)}</td>
  <td class="dk">${t("F")}</td><td class="dk">${t("G")}</td>
  ${ex.map(([f], k) => `<td${k === 0 ? ' class="grp"' : ""}>${t(f)}</td>`).join("")}
  ${calcCells(r, x)}
  <td class="dk"><input type="checkbox" data-d="${r.d}" data-f="P"${i.P ? " checked" : ""} aria-label="Rimborso pasto giorno ${r.d}"></td></tr>`;
}
function xbHtml(r) {
  const X = (r.inp || {}).X || [];
  return `<button class="xb${X.length ? "" : " vuoto"}" id="x${r.d}" data-giorno="${r.d}" title="${esc(X.length ? X.map((x) => `${x.D || "?"} ${hhmm(x.F)}–${hhmm(x.G)}`).join(", ") : "Aggiungi un altro giustificativo")}">${X.length ? "+" + esc(X.map((x) => x.D || "?").join(" +")) : "+ giust."}</button>`;
}
function noteHtml(x) { return x.note.map((a) => `<span class="${INFO(a) ? "ni" : a.startsWith("⚠") || /mancante|Codice non/.test(a) ? "nw" : "na"}">${esc(a)}</span>`).join(""); }
function calcCells(r, x) {
  const pv = r.uscitaPrevista !== null ? hhmm(r.uscitaPrevista) : "";
  return `<td class="grp" id="c${r.d}f">${pv ? `<span class="pv">${pv}</span>` : ""}</td>
  <td id="c${r.d}d">${r.sg ? `<span class="sg ${r.sg < 0 ? "neg" : "pos"}">${sgn(r.sg)}</span>` : ""}${x && x.sap ? `<small class="sapm${x.sapd ? " ko" : ""}" title="Saldo SAP">SAP ${sgn(x.sap)}</small>` : ""}</td>
  <td class="an" id="c${r.d}g">${noteHtml(x)}</td>
  <td class="num dk" id="c${r.d}a">${r.dov ? hm(r.dov) : ""}</td><td class="num dk" id="c${r.d}c">${r.prest ? hm(r.prest) : ""}</td>
  <td class="num dk" id="c${r.d}b">${r.pausaShow !== null ? hm(r.pausaShow) : ""}</td>
  <td id="c${r.d}e">${r.buono ? '<span class="bu">✔</span>' : ""}</td>`;
}
function weeksHtml(s) {
  const w = Object.entries(s.settimane).filter(([, v]) => v.dov > 0 || v.prest > 0);
  return `<section class="sec"><h2>Settimane</h2><div class="scroll"><table class="t"><thead><tr><th>Settimana</th><th>Dovuto</th><th>Timbrato</th><th>Differenza</th></tr></thead><tbody>
  ${w.map(([k, v]) => `<tr><td>${v.da}–${v.a}</td><td>${hm(v.dov)}</td><td>${hm(v.prest)}</td><td class="${v.prest - v.dov < 0 ? "neg" : ""}">${sgn(v.prest - v.dov)}</td></tr>`).join("")}</tbody></table></div></section>`;
}
function refreshMonth() {
  if (VIEW.v === "trasf") { render("trasf", VIEW.m); return; }
  const st = cur(), Y = E.calcYear(st), m = VIEW.m, mr = Y.months[m - 1], s = mr.sum;
  let nAttn = 0;
  for (const r of mr.days) {
    const tr = $("#r" + r.d); if (!tr) continue;
    const x = stato(st, m, r); if (x.attn) nAttn++;
    tr.className = rowClass(r, x);
    const tmp = document.createElement("tbody"); tmp.innerHTML = `<tr>${calcCells(r, x)}</tr>`;
    for (const c of [...tmp.firstChild.children]) { const o = document.getElementById(c.id); o.className = c.className; o.innerHTML = c.innerHTML; }
    const a = $("#a" + r.d); if (a) a.textContent = r.Dauto ? "ADG" : "";
    const sel = tr.querySelector('select[data-f="D"] option[value=""]'); if (sel) sel.textContent = r.Dauto ? "auto" : "—";
    const ii = r.inp || {};
    tr.querySelectorAll("input.tm").forEach((el) => { if (el !== document.activeElement) el.value = hhmm(ii[el.dataset.f]); el.classList.toggle("v", !!el.value); });
    const sd = tr.querySelector('select[data-f="D"]'); if (sd && sd !== document.activeElement && sd.value !== (ii.D || "")) { const tmp2 = document.createElement("select"); tmp2.innerHTML = codiceOpzioni(st, ii.D, r.Dauto ? "auto" : "—"); sd.innerHTML = tmp2.innerHTML; sd.value = ii.D || ""; }
    const pc = tr.querySelector('input[data-f="P"]'); if (pc) pc.checked = !!ii.P;
    const xb = $("#x" + r.d); if (xb) { const tmp3 = document.createElement("div"); tmp3.innerHTML = xbHtml(r); xb.replaceWith(tmp3.firstElementChild); }
  }
  const ki = $("#kIeri"); if (ki) ki.innerHTML = saldoIeriHtml(st, mr, m);
  const cb = $("#compBox"); if (cb) cb.innerHTML = bustaQuiHtml(st, Y, m) + trasfLink(st, mr, m);
  $("#kSal").textContent = s.compilato ? sgn(s.sal) : "—"; $("#kSal").parentElement.classList.toggle("neg", s.sal < 0);
  $("#kNote").textContent = noteSaldo(s, m); $("#kDov").textContent = hm(s.dov); $("#kPre").textContent = hm(s.prest);
  $("#kBuo").textContent = s.buoni; $("#kPrev").textContent = s.prev ? hm(s.prev) : "0.00"; { const kl = $("#kStrL"); if (kl) kl.innerHTML = strLinea(st, s, m); const ks = $("#kStr"); if (ks) ks.textContent = hm(s.str); const kd = $("#kStrD"); if (kd) kd.textContent = oreDec(s.str); } $("#kPnr").textContent = hm(s.prr);
  const ka = $("#kAttn"); ka.disabled = !nAttn && !soloAttn; ka.innerHTML = `<i class="dot"></i>${nAttn ? `${nAttn} ${nAttn === 1 ? "giorno" : "giorni"} da controllare` : "Nessun giorno da controllare"}`;
  const oc = document.querySelector(".today"); if (oc) { const tmp = document.createElement("div"); tmp.innerHTML = oggiCard(st, mr, m); const nu = tmp.firstElementChild; const inp = oc.querySelector("input"); if (inp && document.activeElement === inp) { $("#kOggi").textContent = nu.querySelector("#kOggi").textContent; $("#kOggiN").textContent = nu.querySelector("#kOggiN").textContent; } else oc.replaceWith(nu); }
  $("#alerts").innerHTML = alertsOf(st, s, m);
  const st8 = mr.days.map((r) => stato(st, m, r));
  const cal = document.querySelector(".cal"); if (cal) { const tmp = document.createElement("div"); tmp.innerHTML = calHtml(st, mr, m, st8); cal.replaceWith(tmp.firstElementChild); }
  const kds = $("#kds"); if (kds) kds.innerHTML = cardsHtml(st, mr, m, st8);
  if (pannello) disegnaPannello(false);
  renderTop(Y);
}
document.addEventListener("change", (ev) => {
  const t = ev.target;
  if (t.dataset && t.dataset.ks) {
    const st = cur(), tab = (st.params.KmSIMR = st.params.KmSIMR || {}), v = String(t.value).trim().replace(",", ".");
    if (v === "") delete tab[t.dataset.ks];
    else if (Number.isNaN(+v) || +v < 0) { note("Km non validi: scrivi un numero, ad esempio 95.", true); t.value = tab[t.dataset.ks]?.km ?? ""; return; }
    else tab[t.dataset.ks] = { km: Math.round(+v), luogo: "inserita a mano" };
    markYear(); const c = t.closest("tr").lastElementChild; if (c) c.textContent = v === "" ? "" : "inserita a mano"; return;
  }
  if (t.dataset && t.dataset.d && (VIEW.v === "mese" || (VIEW.v === "trasf" && /^Tl(iq|[MCGRP])$/.test(t.dataset.f)))) {
    const st = cur(), mm = st.mesi[VIEW.m], d = +t.dataset.d, f = t.dataset.f;
    const tocCodici = /^(D|F|G|R\d+-\d+|X\d[DFG])$/.test(f);
    const primaG = mm.giorni[d] ? clone(mm.giorni[d]) : null, residPrima = tocCodici ? residuiMonte(st, [VIEW.m]) : null;
    const g = (mm.giorni[d] = mm.giorni[d] || {}); tocca(mm, d);
    const bloccaMonte = () => {
      if (!tocCodici) return false;
      const msg = superamentoMonte(residPrima, residuiMonte(st, [VIEW.m]));
      if (!msg) return false;
      if (primaG) mm.giorni[d] = primaG; else delete mm.giorni[d];
      markMonth(VIEW.m); refreshMonth(); if (pannello === d) disegnaPannello(true);
      note("Monte ore esaurito. " + msg, true);
      const dl = $("#dlg"); if (dl.open) { const w = document.createElement("div"); w.className = "msg err"; w.setAttribute("role", "alert"); w.textContent = "Monte ore esaurito. " + msg; $("#dlgBody").prepend(w); w.scrollIntoView({ block: "nearest" }); }
      return true;
    };
    if (f === "D") { if (t.value) g.D = t.value; else delete g.D; }
    else if (/^R\d+-\d+$/.test(f)) {
      const [a, b] = f.slice(1).split("-").map(Number);
      if (!assegnaGiust(g, a, b, t.value)) { t.value = ""; note("Al massimo 3 giustificativi per giorno: togline uno in «Giornata intera o altro orario».", true); return; }
      if (!Object.keys(g).length) delete mm.giorni[d];
      if (bloccaMonte()) return;
      markMonth(VIEW.m); store.nuovo = false; refreshMonth(); disegnaPannello(true); return;
    }
    else if (/^X\d[DFG]$/.test(f)) {
      const k = +f[1], c = f[2]; g.X = g.X || []; g.X[k] = g.X[k] || {};
      if (c === "D") { if (t.value) g.X[k].D = t.value; else delete g.X[k].D; }
      else { const v = toMin(t.value); if (Number.isNaN(v)) { t.value = hhmm(g.X[k][c]); note(`Orario non valido nel giorno ${d}: scrivi ad esempio 15:00 oppure 1500.`, true); return; } if (v === null) delete g.X[k][c]; else g.X[k][c] = v; t.value = hhmm(v); }
      g.X = g.X.filter((x) => x && Object.keys(x).length); if (!g.X.length) delete g.X;
      delete pannelloX[d];
    }
    else if (f === "P") { if (t.checked) g.P = true; else delete g.P; }
    else if (f === "Tr" || f === "Tc" || f === "Tg") { if (t.checked) g[f] = true; else delete g[f]; }
    else if (f === "Tliq") { ["TlM", "TlC", "TlG", "TlR", "TlP"].forEach((k) => delete g[k]); if (t.checked) g.Tliq = true; else delete g.Tliq; }
    else if (/^Tl[MCGRP]$/.test(f)) { if (g.Tliq) { delete g.Tliq; ["TlM", "TlC", "TlG", "TlR", "TlP"].forEach((k) => (g[k] = true)); } if (t.checked) g[f] = true; else delete g[f]; }
    else if (f === "Tkm") { const v = String(t.value).trim().replace(",", "."); if (v === "") delete g.Tkm; else if (Number.isNaN(+v) || +v < 0) { t.value = g.Tkm ?? ""; note("Distanza non valida: scrivi i km, ad esempio 95.", true); return; } else g.Tkm = Math.round(+v); delete g.TkmInfo; }
    else if (f === "Tpasto") { const v = String(t.value).trim().replace("€", "").replace(",", "."); if (v === "") delete g.Tpasto; else if (Number.isNaN(+v) || +v < 0) { t.value = g.Tpasto ?? ""; note("Importo del pasto non valido: scrivi ad esempio 12,50.", true); return; } else { g.Tpasto = Math.round(+v * 100) / 100; if (!g.P) { g.P = true; document.querySelectorAll(`[data-d="${d}"][data-f="P"]`).forEach((el) => (el.checked = true)); } } }
    else if (f === "Tdest") {
      const v = t.value.trim(); if (v) g.Tdest = v; else delete g.Tdest;
      const k = v ? kmNoto(st, v) : undefined;
      if (k !== undefined && (g.Tkm === undefined || g.TkmInfo)) { g.Tkm = k; g.TkmInfo = kmSIMR(st, v) !== undefined ? `${k} km, dalla tabella delle opere SIMR` : `${k} km, come l'ultima volta`; document.querySelectorAll(`[data-d="${d}"][data-f="Tkm"]`).forEach((el) => (el.value = k)); const ki = $("#kmInfo"); if (ki) ki.textContent = g.TkmInfo; }
    }
    else {
      const v = toMin(t.value);
      if (Number.isNaN(v)) { t.value = hhmm(g[f]); note(`Orario non valido nel giorno ${d}: scrivi ad esempio 8:57 oppure 0857.`, true); return; }
      if (v === null) delete g[f]; else g[f] = v; t.value = hhmm(v);
    }
    if (!Object.keys(g).length) delete mm.giorni[d];
    if (bloccaMonte()) return;
    document.querySelectorAll(`[data-d="${d}"][data-f="${f}"]`).forEach((el) => { if (el === t) return; if (el.type === "checkbox") el.checked = t.checked; else el.value = t.value; });
    if (inDock() && d === pannello && !$("#dock").contains(t) && /^(D|X)/.test(f)) { markMonth(VIEW.m); store.nuovo = false; refreshMonth(); disegnaPannello(true); return; }
    markMonth(VIEW.m); store.nuovo = false; refreshMonth();
    if (pannello === d && (f === "D" || /^X\dD$/.test(f)) && !!document.querySelector("#dlg .trasf") !== haMIS(g)) disegnaPannello(true);
    return;
  }
  const box = t.closest && t.closest("[data-rie]");
  if (box) {
    const key = box.dataset.rie, val = readPicker(box);
    if (val === null || key === "all-p") { const tmp = document.createElement("div"); tmp.innerHTML = rientriPicker(key, val || box.querySelector('[data-rp="g1"]').value, val === null); box.replaceWith(tmp.firstChild); return; }
    const st = cur();
    if (key === "all") { const from = +($("#rieDa")?.value || 1); for (let k = from; k <= 12; k++) { st.mesi[k].rientri = val; toccaMese(st.mesi[k]); markMonth(k); } render("anno", 0); note(`Giorni di rientro "${val}" applicati da ${MESI[from - 1].toLowerCase()} a dicembre ${st.anno}.`); return; }
    const m = +key.slice(1);
    if (VIEW.v !== "mese" || m === 12) { st.mesi[m].rientri = val; markMonth(m); render(VIEW.v, VIEW.m); return; }
    dialog(`<h2>Giorni di rientro: ${esc(val)}</h2><p>${esc(orarioRie(st, val))}.</p><p>Applicare solo a ${MESI[m - 1].toLowerCase()} o anche ai mesi successivi fino a dicembre?</p>`, [["Annulla", null], ["Solo questo mese", "one"], ["Da questo mese in poi", "all", true]]).then((r) => {
      if (r) for (let k = m; k <= (r === "all" ? 12 : m); k++) { st.mesi[k].rientri = val; toccaMese(st.mesi[k]); markMonth(k); }
      render("mese", m);
    });
    return;
  }
  if (t.id === "driveId" && window.Drive) { Drive.setClientId(t.value); note("ID client salvato. Ora tocca «Collega Google Drive»."); return; }
  if (t.id === "incarico") { const st = cur(), mm = st.mesi[VIEW.m]; if (t.checked) mm.incarico = true; else delete mm.incarico; toccaMese(mm); markMonth(VIEW.m); render("mese", VIEW.m); return; }
  if (t.id === "banca") { const st = cur(), v = toMin(t.value); if (Number.isNaN(v)) { note("Ore non valide: scrivi ad esempio 2:30.", true); return; } st.mesi[VIEW.m].banca = v; toccaMese(st.mesi[VIEW.m]); markMonth(VIEW.m); refreshMonth(); return; }
  if (t.id === "anno") {
    const a = +t.value;
    if (store.years[a]) { store.current = a; saveLocal(); flush(); route(); return; }
    t.value = store.current; creaAnno(a); return;
  }
  if (t.id === "monteMese") { render("monte", 0); return; }
  if (t.dataset && t.dataset.mo) { const st = cur(), [c, k] = t.dataset.mo.split("."); st.monte[c] = st.monte[c] || { H: null, I: 0, S: null }; const v = t.value.replace(",", "."); st.monte[c][k] = v === "" ? (k === "I" ? 0 : null) : +v; markYear(); render("monte", 0); return; }
  if (t.dataset && t.dataset.p) { const st = cur(), k = t.dataset.p, ty = t.dataset.t; st.params[k] = ty === "time" ? (Number.isNaN(toMin(t.value)) ? st.params[k] : toMin(t.value)) : ty === "num" ? +String(t.value).replace(",", ".") || 0 : t.value; markYear(); return; }
  if (t.dataset && t.dataset.fe) { const st = cur(), [i, k] = t.dataset.fe.split("."); st.fest[+i][k] = k === "nome" ? t.value.toUpperCase() : +t.value; st.fest = st.fest.filter((f) => f.nome || f.m); markYear(); return; }
  if (t.dataset && t.dataset.co) { const st = cur(), [i, k] = t.dataset.co.split("."); st.codes[+i][k] = k === "cod" ? t.value.toUpperCase().trim() : t.value; markYear(); return; }
});

/* inserimento rapido degli orari: 857 → 8:57 e 0857 → 08:57 mentre scrivi; Invio passa alla casella successiva */
function formatoMentreScrivi(el) {
  const raw = el.value, d = raw.replace(/\D/g, "").slice(0, 4);
  if (/[^\d:.,]/.test(raw) || d.length < 3) { if (/[.,]/.test(raw)) el.value = raw.replace(/[.,]/g, ":"); return; }
  const v = d.length === 3 ? d[0] + ":" + d.slice(1) : d.slice(0, 2) + ":" + d.slice(2);
  if (v !== raw) { el.value = v; try { el.setSelectionRange(v.length, v.length); } catch (e) {} }
}
document.addEventListener("input", (ev) => { const t = ev.target; if (t.matches && t.matches("input.tm") && ev.inputType !== "deleteContentBackward") formatoMentreScrivi(t); });
document.addEventListener("keydown", (ev) => {
  const t = ev.target;
  if (ev.key !== "Enter" || !t.matches || !t.matches("input.tm")) return;
  ev.preventDefault();
  const scope = t.closest("#dlg, #days, .today, .figs, .pgrid") || document;
  const all = [...scope.querySelectorAll("input.tm")].filter((x) => x.offsetParent !== null);
  let i = all.indexOf(t), nx = all[i + (ev.shiftKey ? -1 : 1)];
  /* dalle timbrature si va all'entrata del giorno lavorativo successivo, saltando Dalle/Alle e i giorni non lavorativi */
  if (!ev.shiftKey && t.closest("#days") && "HIJKLMNO".includes(t.dataset.f) && nx && !"HIJKLMNO".includes(nx.dataset.f)) {
    let tr = t.closest("tr").nextElementSibling;
    while (tr && (tr.classList.contains("off") || tr.offsetParent === null)) tr = tr.nextElementSibling;
    nx = tr ? tr.querySelector('input[data-f="H"]') : null;
  }
  if (nx) { nx.focus(); nx.select(); } else t.blur();
});

/* tema: chiaro (predefinito), scuro o automatico come il dispositivo */
const TEMI = { light: "☀︎ Chiaro", dark: "☾ Scuro", auto: "◐ Automatico" };
function applicaTema(t) {
  if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  const b = $("#tema"); if (b) b.textContent = TEMI[t];
  try { localStorage.setItem("cartellino-tema", t); } catch (e) {}
}
(() => { let t = "light"; try { t = localStorage.getItem("cartellino-tema") || "light"; } catch (e) {} applicaTema(t); })();
$("#tema").addEventListener("click", () => {
  let t = "light"; try { t = localStorage.getItem("cartellino-tema") || "light"; } catch (e) {}
  applicaTema(t === "light" ? "dark" : t === "dark" ? "auto" : "light");
});

/* ---------- codici con descrizione, i più usati in cima ---------- */
function usoCodici(st) {
  const n = {};
  for (const mm of Object.values(st.mesi)) for (const g of Object.values(mm.giorni)) if (g.D) n[g.D] = (n[g.D] || 0) + 1;
  return n;
}
function codiceOpzioni(st, sel, vuoto, uso) {
  uso = uso || usoCodici(st);
  const ord = st.codes.slice().sort((a, b) => a.cod.localeCompare(b.cod));
  const top = ord.filter((c) => uso[c.cod]).sort((a, b) => uso[b.cod] - uso[a.cod]).slice(0, 6);
  let fatto = false;
  const o = (c) => { const s = !fatto && c.cod === sel; if (s) fatto = true; return `<option value="${esc(c.cod)}"${s ? " selected" : ""}>${esc(c.cod)} – ${esc(c.des)}</option>`; };
  const unk = sel && !st.codes.some((c) => c.cod === sel) ? `<option selected>${esc(sel)}</option>` : "";
  return `<option value="">${vuoto}</option>${unk}${top.length ? `<optgroup label="Più usati">${top.map(o).join("")}</optgroup><optgroup label="Tutti i codici">` : ""}${ord.map(o).join("")}${top.length ? "</optgroup>" : ""}`;
}

/* ---------- saldo SAP letto dal PDF ---------- */
const sapDi = (st, m, d) => { const s = st.mesi[m].sap; return s && s[d] ? s[d] : null; };
const sapDiverso = (st, m, r) => { const s = sapDi(st, m, r.d); return s ? s[0] + s[1] !== r.sg : false; };

/* ---------- mini calendario ---------- */
function orariCal(r) {
  const i = r.inp || {}, e = i.H, u = ["O", "M", "K", "I"].map((f) => i[f]).find((v) => v !== undefined);
  const t = e !== undefined ? `${hhmm(e)}–${u !== undefined ? hhmm(u) : "…"}` : "";
  const g = [i.D && (r.tipo === "O" || r.tipo === "P") && i.F !== undefined ? i.D : "", ...(i.X || []).map((x) => x.D)].filter(Boolean).join(" ");
  return esc([t, g].filter(Boolean).join(" · "));
}
function calHtml(st, mr, m, st8) {
  const primo = E.weekday(st.anno, m, 1);
  const celle = [];
  for (let k = 1; k < primo; k++) celle.push('<span class="cv"></span>');
  mr.days.forEach((r, k) => {
    const x = st8[k], c = [];
    if (r.dov === 0) c.push("off"); else if (x.futuro) c.push("fut"); else if (x.attn) c.push("attn");
    else if (r.giust) c.push("giu"); else if (r.sg < 0) c.push("neg"); else if (r.sg > 0) c.push("pos"); else if (r.inp && Object.keys(r.inp).length) c.push("ok");
    if (x.today) c.push("tod");
    const sub = r.dov === 0 ? (r.fest ? "fest." : "") : r.giust || (r.D && !r.Dauto && r.tipo !== "O" && r.tipo !== "P") ? esc(r.D) : !x.futuro && (r.sg || (r.inp && Object.keys(r.inp).length)) ? sgn(r.sg) : "";
    celle.push(`<button class="cd ${c.join(" ")}" data-giorno="${r.d}" aria-label="${r.ggNome} ${r.d}${sub ? ", " + sub : ""}"><b>${r.d}</b><small>${sub}</small><span class="or">${orariCal(r)}</span></button>`);
  });
  return `<section class="cal" aria-label="Calendario del mese"><div class="ch">${["Lu", "Ma", "Me", "Gi", "Ve", "Sa", "Do"].map((g) => `<span>${g}</span>`).join("")}</div><div class="cg" id="calg">${celle.join("")}</div></section>`;
}

/* ---------- schede dei giorni (telefono) ---------- */
function cardsHtml(st, mr, m, st8) {
  return mr.days.map((r, k) => {
    const x = st8[k], i = r.inp || {};
    const coppie = [["H", "I"], ["J", "K"], ["L", "M"], ["N", "O"]].filter(([a, b]) => i[a] !== undefined || i[b] !== undefined).map(([a, b]) => `${hhmm(i[a]) || "--:--"}–${hhmm(i[b]) || "--:--"}`);
    const cod = (r.D ? `<span class="kc">${esc(r.D)}${i.F !== undefined ? ` ${hhmm(i.F)}–${hhmm(i.G)}` : ""}</span>` : "") + (i.X || []).map((x) => ` <span class="kc">${esc(x.D || "?")} ${hhmm(x.F)}–${hhmm(x.G)}</span>`).join("");
    const sap = sapDi(st, m, r.d), sapd = sapDiverso(st, m, r);
    if (r.dov === 0 && !coppie.length && !r.D) return `<button class="kd off${x.today ? " tod" : ""}" data-giorno="${r.d}" id="k${r.d}"><span class="kh"><b>${r.d}</b> ${r.ggNome}${r.fest ? ` · ${esc(r.fest)}` : ""}</span></button>`;
    return `<button class="kd ${rowClass(r, x)}" data-giorno="${r.d}" id="k${r.d}">
      <span class="kh"><b>${r.d}</b> ${r.ggNome}${r.rie && r.dov ? ' <em>R</em>' : ""} ${cod}<span class="sp"></span>${r.sg ? `<span class="sg ${r.sg < 0 ? "neg" : "pos"}">${sgn(r.sg)}</span>` : ""}${r.buono ? ' <span class="bu">✔</span>' : ""}</span>
      <span class="kt">${coppie.length ? coppie.join(" · ") : x.futuro ? "" : '<i>nessuna timbratura</i>'}${r.uscitaPrevista !== null ? ` <span class="pv">uscita ${hhmm(r.uscitaPrevista)}</span>` : ""}</span>
      ${x.note.length || sapd ? `<span class="kn">${noteHtml(x)}${sapd ? `<span class="nw">SAP ${sgn(sap[0] + sap[1])}</span>` : ""}</span>` : ""}</button>`;
  }).join("");
}

/* ---------- pannello del giorno ---------- */
let pannello = 0, pannelloM = 0;
const pannelloX = {};
let ultimoXdel = 0;
document.addEventListener("click", (ev) => { const b = ev.target.closest('[data-act="xdel"]'); if (b) ultimoXdel = +b.dataset.k || 0; }, true);
/* ---------- giustificativi proposti dalle timbrature ----------
   Per ogni ingresso in ritardo e ogni uscita/rientro durante l'orario il pannello mostra gli orari
   e un menu per scegliere il giustificativo: la scelta scrive il codice principale o un aggiuntivo. */
function intervalliTimbrature(st, r) {
  const i = r.inp || {}, P = st.params, out = [];
  if (r.dov === 0) return out;
  if (i.H !== undefined && i.H > P.IngressoMax) out.push({ a: P.IngressoMax, b: i.H, tipo: "rit", label: `Ingresso alle ${hhmm(i.H)}` });
  [["I", "J"], ["K", "L"], ["M", "N"]].forEach(([u, e]) => {
    if (i[u] === undefined || i[e] === undefined || i[e] <= i[u]) return;
    const pausa = r.up === i[u] && r.rp === i[e];
    out.push({ a: i[u], b: i[e], tipo: pausa ? "pausa" : "usc", label: pausa ? "Pausa pranzo" : `Uscita e rientro` });
  });
  /* uscita anticipata: l'ultima timbratura è un'uscita prima della fine dell'orario dovuto */
  const ord = ["H", "I", "J", "K", "L", "M", "N", "O"].filter((f) => i[f] !== undefined), ult = ord[ord.length - 1];
  if (ult && "IKMO".includes(ult) && r.uscitaPrevista !== null && r.uscitaPrevista !== undefined && r.uscitaPrevista > i[ult] + 1)
    out.push({ a: i[ult], b: r.uscitaPrevista, tipo: "ant", label: "Uscita anticipata (fino all'orario dovuto)" });
  return out;
}
const copre = (j, a, b) => j && j.D && j.F !== undefined && j.G !== undefined && j.F <= a + 1 && j.G >= b - 1 && j.G - j.F <= b - a + 120;
function giustDi(i, a, b) { if (copre({ D: i.D, F: i.F, G: i.G }, a, b)) return i.D; const x = (i.X || []).find((x) => copre(x, a, b)); return x ? x.D : ""; }
function manualeAperto(st, r) {
  const i = r.inp || {}, iv = intervalliTimbrature(st, r);
  const libero = (j) => j.D && !iv.some((v) => copre(j, v.a, v.b));
  return !iv.length || (i.D && (i.F === undefined || libero({ D: i.D, F: i.F, G: i.G }))) || (i.X || []).some(libero) || !!pannelloX[r.d];
}
function giustAuto(st, r) {
  const iv = intervalliTimbrature(st, r), i = r.inp || {};
  if (!iv.length) return `<p class="muted gnone">${r.dov ? "Nessuna uscita durante l'orario da giustificare." : "Giornata non lavorativa."}</p>`;
  const ore = st.codes.filter((c) => ["O", "GO", "P", "A"].includes(c.tipo)).sort((a, b) => a.cod.localeCompare(b.cod));
  return iv.map((v) => {
    const sel = giustDi(i, v.a, v.b);
    const vuoto = v.tipo === "pausa" ? "Pausa pranzo (nessun codice)" : v.tipo === "rit" || v.tipo === "ant" ? "— da giustificare —" : "— nessuno —";
    const opz = `<option value="">${vuoto}</option>` + ore.map((c) => `<option value="${esc(c.cod)}"${c.cod === sel ? " selected" : ""}>${esc(c.cod)} – ${esc(c.des)}</option>`).join("");
    return `<div class="ga${v.tipo === "pausa" ? " p" : ""}"><span class="gt"><b>${hhmm(v.a)}–${hhmm(v.b)}</b><small>${esc(v.label)} · ${hm(v.b - v.a)}</small></span>
      <select data-d="${r.d}" data-f="R${v.a}-${v.b}" aria-label="Giustificativo ${hhmm(v.a)}–${hhmm(v.b)}">${opz}</select></div>`;
  }).join("");
}
function assegnaGiust(g, a, b, cod) {
  if (copre({ D: g.D, F: g.F, G: g.G }, a, b)) { delete g.D; delete g.F; delete g.G; }
  if (g.X) { g.X = g.X.filter((x) => !copre(x, a, b)); if (!g.X.length) delete g.X; }
  if (!cod) return true;
  if (!g.D) { g.D = cod; g.F = a; g.G = b; return true; }
  if ((g.X || []).length >= 2) return false;
  (g.X = g.X || []).push({ D: cod, F: a, G: b });
  /* il PNR/ADG del ritardo va come principale, come in SAP */
  if ((cod === "PNR" || cod === "ADG") && a <= cur().params.IngressoMax && g.D !== "PNR" && g.D !== "ADG" && g.F !== undefined) {
    const k = g.X.length - 1, vecchio = { D: g.D, F: g.F, G: g.G }; g.D = cod; g.F = a; g.G = b; g.X[k] = vecchio;
  }
  return true;
}
/* riga di un giustificativo aggiuntivo (a ore): codice + dalle/alle + rimuovi */
function giustX(st, d, k, x) {
  const ore = st.codes.filter((c) => ["O", "GO", "P", "A"].includes(c.tipo));
  const opz = `<option value="">scegli…</option>` + ore.map((c) => `<option value="${esc(c.cod)}"${x.D === c.cod ? " selected" : ""}>${esc(c.cod)} – ${esc(c.des)}</option>`).join("");
  const tt = (c, l) => `<label class="pf"><span>${l}</span><input class="tm${x[c] !== undefined ? " v" : ""}" inputmode="numeric" maxlength="5" placeholder="--:--" data-d="${d}" data-f="X${k}${c}" value="${hhmm(x[c])}" aria-label="${l} giustificativo ${k + 2} giorno ${d}"></label>`;
  return `<div class="gx"><label class="pf w"><span>Giustificativo ${k + 2}</span><select data-d="${d}" data-f="X${k}D" aria-label="Codice giustificativo ${k + 2} giorno ${d}">${opz}</select></label>
    <div class="pts">${tt("F", "Dalle")}${tt("G", "Alle")}</div><button class="lnk del" data-act="xdel" data-k="${k}" aria-label="Rimuovi giustificativo ${k + 2}">Rimuovi</button></div>`;
}
/* PC (schermo largo): il dettaglio del giorno sta fisso a destra della tabella invece che in una finestra */
const DOCK = matchMedia("(min-width: 1200px)");
const inDock = () => false; /* su PC il giorno si apre nella finestra al centro, come sul telefono */
function segnaSel() {
  document.querySelectorAll("#days tr.sel, .cal .cd.sel").forEach((e) => e.classList.remove("sel"));
  if (!inDock() || !pannello) return;
  const tr = $("#r" + pannello); if (tr) tr.classList.add("sel");
  const c = document.querySelector(`.cal [data-giorno="${pannello}"]`); if (c) c.classList.add("sel");
}
function vistaPC() { try { return localStorage.getItem("cartellino-vista") || "tab"; } catch (e) { return "tab"; } }
const ripristino = {};
const CAMPI_T = ["H", "I", "J", "K", "L", "M", "N", "O"];
function bottoneCanc(d, cls, lungo) {
  const g = (cur().mesi[VIEW.m] || { giorni: {} }).giorni[d] || {}, k = store.current + "-" + VIEW.m + "-" + d;
  if (ripristino[k] && !Object.keys(g).some((f) => f !== "mod")) return `<button class="btn ${cls} ripr" data-act="gripr" title="Rimette timbrature e giustificativi cancellati">↩ Ripristina giorno</button>`;
  return `<button class="btn ${cls}" data-act="gcanc" title="Cancella timbrature e giustificativi di questo giorno">🗑 Cancella ${lungo ? "timbrature e giustificativi" : "giorno"}</button>`;
}
function ripristinaTimbrature(d) {
  const st = cur(), m = VIEW.m, k = store.current + "-" + m + "-" + d, prima = ripristino[k];
  if (!prima) return;
  const mm = st.mesi[m];
  mm.giorni[d] = Object.assign(mm.giorni[d] || {}, clone(prima));
  delete ripristino[k]; tocca(mm, d); markMonth(m);
  refreshMonth(); disegnaPannello(true); note("Giorno ripristinato.");
}
function cancellaTimbrature(d) {
  const st = cur(), m = VIEW.m, mm = st.mesi[m], g = mm && mm.giorni[d];
  if (!d || !g || !Object.keys(g).length) { note("In questo giorno non c'è niente da cancellare."); return; }
  const prima = clone(g);
  ripristino[store.current + "-" + m + "-" + d] = prima;
  delete mm.giorni[d]; delete pannelloX[d];
  tocca(mm, d); markMonth(m); store.nuovo = false;
  refreshMonth(); disegnaPannello(true);
  note(`Timbrature e giustificativi del ${d} ${MESI[m - 1].toLowerCase()} cancellati.`, false, [["Annulla", () => { if (VIEW.m === m) ripristinaTimbrature(d); }]]);
}
function chiudiDock() {
  pannello = 0; const g = document.querySelector(".mgrid"); if (g) g.classList.remove("aperto");
  const b = $("#dockBody"); if (b) b.innerHTML = ""; segnaSel();
}
function apriGiorno(d) {
  if (inDock() && pannello === d && !pannelloX[d] && document.querySelector(".mgrid.aperto")) { chiudiDock(); return; }
  if (inDock()) { pannello = d; pannelloM = VIEW.m; disegnaPannello(true); return; }
  pannello = d;
  const dl = $("#dlg"); dl.classList.add("giorno");
  disegnaPannello(true);
  dl.onclose = () => { pannello = 0; dl.classList.remove("giorno"); };
  if (!dl.open) dl.showModal();
}
function disegnaPannello(tutto) {
  const st = cur(), m = VIEW.m, d = pannello; if (!d || VIEW.v !== "mese") return;
  const Y = E.calcYear(st), mr = Y.months[m - 1], r = mr.days[d - 1], x = stato(st, m, r), i = r.inp || {};
  const nd = mr.days.length;
  const dock = inDock(), body = dock ? $("#dockBody") : $("#dlgBody");
  $("#dlg").classList.toggle("u2", !dock && u2Attivo(d));
  if (tutto && !dock && u2Attivo(d)) {
    body.innerHTML = u2Html(st, m, d, r, x, i, nd);
    $("#dlgFoot").innerHTML = `${bottoneCanc(d, "canc", true)}<button class="btn pri" data-act="gchiudi">Fatto</button>`;
  } else if (tutto) {
    const t = (f, l) => `<label class="pf"><span>${l}</span><input class="tm${i[f] !== undefined ? " v" : ""}" inputmode="numeric" maxlength="5" placeholder="--:--" data-d="${d}" data-f="${f}" value="${hhmm(i[f])}" aria-label="${l} giorno ${d}"></label>`;
    if (dock) document.querySelector(".mgrid").classList.add("aperto");
    body.innerHTML = `${UI2() && !dock ? '<p class="u2cl top"><button class="lnk" data-u2="semplice">← Torna alla finestra semplice</button></p>' : ""}${dock ? `<div class="dtop">${bottoneCanc(d, "canct")}<button class="btn dclose" data-act="dchiudi" aria-label="Chiudi il dettaglio del giorno">✕ Chiudi</button></div>` : ""}<div class="ph"><button class="btn nav" data-act="gprev" aria-label="Giorno precedente" ${d === 1 ? "disabled" : ""}>‹</button>
      <h2>${["Lunedì", "Martedì", "Mercoledì", "Giovedì", "Venerdì", "Sabato", "Domenica"][r.gg - 1]} ${d} ${MESI[m - 1].toLowerCase()} ${st.anno}</h2>
      <button class="btn nav" data-act="gnext" aria-label="Giorno successivo" ${d === nd ? "disabled" : ""}>›</button></div>
      <p class="muted">${r.dov ? `Dovuto ${hm(r.dov)}${r.rie ? " · giorno di rientro" : ""}` : "Giornata non lavorativa"}${r.fest ? ` · ${esc(r.fest)}` : ""}</p>
      ${x.today && r.dov && !r.giust ? timbraBtn(i) : ""}
      <div class="pgrid2"><div class="pblock"><h3>Timbrature</h3><div class="pts">${t("H", "Entrata 1")}${t("I", "Uscita 1")}${t("J", "Entrata 2")}${t("K", "Uscita 2")}${t("L", "Entrata 3")}${t("M", "Uscita 3")}${t("N", "Entrata 4")}${t("O", "Uscita 4")}</div></div>
      <div class="pblock"><h3>Giustificativi</h3>
      <div id="gauto">${giustAuto(st, r)}</div>
      <details class="gman"${manualeAperto(st, r) ? " open" : ""}><summary>Giornata intera o altro orario</summary>
      <label class="pf w"><span>Codice principale</span><select data-d="${d}" data-f="D" aria-label="Codice giorno ${d}">${codiceOpzioni(st, i.D, r.Dauto ? "nessuno (ADG automatico)" : "nessuno")}</select></label>
      <div class="pts">${t("F", "Dalle")}${t("G", "Alle")}</div>
      ${(() => { const righe = (i.X || []).concat(pannelloX[d] && (i.X || []).length < 2 ? [{}] : []); return righe.map((x, k) => giustX(st, d, k, x)).join("") + (righe.length < 2 ? `<button class="lnk" data-act="xadd">+ Aggiungi giustificativo</button>` : ""); })()}
      </details>
      <label class="chk"><input type="checkbox" data-d="${d}" data-f="P"${i.P ? " checked" : ""}> Pasto rimborsato (trasferta)</label></div></div>
      ${trasfBlocco(st, d, i)}
      <div id="pnRes"></div>`;
    if (!dock) $("#dlgFoot").innerHTML = `${bottoneCanc(d, "canc", true)}<button class="btn pri" data-act="gchiudi">Fatto</button>`;
  }
  const sap = sapDi(st, m, d);
  const riga = (l, v, cls) => `<tr class="${cls || ""}"><td>${l}</td><td>${v}</td></tr>`;
  const spieg = [];
  if (r.giust) spieg.push(riga(`Giornata giustificata (${esc(r.D)})`, "saldo 0.00"));
  else if (r.dov || r.prest) {
    spieg.push(riga(r.rie ? `Dovuto: mattina ${hm(r.mdov)} + pomeriggio ${hm(r.pdov)}` : "Dovuto", hm(r.dov)));
    spieg.push(riga(r.p ? "Lavorato fino alla pausa" : "Lavorato (senza pausa)", hm(r.matt)));
    if (r.perm) spieg.push(riga(`+ ${esc(r.D)} (permesso o servizio)`, hm(r.perm)));
    (r.X || []).forEach((x, k) => { const u = r.xu[k]; if (x.OG) spieg.push(riga(`+ ${esc(x.D)} ${hhmm(x.F)}–${hhmm(x.G)}`, hm(u.min))); else if (x.tipo === "P") spieg.push(riga(`${esc(x.D)} ${hhmm(x.F)}–${hhmm(x.G)} (da recuperare, non accreditato)`, hm(u.min))); else if (x.tipo === "A") spieg.push(riga(`+ ${esc(x.D)} ${hhmm(x.F)}–${hhmm(x.G)}`, hm(u.min))); });
    if (r.adgt) spieg.push(riga("+ ADG (ritardo da giustificare)", hm(r.adgt)));
    if (r.tipo === "P" && r.ovl) spieg.push(riga("− PNR sovrapposto alle timbrature", hm(r.ovl)));
    spieg.push(riga("= Accreditato la mattina", hm(r.macc), "sub"));
    spieg.push(riga(`Saldo mattina (${hm(r.macc)} − ${hm(r.mdov)})`, sgn(r.sm), r.sm < 0 ? "neg" : "pos"));
    if (r.pom || r.pdov || r.defp) {
      spieg.push(riga("Lavorato dopo la pausa", hm(r.pom)));
      if (r.defp) spieg.push(riga("− Pausa integrata fino a " + E.tm(st.params.PausaMin), hm(r.defp)));
      if (r.pdov) spieg.push(riga("− Dovuto pomeriggio", hm(r.pdov)));
      spieg.push(riga("Saldo pomeriggio", sgn(r.sp), r.sp < 0 ? "neg" : "pos"));
    }
    if (r.t15) spieg.push(riga(`Non accreditato: lavoro senza pausa dopo le ${E.tm(st.params.LimiteNoPausa)}`, hm(r.t15), "warn"));
    spieg.push(riga("Saldo del giorno", `<b>${sgn(r.sg)}</b>`, "tot " + (r.sg < 0 ? "neg" : "pos")));
  }
  const sapHtml = sap ? `<div class="sapc ${sap[0] + sap[1] === r.sg ? "ok" : "ko"}"><b>SAP:</b> mattina ${sgn(sap[0])} · pomeriggio ${sgn(sap[1])} · totale ${sgn(sap[0] + sap[1])} — ${sap[0] + sap[1] === r.sg ? "uguale al calcolo" : `differenza ${sgn(r.sg - sap[0] - sap[1])}`}</div>` : "";
  const trr = $("#trRes"); if (trr) trr.innerHTML = trasfRisultato(st, i);
  $("#pnRes").innerHTML = `<div class="pres"><div><span>Uscita prevista</span><b class="pvb">${r.uscitaPrevista !== null ? hhmm(r.uscitaPrevista) : "—"}</b></div>
    <div><span>Saldo</span><b class="${r.sg < 0 ? "neg" : ""}">${r.sg ? sgn(r.sg) : "0.00"}</b></div><div><span>Buono pasto</span><b>${r.buono ? "Sì" : "No"}</b></div></div>
    ${x.note.length ? `<div class="pnote${x.attn ? " attn" : ""}">${noteHtml(x)}</div>` : ""}${sapHtml}
    ${spieg.length ? `<details class="spieg"${tutto ? "" : " open"}><summary>Come è calcolato il saldo</summary><table>${spieg.join("")}</table></details>` : ""}`;
  if (!tutto) { const ga = $("#gauto"); if (ga && !ga.contains(document.activeElement)) ga.innerHTML = giustAuto(st, r); }
  segnaSel();
  if (!tutto) { const tb = body.querySelector(".timbra"); if (tb) { const nu = document.createElement("div"); nu.innerHTML = timbraBtn(i); tb.replaceWith(nu.firstElementChild || document.createTextNode("")); } }
}

/* ---------- codice su più giorni (ferie ecc.) ---------- */
/* ---------- controllo del monte ore: il giustificativo non può superare le ore/giorni a disposizione ---------- */
function residuiMonte(st, mesiHGG) {
  const Y = E.calcYear(st), MO = E.calcMonte(st, Y, 12), out = {};
  for (const r of Object.values(MO)) {
    if (r.H === null || r.H === undefined || r.cod === "HGG" || r.cod === "FER" || r.cod === "FAP") continue;
    out[r.cod] = { L: r.L, uni: r.uni, des: r.des };
  }
  if (MO.FER && MO.FAP) out["FER"] = out["FAP"] = { L: Math.round((MO.FER.L + MO.FAP.L) * 100) / 100, uni: "giorni", des: "Ferie (anno corrente e precedenti)" };
  for (const m of mesiHGG || []) { const h = E.calcMonte(st, Y, m).HGG; if (h) out["HGG@" + m] = { L: h.L, uni: "giorni", des: `Permesso L. 104/92 di ${MESI[m - 1].toLowerCase()}` }; }
  return out;
}
function superamentoMonte(prima, dopo) {
  for (const [k, v] of Object.entries(dopo)) {
    const p = prima[k]; if (!p) continue;
    if (v.L < -0.004 && v.L < p.L - 0.004) {
      const cod = k.split("@")[0], disp = Math.max(0, p.L);
      return `${cod}: ${v.des.toLowerCase()} — a disposizione ${dec(disp)} ${v.uni === "ore" ? "ore" : "giorni"}, con questo inserimento si arriverebbe a ${dec(v.L)}. Giustificativo non inserito.`;
    }
  }
  return "";
}
async function codicePiuGiorni() {
  const st = cur(), m = VIEW.v === "mese" ? VIEW.m : oggi().m, a = st.anno;
  const iso = (mm, d) => `${a}-${String(mm).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const ok = await dialog(`<h2>Codice su più giorni</h2><p class="muted">Per esempio ferie dal 22 al 31: il codice va in tutti i giorni lavorativi del periodo, saltando sabati, domeniche e festivi.</p>
    <div class="pgrid2"><label class="pf w"><span>Codice</span><select id="bkCod">${codiceOpzioni(st, "FER", "scegli…")}</select></label>
    <label class="pf"><span>Dal</span><input type="date" id="bkDa" min="${a}-01-01" max="${a}-12-31" value="${iso(m, 1)}"></label>
    <label class="pf"><span>Al</span><input type="date" id="bkA" min="${a}-01-01" max="${a}-12-31" value="${iso(m, 1)}"></label></div>
    <label class="chk"><input type="checkbox" id="bkSost"> Sostituisci anche i giorni che hanno già timbrature o codici</label>`, [["Annulla", null], ["Applica", true, true]]);
  if (!ok) return;
  const cod = $("#bkCod").value, da = $("#bkDa").value, al = $("#bkA").value, sost = $("#bkSost").checked;
  if (!cod || !da || !al || al < da) { note("Scegli il codice e un periodo valido (il giorno finale non può essere prima di quello iniziale).", true); return; }
  const prima = clone(st), Y = E.calcYear(st), mesi = new Set(); let n = 0, saltati = 0;
  for (let dt = new Date(da + "T12:00:00"); dt <= new Date(al + "T12:00:00"); dt.setDate(dt.getDate() + 1)) {
    if (dt.getFullYear() !== a) continue;
    const mm = dt.getMonth() + 1, d = dt.getDate(), r = Y.months[mm - 1].days[d - 1];
    if (!r || r.dov === 0) continue;
    const g = st.mesi[mm].giorni[d] || {};
    if (!sost && Object.keys(g).length) { saltati++; continue; }
    st.mesi[mm].giorni[d] = { D: cod }; tocca(st.mesi[mm], d); mesi.add(mm); n++;
  }
  const msgMonte = superamentoMonte(residuiMonte(prima, [...mesi]), residuiMonte(st, [...mesi]));
  if (msgMonte) { Object.assign(st, prima); for (const mm of mesi) markMonth(mm); render(VIEW.v, VIEW.m); note("Monte ore superato. " + msgMonte, true); return; }
  for (const mm of mesi) markMonth(mm);
  render(VIEW.v, VIEW.m);
  conAnnulla(`${cod} inserito in ${n} ${n === 1 ? "giorno lavorativo" : "giorni lavorativi"}${saltati ? `; ${saltati} ${saltati === 1 ? "giorno saltato perché aveva" : "giorni saltati perché avevano"} già dati` : ""}.`, a, prima, [...mesi]);
}

/* ---------- vai a oggi ---------- */
function vaiOggi() {
  const t = oggi();
  if (!store.years[t.y]) { note(`L'anno ${t.y} non è ancora stato creato: sceglilo dal menu dell'anno.`, true); return; }
  if (store.current !== t.y) { store.current = t.y; saveLocal(); }
  if (VIEW.v !== "mese" || VIEW.m !== t.m || $("#anno").value != t.y) { location.hash = slug(t.m); route(); }
  setTimeout(() => {
    const el = [...document.querySelectorAll(`#r${t.d}, #k${t.d}`)].find((e) => e.offsetParent !== null);
    if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1600); }
  }, 60);
}
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && inDock() && pannello) chiudiDock(); });
DOCK.addEventListener("change", () => { if (VIEW.v !== "mese") return; const dl = $("#dlg"); if (dl.open && dl.classList.contains("giorno")) dl.close(); render("mese", VIEW.m); });
document.addEventListener("click", (ev) => {
  if (ev.target.closest("#dlg")) return;
  const g = ev.target.closest("[data-giorno]");
  if (g && VIEW.v === "trasf") { const d = +g.dataset.giorno; location.hash = slug(VIEW.m); setTimeout(() => { if (VIEW.v === "mese") apriGiorno(d); }, 120); return; }
  if (g && VIEW.v === "mese") { if (g.classList.contains("vuoto")) pannelloX[+g.dataset.giorno] = true; apriGiorno(+g.dataset.giorno); return; }
  const td = ev.target.closest("#days td.g");
  if (td && VIEW.v === "mese") apriGiorno(+td.parentElement.id.slice(1));
});

/* ---------------- vista anno ---------------- */
function yearView(st, Y) { return yearViewBase(st, Y) + `<p class="msg trlink"><a href="#trasferte"><b>Trasferte e indennità dell'anno</b> → apri Trasferte</a></p>`; }
function compAnnoHtml(st, Y) {
  const c = Y.months.map((mr) => ({ m: mr.m, c: E.calcCompensi(st, mr, mr.m) })).filter((x) => x.c.trasf.length);
  if (!c.length) return "";
  const T = (k) => c.reduce((a, x) => a + x.c[k], 0);
  return `<section class="sec comp"><h2>Trasferte nell'anno</h2><div class="scroll"><table class="t"><thead><tr><th>Mese</th><th>In busta paga</th><th>Trasferte</th><th>Indennità</th><th>Rimborso pasti</th><th>Totale</th><th>Ancora da liquidare</th></tr></thead><tbody>
  ${c.map((x) => `<tr><td><a href="#${slug(x.m)}">${MESI[x.m - 1]}</a></td><td>${bustaDi(st.anno, x.m)}</td><td>${x.c.n}${x.c.nDiaria ? ` <span class="muted">(${x.c.nDiaria} a diaria)</span>` : ""}</td><td>${eu(x.c.tot)}</td><td>${eu(x.c.pasto)}</td><td><b>${eu(x.c.totale)}</b></td><td>${x.c.n ? (x.c.daLiq > 0 ? eu(x.c.daLiq) : '<b class="okv">✓ liquidato</b>') : ""}</td></tr>`).join("")}</tbody>
  <tfoot><tr><td>Totale</td><td></td><td>${T("n")}</td><td>${eu(T("tot"))}</td><td>${eu(T("pasto"))}</td><td><b>${eu(T("totale"))}</b></td><td><b>${eu(T("daLiq"))}</b></td></tr></tfoot></table></div>
  <p class="muted">Le trasferte di un mese sono liquidate nella busta paga di due mesi dopo. Importi lordi indicativi calcolati con i valori in Parametri; fa fede la liquidazione dell'ufficio.</p></section>`;
}
function yearViewBase(st, Y) {
  const rows = Y.months.map((mr) => ({ m: mr.m, s: mr.sum }));
  const comp = rows.filter((r) => r.s.compilato);
  const tot = (k) => comp.reduce((a, r) => a + r.s[k], 0);
  const last = comp.length ? comp[comp.length - 1].s.sal : 0;
  const maxAbs = Math.max(60, ...comp.map((r) => Math.abs(r.s.sal)));
  const td = (x) => `<td class="${x < 0 ? "neg" : ""}">${x ? hm(x) : ""}</td>`;
  return `<section class="hero">
    <div class="slab${last < 0 ? " neg" : ""}"><span class="lab">Saldo dell'ultimo mese compilato${comp.length ? ` (${MESI[comp[comp.length - 1].m - 1].toLowerCase()})` : ""}</span><span class="big">${comp.length ? sgn(last) : "—"}</span><span class="note">Il saldo negativo passa da solo al mese successivo</span></div>
    <div class="figs"><div><b>${tot("buoni")}</b><span>buoni pasto nel ${st.anno}</span></div><div><b>${hm(tot("str"))}</b><span>straordinario da liquidare (ore.minuti) · in busta paga ${oreDec(tot("str"))} ore decimali</span></div>
    <div><b>${hm(tot("banca"))}</b><span>ore in banca ore</span></div><div><b>${hm(tot("adg"))}</b><span>ore ADG</span></div><div><b>${hm(tot("pnr"))}</b><span>ore PNR</span></div><div><b>${comp.length}</b><span>mesi compilati</span></div></div>
  </section>
  <section class="sec"><h2>Saldo mese per mese</h2><div class="bars">${rows.map((r) => {
    const w = r.s.compilato ? (Math.abs(r.s.sal) / maxAbs) * 50 : 0, l = r.s.sal < 0 ? 50 - w : 50;
    return `<div class="r"><a href="#${slug(r.m)}" style="color:inherit;font-weight:600">${MESI[r.m - 1]}</a><div class="tr"><span class="z" style="left:50%"></span>${r.s.compilato ? `<i class="${r.s.sal < 0 ? "n" : ""}" style="left:${l}%;width:${w}%"></i>` : ""}</div><span class="${r.s.sal < 0 ? "neg" : ""}" style="text-align:right;font-weight:700">${r.s.compilato ? sgn(r.s.sal) : "—"}</span></div>`;
  }).join("")}</div></section>
  <section class="sec"><h2>Giorni di rientro</h2><p class="muted">Come il tasto dell'Excel: 1 rientro (${E.tm(st.params.DovutoMe)} + 4 giorni da ${E.tm(E.dovutoNoRientro(st.params, "Me"))}) o 2 rientri (${E.tm(st.params.DovutoMe)} + 3 giorni da ${E.tm(E.dovutoNoRientro(st.params, "Ma, Gi"))}). Sempre 36 ore a settimana.</p>
  <div class="rieall"><b>Tutto l'anno</b> da <select id="rieDa" aria-label="Dal mese">${MESI.map((n, i) => `<option value="${i + 1}">${n}</option>`).join("")}</select> a dicembre: ${rientriPicker("all", st.mesi[1].rientri).replace('data-rie="all"', 'data-rie="all-p"')} <button class="btn pri" data-act="rieall">Applica</button></div>
  <div class="scroll"><table class="t rt"><thead><tr><th>Mese</th><th>Giorni di rientro</th><th>Orario</th></tr></thead><tbody>
  ${MESI.map((n, i) => `<tr><td><a href="#${slug(i + 1)}">${n}</a></td><td>${rientriPicker("m" + (i + 1), st.mesi[i + 1].rientri)}</td><td class="muted">${esc(orarioRie(st, st.mesi[i + 1].rientri))}</td></tr>`).join("")}</tbody></table></div></section>
  <section class="sec"><h2>Riepilogo dell'anno</h2><div class="scroll"><table class="t"><thead><tr><th>Mese</th><th>Dovuto</th><th>Timbrato</th><th>In eccesso</th><th>In meno</th><th>Riportato</th><th>Saldo</th><th>Banca ore</th><th>Straordinario</th><th>ADG</th><th>PNR</th><th>PNR da recup.</th><th>Buoni</th><th>Giorni con note</th></tr></thead>
  <tbody>${rows.map((r) => r.s.compilato ? `<tr><td><a href="#${slug(r.m)}">${MESI[r.m - 1]}</a></td>${td(r.s.dov)}${td(r.s.prest)}${td(r.s.ecc)}${td(r.s.deb)}${td(r.s.prev)}<td class="${r.s.sal < 0 ? "neg" : ""}"><b>${sgn(r.s.sal)}</b></td>${td(r.s.banca)}${td(r.s.str)}${td(r.s.adg)}${td(r.s.pnr)}${td(r.s.prr)}<td>${r.s.buoni}</td><td>${r.s.anom}</td></tr>` : `<tr><td><a href="#${slug(r.m)}">${MESI[r.m - 1]}</a></td><td colspan="13" class="muted" style="text-align:left">da compilare</td></tr>`).join("")}</tbody>
  <tfoot><tr><td>Totale</td><td>${hm(tot("dov"))}</td><td>${hm(tot("prest"))}</td><td>${hm(tot("ecc"))}</td><td>${hm(tot("deb"))}</td><td></td><td></td><td>${hm(tot("banca"))}</td><td>${hm(tot("str"))}</td><td>${hm(tot("adg"))}</td><td>${hm(tot("pnr"))}</td><td></td><td>${tot("buoni")}</td><td></td></tr></tfoot></table></div></section>`;
}

/* ---------------- monte ore ---------------- */
const CARDS = [["FAP", "Ferie anni precedenti"], ["FER", "Ferie anno corrente"], ["FEO", "Ferie ad ore"], ["FSO", "Festività soppresse"], ["GRA", "Gravi motivi di famiglia"], ["PEP", "Esigenze personali"], ["ASS", "Assemblea sindacale"], ["ORS", "Organismi scolastici"], ["HGG", "Permesso L. 104/92 (mese)"], ["BOR", "Banca ore"]];
let monteMese = null;
/* monte ore: per le voci in ore mostra ore.minuti e, tra parentesi, le ore decimali da confrontare con busta paga/SIBAR */
const hmDec = (x) => (x === null || x === undefined || x === "" ? "—" : dec(x));
function monteView(st, Y) {
  const sel = $("#monteMese"); if (sel) monteMese = +sel.value;
  const MM = monteMese || Y.meseRif, MO = E.calcMonte(st, Y, MM);
  const pnr = Y.months[MM - 1].sum;
  const card = (c, t) => {
    const r = MO[c]; if (!r) return "";
    const ore = r.uni === "ore", pct = r.H ? Math.min(100, Math.max(0, (r.K / r.H) * 100)) : 0;
    const fin = r.L !== null && ((r.H > 0 && r.L <= 0.004) || r.L < -0.004);
    return `<div class="card${c === "FER" || c === "FAP" ? " key" : ""}${fin ? " esaurito" : ""}"><h3>${esc(t)}</h3><div class="v">${r.L === null ? "—" : dec(r.L)} <small style="font-size:15px;font-weight:600">${ore ? "ore residue" : "giorni residui"}</small></div>
      <div class="bar"><i style="width:${pct}%"></i></div><div class="ft"><span>${ore ? hmDec(r.K) : dec(r.K)} ${ore ? "utilizzate" : "utilizzati"}</span><span>${ore ? hmDec(r.H) : dec(r.H)} ${c === "BOR" ? "accantonate" : ore ? "maturate" : "maturati"}</span></div></div>`;
  };
  const rows = Object.values(MO).map((r) => {
    const sp = r.cod === "PNR" || r.cod === "BOR" || r.cod === "HGG";
    const inp = (k, v) => `<input data-mo="${r.cod}.${k}" inputmode="decimal" value="${v ?? ""}" aria-label="${k} ${r.cod}">`;
    const fin = r.L !== null && r.L !== undefined && ((r.H > 0 && r.L <= 0.004) || r.L < -0.004);
    return `<tr${fin ? ' class="esaurito"' : ""}><td><b>${esc(r.cod)}</b> <span class="muted">${esc(r.des)}</span></td><td>${r.cod === "PNR" || r.cod === "BOR" ? dec(r.H) : inp("H", st.monte[r.cod]?.H)}</td><td>${sp ? "" : inp("I", st.monte[r.cod]?.I || "")}</td><td>${r.uni === "ore" ? hmDec(r.J) : dec(r.J)}</td><td>${r.uni === "ore" ? hmDec(r.K) : dec(r.K)}</td><td><b>${r.uni === "ore" ? hmDec(r.L) : dec(r.L)}</b></td><td>${r.cod === "PNR" || r.cod === "HGG" ? "" : inp("S", st.monte[r.cod]?.S)}</td><td class="muted">${esc(r.uni)}</td></tr>`;
  }).join("");
  return `<section class="sec"><div style="display:flex;flex-wrap:wrap;gap:12px;align-items:end;justify-content:space-between"><h2 style="margin:0">Il mio monte ore – fine ${MESI[MM - 1].toLowerCase()} ${st.anno}</h2>
    <label class="muted">Situazione a fine mese <select id="monteMese" class="btn">${MESI.map((n, i) => `<option value="${i + 1}"${i + 1 === MM ? " selected" : ""}>${n}</option>`).join("")}</select></label></div>
    <p class="muted">Le ferie godute fino a ${MESI[(st.params.MeseLimiteAP || 6) - 1].toLowerCase()} scalano prima le ferie degli anni precedenti, poi quelle dell'anno.</p>
    <div class="cards">${CARDS.map(([c, t]) => card(c, t)).join("")}
    <div class="card"><h3>PNR da recuperare (${MESI[MM - 1].toLowerCase()})</h3><div class="v">${hm(pnr.prr)} <small style="font-size:15px;font-weight:600">ore</small></div><div class="ft"><span>${hm(pnr.pnr)} usate nel mese</span><span>${hm(pnr.pnr - pnr.prr)} recuperate</span></div></div></div></section>
  <section class="sec"><h2>Dettaglio permessi</h2><p class="muted">Modifica i maturati (diritti dell'anno; ferie AP = residuo degli anni precedenti), gli utilizzi non registrati nei mesi e la rettifica per allinearti a SIBAR.</p>
  <div class="scroll"><table class="t"><thead><tr><th>Codice</th><th>Maturati</th><th>Utilizzati fuori dai mesi</th><th>Nel mese</th><th>Totale da gennaio</th><th>Residui</th><th>Rettifica</th><th>Unità</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

/* ---------------- parametri ---------------- */
const PT = [["DovutoStd", "Orario nei giorni senza rientro (con 1 rientro)", "time"], ["DovutoMe", "Orario nel giorno di rientro", "time"], ["MattMe", "di cui mattina (giorno di rientro)", "time"], ["PomMe", "di cui pomeriggio (giorno di rientro)", "time"],
  ["IngressoMin", "Inizio dell'orario di lavoro (prima non si conta)", "time"], ["IngressoMax", "Ingresso massimo senza ritardo", "time"], ["PausaDa", "Inizio fascia pausa pranzo", "time"], ["PausaMin", "Pausa minima", "time"], ["MaxBlocco", "Lavoro continuativo massimo senza pausa", "time"],
  ["SogliaPNR7", "Uscita con PNR più lunga di questi minuti: nessun taglio oltre le 7 ore", "num"], ["LimiteNoPausa", "Senza pausa: accreditato fino alle", "time"], ["SogliaTaglio", "…se l'uscita è dopo le", "time"], ["UscitaMax", "Uscita massima accreditata", "time"], ["PausaValida", "Interruzione minima considerata pausa", "time"],
  ["PausaArrotonda", "Arrotonda a 0:30 le pause iniziate entro le", "time"], ["RientroBuono", "Buono pasto con rientro dalle", "time"], ["ExtraBuono", "Buono pasto: ore oltre il dovuto", "time"],
  ["SaldoIniziale", "Saldo negativo da dicembre precedente (minuti)", "num"], ["BancaIniziale", "Banca ore a inizio anno (ore decimali)", "num"], ["MeseLimiteAP", "Ferie AP: si consumano per prime fino al mese", "num"], ["OreGiornoFerie", "Ore di una giornata di ferie (FEO → giorni)", "num"],
  ["GiorniPomNoPausa", "Giorni senza pausa con ore dopo le 15 valide (es. Ve)", "text"],
  ["TrasfKm", "Trasferte: oltre questi km si paga la diaria", "num"], ["TrasfDiaria", "Diaria trasferta intera (€; con pasto rimborsato si riduce di 1/3: 42,04 → 28,03)", "num"], ["TrasfOraria", "Trasferta oraria: € per ora (vuoto = 1/24 della diaria intera, cioè 1,7517)", "num"],
  ["TrasfMinOre", "Durata minima della trasferta (deve superarla)", "time"], ["TrasfOreIntere", "Trasferta oraria a ore intere, da 30 minuti per eccesso (1 sì, 0 a minuti)", "num"], ["TrasfRidPasto", "Riduzione con pasto rimborsato (0,3333 = 1/3)", "num"],
  ["IndRischio", "Indennità di rischio per trasferta (€)", "num"], ["IndCampagna", "Indennità di campagna per trasferta (€)", "num"], ["IndGuida", "Indennità di guida per trasferta (€)", "num"],
  ["SedePartenza", "Trasferte: sede da cui calcolare i km (strada più breve)", "text"]];
function paramView(st) {
  const P = st.params;
  const drv = window.Drive ? `<section class="sec"><h2>Sincronizzazione con Google Drive</h2>
  <p class="muted">Le timbrature vengono salvate in un unico file nella cartella riservata all'app sul tuo Google Drive, riscritto a ogni sincronizzazione. Telefono e PC collegati allo stesso account Google si aggiornano da soli quando l'app è aperta.</p>
  <div class="pgrid"><label>ID client Google (termina con .apps.googleusercontent.com)<input id="driveId" value="${esc(Drive.clientId())}" ${window.CARTELLINO_CONFIG && window.CARTELLINO_CONFIG.googleClientId ? "readonly" : ""} placeholder="123456-abc.apps.googleusercontent.com" style="grid-column:1/-1"></label></div>
  <p style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:12px">${Drive.attivo() ? `<button class="btn pri" data-act="drive">Sincronizza ora</button><button class="btn" data-act="drivestop">Scollega</button>` : `<button class="btn pri" data-act="drive">Collega Google Drive</button>`}<span class="muted" id="driveStato">${esc(Drive.stato())}</span></p></section>` : "";
  return drv + simrTabellaHtml(st) + `<section class="sec"><h2>Regole di calcolo</h2><p class="muted">Le stesse del file Excel, già allineate ai cartellini SAP. Cambiale solo se cambiano le regole dell'ente.</p>
  <div class="pgrid">${PT.map(([k, l, t]) => `<label>${esc(l)}<input data-p="${k}" data-t="${t}" ${t === "time" ? `class="tm" inputmode="numeric" value="${hhmm(P[k] ?? E.TRASF_DEF[k])}"` : `${t === "num" ? 'inputmode="decimal"' : ""} value="${esc(P[k] ?? E.TRASF_DEF[k] ?? "")}"`}></label>`).join("")}</div></section>
  <section class="sec"><h2>Festività</h2><p class="muted">Pasquetta si calcola da sola. Aggiungi le festività locali che ti riguardano.</p><div class="scroll"><table class="t"><thead><tr><th>Festività</th><th>Mese</th><th>Giorno</th></tr></thead><tbody>
  ${[...st.fest, { nome: "", m: "", d: "" }].map((f, i) => `<tr><td><input style="text-align:left" data-fe="${i}.nome" value="${esc(f.nome)}" aria-label="Nome festività"></td><td><input data-fe="${i}.m" inputmode="numeric" value="${esc(f.m)}" aria-label="Mese"></td><td><input data-fe="${i}.d" inputmode="numeric" value="${esc(f.d)}" aria-label="Giorno"></td></tr>`).join("")}</tbody></table></div></section>
  <section class="sec"><h2>Codici giustificativo</h2><p class="muted">Tipo: G giornata intera · GO giornata o ore · O a ore (dalle/alle) · P permesso da recuperare · A da giustificare · B pausa breve.</p><div class="scroll"><table class="t"><thead><tr><th>Codice</th><th>Descrizione</th><th>Tipo</th><th>Unità</th></tr></thead><tbody>
  ${[...st.codes, { cod: "", des: "", tipo: "O", uni: "ore" }].map((c, i) => `<tr><td><input style="text-align:left;max-width:90px" data-co="${i}.cod" value="${esc(c.cod)}" aria-label="Codice"></td><td><input style="text-align:left" data-co="${i}.des" value="${esc(c.des)}" aria-label="Descrizione"></td><td><select data-co="${i}.tipo" aria-label="Tipo">${["G", "GO", "O", "P", "A", "B"].map((x) => `<option${x === c.tipo ? " selected" : ""}>${x}</option>`).join("")}</select></td><td><select data-co="${i}.uni" aria-label="Unità">${["giorni", "ore"].map((x) => `<option${x === c.uni ? " selected" : ""}>${x}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div></section>`;
}
document.addEventListener("input", (ev) => {
  const t = ev.target;
  if (t.dataset && t.dataset.co) { const st = cur(), [i] = t.dataset.co.split("."); if (+i === st.codes.length && t.value) { st.codes.push({ cod: "", des: "", tipo: "O", uni: "ore", note: "", breve: "" }); } }
  if (t.dataset && t.dataset.fe) { const st = cur(), [i] = t.dataset.fe.split("."); if (+i === st.fest.length && t.value) st.fest.push({ nome: "", m: "", d: "" }); }
});

/* ---------------- importazione PDF ---------------- */
$("#pdf").addEventListener("change", async (ev) => {
  const files = [...ev.target.files]; ev.target.value = ""; if (!files.length) return;
  if (!window.pdfjsLib) { note("Il lettore PDF non si è caricato: ricarica la pagina.", true); return; }
  note(`Lettura di ${files.length} PDF…`);
  const res = [];
  for (const f of files) {
    try {
      const lines = await SAP.pdfLines(window.pdfjsLib, new Uint8Array(await f.arrayBuffer()));
      const codici = cur().codes.map((c) => c.cod);
      res.push({ name: f.name, r: SAP.parseSap(lines.join("\n"), codici), sd: SAP.sapSaldi(lines.righe) });
    } catch (e) { res.push({ name: f.name, err: String(e.message || e) }); }
  }
  note("");
  const ok = res.filter((x) => !x.err && x.r.mese && Object.keys(x.r.days).length);
  const li = res.map((x) => {
    if (x.err || !x.r.mese) return `<li><b>${esc(x.name)}</b>: non sembra un cartellino SAP${x.err ? ` (${esc(x.err)})` : ""}</li>`;
    const r = x.r, days = Object.entries(r.days).filter(([, v]) => v.visto);
    const nT = days.reduce((a, [, v]) => a + v.pairs.reduce((b, p) => b + (p[0] ? 1 : 0) + (p[1] ? 1 : 0), 0), 0);
    const cods = days.filter(([, v]) => v.cod).map(([d, v]) => `${d} ${v.cod}${v.F ? ` ${v.F}–${v.G}` : ""}`);
    const inc = days.filter(([, v]) => v.pairs.some((p) => !p[0] || !p[1])).map(([d]) => d);
    const tanti = days.filter(([, v]) => v.pairs.length > 4).map(([d]) => d);
    return `<li><b>${MESI[r.mese - 1]} ${r.anno}</b>: ${days.length} giorni, ${nT} timbrature${cods.length ? `<br>Giustificativi: ${esc(cods.join(" · "))}` : ""}${inc.length ? `<br>Timbrature incomplete nei giorni ${esc(inc.join(", "))}` : ""}${tanti.length ? `<br>Più di 4 entrate/uscite (inserite le prime 4): ${esc(tanti.join(", "))}` : ""}${r.ignoti.length ? `<br>Codici sconosciuti: ${esc(r.ignoti.join(", "))} (aggiungili in Parametri)` : ""}${r.colonne ? "<br>⚠ testo del PDF non leggibile riga per riga: controlla il risultato" : ""}</li>`;
  }).join("");
  if (!ok.length) { await dialog(`<h2>Nessun cartellino letto</h2><ul>${li}</ul>`, [["Chiudi", null, true]]); return; }
  const anni = [...new Set(ok.map((x) => x.r.anno))].filter((a) => !store.years[a]);
  const go = await dialog(`<h2>Importare ${ok.length === 1 ? "il cartellino" : ok.length + " cartellini"}?</h2><div class="scroll"><ul>${li}</ul></div>
    <p class="muted">Timbrature e giustificativi dei giorni presenti nel PDF sostituiscono quelli già inseriti; gli altri giorni non cambiano. Potrai annullare.</p>${anni.length ? `<p>Verrà creato l'anno ${anni.join(", ")}.</p>` : ""}`, [["Annulla", null], ["Importa", true, true]]);
  if (!go) return;
  undo = [];
  for (const x of ok) {
    const r = x.r; let y = store.years[r.anno];
    if (!y) { const prev = store.years[r.anno - 1]; y = store.years[r.anno] = newYear(r.anno, prev); markDirty("y" + r.anno); }
    const mm = y.mesi[r.mese]; undo.push({ anno: r.anno, m: r.mese, data: clone(mm) });
    if (x.sd && Object.keys(x.sd).length) mm.sap = Object.fromEntries(Object.entries(x.sd).map(([d, v]) => [d, [v.m, v.p]]));
    toccaMese(mm);
    for (const [d, v] of Object.entries(r.days)) {
      if (v.visto) tocca(mm, d);
      if (!v.visto) continue;
      const g = mm.giorni[d] || {};
      for (const [f] of CAMPI) delete g[f];
      v.pairs.slice(0, 4).forEach(([e, u], k) => { if (e) g[CAMPI[k * 2][0]] = SAP.toMin(e); if (u) g[CAMPI[k * 2 + 1][0]] = SAP.toMin(u); });
      if (v.cod) { g.D = v.cod; delete g.F; delete g.G; if (v.F) { g.F = SAP.toMin(v.F); g.G = SAP.toMin(v.G); } }
      if (v.altri && v.altri.length) g.X = v.altri.map((a) => ({ D: a.cod, F: SAP.toMin(a.F), G: SAP.toMin(a.G) })); else if (v.cod) delete g.X;
      if (Object.keys(g).length) mm.giorni[d] = g; else delete mm.giorni[d];
    }
    markDirty("y" + r.anno + "m" + String(r.mese).padStart(2, "0"));
  }
  store.nuovo = false;
  const last = ok[ok.length - 1].r; store.current = last.anno;
  location.hash = slug(last.mese); route();
  note(`Importato: ${ok.map((x) => MESI[x.r.mese - 1] + " " + x.r.anno).join(", ")}. Se hai chiesto il rimborso del pasto per una trasferta (MIS), spunta "Rimb. pasto".`, false, [["Annulla importazione", () => {
    for (const u of undo || []) { store.years[u.anno].mesi[u.m] = u.data; markDirty("y" + u.anno + "m" + String(u.m).padStart(2, "0")); }
    undo = null; note("Importazione annullata."); route();
  }]]);
});

/* ---------------- altre azioni ---------------- */
$("#altro").addEventListener("change", (ev) => { const v = ev.target.value; ev.target.value = ""; act(v); });
document.addEventListener("click", (ev) => { const a = ev.target.closest("[data-act]"); if (a) act(a.dataset.act); });
/* cancellazione con possibilità di annullare */
function conAnnulla(msg, anno, prima, mesi) {
  note(msg, false, [["Annulla", () => {
    const y = store.years[anno]; if (!y) store.years[anno] = prima; else Object.assign(y, prima);
    markDirty("y" + anno); for (const m of mesi) markDirty("y" + anno + "m" + String(m).padStart(2, "0"));
    note("Cancellazione annullata."); route();
  }]]);
}
async function cancellaMese(m) {
  const st = cur(), mm = st.mesi[m], n = Object.keys(mm.giorni).length;
  if (!n && !mm.banca) { note(`${MESI[m - 1]} ${st.anno} non contiene dati da cancellare.`); return; }
  const ok = await dialog(`<h2>Cancellare ${MESI[m - 1].toLowerCase()} ${st.anno}?</h2><p>Vengono cancellati timbrature, codici e orari dalle/alle di ${n} ${n === 1 ? "giorno" : "giorni"}${mm.banca ? " e le ore in banca ore del mese" : ""}.</p><p class="muted">Restano i giorni di rientro, i parametri e il monte ore. Potrai annullare subito dopo.</p>`, [["Annulla", null], ["Cancella il mese", true, true]]);
  if (!ok) return;
  const prima = clone(st);
  for (const d of Object.keys(mm.giorni)) tocca(mm, d); mm.giorni = {}; mm.banca = null; delete mm.sap; toccaMese(mm); markMonth(m); render("mese", m);
  conAnnulla(`${MESI[m - 1]} ${st.anno} cancellato.`, st.anno, prima, [m]);
}
async function cancellaAnno() {
  const st = cur(), a = st.anno, pieni = Object.values(st.mesi).filter((x) => Object.keys(x.giorni).length).length;
  const r = await dialog(`<h2>Cancellare i dati del ${a}?</h2><div class="dlgopt">
    <label><input type="radio" name="ca" value="mesi" checked><span><b>Solo i mesi</b><br><span class="muted">Cancella timbrature, codici e banca ore di tutti i mesi (${pieni} compilati). Restano giorni di rientro, monte ore e parametri.</span></span></label>
    <label><input type="radio" name="ca" value="tutto"><span><b>Tutto l'anno</b><br><span class="muted">Riporta il ${a} come nuovo: mesi vuoti, monte ore e parametri iniziali${Object.keys(store.years).length > 1 ? `, oppure elimina l'anno se ne hai altri` : ""}.</span></span></label></div>
    <p class="muted">Gli altri anni non cambiano. Potrai annullare subito dopo; per sicurezza puoi prima salvare una copia.</p>`, [["Annulla", null], ["Salva prima una copia", "backup"], ["Cancella", "go", true]]);
  if (r === "backup") { await act("backup"); return; }
  if (r !== "go") return;
  const tipo = document.querySelector('input[name="ca"]:checked')?.value || "mesi";
  const prima = clone(st), mesi = [...Array(12)].map((_, i) => i + 1);
  if (tipo === "mesi") { for (const m of mesi) { for (const d of Object.keys(st.mesi[m].giorni)) tocca(st.mesi[m], d); st.mesi[m].giorni = {}; st.mesi[m].banca = null; delete st.mesi[m].sap; toccaMese(st.mesi[m]); markMonth(m); } }
  else if (Object.keys(store.years).length > 1) {
    delete store.years[a]; store.current = Math.max(...Object.keys(store.years).map(Number));
    if (db && uid) for (const k of ["y" + a, ...mesi.map((m) => "y" + a + "m" + String(m).padStart(2, "0"))]) { dirty.delete(k); try { await db.doc(`data/users/${uid}/${k}`).delete(); } catch (e) {} }
    saveLocal(); flush(); location.hash = "anno"; route();
    note(`Anno ${a} eliminato.`, false, [["Annulla", () => { store.years[a] = prima; store.current = a; markDirty("y" + a); for (const m of mesi) markMonth(m); note("Cancellazione annullata."); route(); }]]);
    return;
  } else { const nuovo = newYear(a); Object.keys(st).forEach((k) => delete st[k]); Object.assign(st, nuovo); markYear(); for (const m of mesi) markMonth(m); }
  location.hash = "anno"; route();
  conAnnulla(`Dati del ${a} cancellati.`, a, prima, mesi);
}
/* ---------- km della trasferta: geocodifica OpenStreetMap (Nominatim) + percorsi stradali OSRM, si sceglie il più corto ---------- */
const geoCache = (() => { try { return JSON.parse(localStorage.getItem("cartellino-geo") || "{}"); } catch (e) { return {}; } })();
async function geocodifica(q) {
  const k = q.trim().toLowerCase();
  if (geoCache[k]) return geoCache[k];
  const u = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=it&accept-language=it&q=" + encodeURIComponent(q);
  const r = await fetch(u, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error("servizio indirizzi non raggiungibile (" + r.status + ")");
  const j = await r.json();
  if (!j.length) return null;
  const v = { lat: +j[0].lat, lon: +j[0].lon, nome: j[0].display_name };
  geoCache[k] = v; try { localStorage.setItem("cartellino-geo", JSON.stringify(geoCache)); } catch (e) {}
  return v;
}
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
function variantiLuogo(q) {
  const base = q.replace(/\s*\(([^)]*)\)/g, "").trim(), alt = (q.match(/\(([^)]*)\)/) || [])[1];
  const senza = base.replace(/^(Diga|Traversa|Impianto di sollevamento|Centrale idroelettrica|Potabilizzatore)\s+(di |del |della |dei )?/i, "");
  const diga = /^Diga/i.test(base), trav = /^Traversa/i.test(base);
  return [...new Set([q, base + ", Sardegna", diga ? "Diga di " + senza + ", Sardegna" : "", diga ? "Lago " + senza + ", Sardegna" : "", diga ? "Lago di " + senza + ", Sardegna" : "",
    trav ? "Traversa " + senza + ", Sardegna" : "", alt && !/[-]/.test(alt) ? alt + ", Sardegna" : "", senza.split(" - ")[0] + ", Sardegna"].filter(Boolean))];
}
async function trovaLuogo(q) {
  const v = variantiLuogo(q);
  for (let i = 0; i < v.length; i++) {
    const cached = geoCache[v[i].trim().toLowerCase()];
    const x = cached || (await geocodifica(v[i]));
    if (x) return Object.assign({ esatto: i <= 1 || /^(Diga di|Lago|Traversa)/.test(v[i]) }, x);
    if (!cached) await pausa(1100);
  }
  return null;
}
async function kmTra(a, b) {
  const u = `https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?alternatives=3&overview=false&steps=false`;
  const r = await fetch(u); if (!r.ok) throw new Error("servizio percorsi non raggiungibile (" + r.status + ")");
  const j = await r.json(); if (j.code !== "Ok" || !j.routes || !j.routes.length) return null;
  const corto = j.routes.reduce((x, y) => (y.distance < x.distance ? y : x));
  return { km: Math.round(corto.distance / 1000), n: j.routes.length };
}
async function sedeCoord(st) { const sede = sedeKm(st); return (await geocodifica(sede.replace(/^ENAS,\s*/i, ""))) || (await geocodifica("Via Goffredo Mameli 88, Cagliari")); }
let calcoloSIMR = false;
async function calcolaTuttiSIMR(soloMancanti) {
  if (calcoloSIMR) return; calcoloSIMR = true;
  const st = cur(), tab = (st.params.KmSIMR = st.params.KmSIMR || {}), info = () => $("#simrProg");
  const lista = (window.SIMR || []).filter((x) => !soloMancanti || !tab[x] || tab[x].km === undefined || tab[x].km === null);
  let ok = 0, ko = 0;
  try {
    const a = await sedeCoord(st); if (!a) throw new Error("sede non trovata");
    for (let i = 0; i < lista.length; i++) {
      const x = lista[i]; if (info()) info().textContent = `Calcolo ${i + 1} di ${lista.length}: ${x}…`;
      try {
        const b = await trovaLuogo(x);
        if (!b) { tab[x] = { km: null, luogo: "non trovata: scrivi i km a mano", auto: true }; ko++; continue; }
        const k = await kmTra(a, b);
        if (!k) { tab[x] = { km: null, luogo: "nessun percorso stradale", auto: true }; ko++; continue; }
        tab[x] = { km: k.km, luogo: (b.esatto ? "" : "≈ ") + b.nome.split(",")[0], auto: true }; ok++;
        await pausa(300);
      } catch (e) { tab[x] = { km: null, luogo: "errore: " + (e.message || e), auto: true }; ko++; }
      if (i % 5 === 4) { markYear(); }
    }
    markYear();
    note(`Distanze SIMR calcolate: ${ok}${ko ? `, ${ko} da completare a mano` : ""}. Le voci con «≈» sono misurate sulla località vicina: controllale.`, ko > 0);
  } catch (e) { note("Calcolo delle distanze non riuscito: " + (e.message || e) + ". Serve la connessione a internet (app da GitHub).", true); }
  calcoloSIMR = false;
  if (VIEW.v === "param") render("param", 0);
}
function simrTabellaHtml(st) {
  const tab = st.params.KmSIMR || {}, n = (window.SIMR || []).filter((x) => tab[x] && tab[x].km !== null && tab[x].km !== undefined).length;
  return `<section class="sec" id="simrSec"><h2>Distanze dalla sede alle opere SIMR</h2>
  <p class="muted">Km di sola andata dalla sede ENAS di Cagliari, sul percorso più breve. Scegliendo l'opera come destinazione i km si compilano da soli. «≈» = misurata sulla località vicina: controlla il numero.</p>
  <p style="display:flex;gap:10px;flex-wrap:wrap;align-items:center"><button class="btn pri" data-act="simrtutte">Calcola tutte le distanze (circa 3–5 minuti)</button><button class="btn" data-act="simrmancanti">Calcola solo le mancanti</button><button class="btn" data-act="simrcopia">Copia la tabella per Excel</button><span class="muted" id="simrProg">${n} di ${(window.SIMR || []).length} distanze presenti</span></p>
  <div class="scroll" style="max-height:420px"><table class="t"><thead><tr><th style="text-align:left">Opera</th><th>Km</th><th style="text-align:left">Punto sulla mappa</th></tr></thead><tbody>
  ${(window.SIMR || []).map((x) => { const v = tab[x] || {}; return `<tr><td style="text-align:left">${esc(x)}</td><td><input data-ks="${esc(x)}" inputmode="numeric" style="width:70px" value="${v.km ?? ""}" aria-label="Km ${esc(x)}"></td><td style="text-align:left" class="muted">${esc(v.luogo || (v.km !== undefined && v.km !== null ? "inserita a mano" : ""))}</td></tr>`; }).join("")}
  </tbody></table></div></section>`;
}
async function calcolaKm(d) {
  const st = cur(), mm = st.mesi[VIEW.m], g = mm.giorni[d] || {}, info = $("#kmInfo");
  const sede = sedeKm(st), dest = (g.Tdest || "").trim();
  const msg = (t, err) => { if (info) info.textContent = t; if (err) note(t, true); };
  if (!sede) { msg("Indica prima l'indirizzo della sede in Parametri → «Trasferte: indirizzo della sede di servizio».", true); return; }
  if (!dest) { msg("Scrivi prima la destinazione (meglio con il comune, es. «Diga di Monte Pranu, Tratalias»).", true); return; }
  msg("Calcolo in corso…");
  try {
    const a = await sedeCoord(st), b = await trovaLuogo(dest);
    if (!a) { msg("Indirizzo della sede non trovato: correggilo in Parametri.", true); return; }
    if (!b) { msg("Destinazione non trovata sulla mappa: aggiungi il comune (es. «…, Villanovatulo») oppure scrivi i km a mano.", true); return; }
    const k = await kmTra(a, b); if (!k) { msg("Nessun percorso stradale trovato.", true); return; }
    const j = { routes: new Array(k.n) };
    const km = k.km;
    const gg = (mm.giorni[d] = mm.giorni[d] || {});
    kmCache[kmKey(sede, dest)] = km; try { localStorage.setItem("cartellino-km", JSON.stringify(kmCache)); } catch (e) {}
    gg.Tkm = km; gg.TkmInfo = `${km} km, sola andata dalla sede, percorso più breve`;
    tocca(mm, d); markMonth(VIEW.m); store.nuovo = false;
    refreshMonth(); disegnaPannello(true);
    note(`Trasferta del ${d}: ${km} km dalla sede (percorso più breve).`);
  } catch (e) {
    msg("Calcolo dei km non riuscito: " + (e.message || e) + ". Controlla la connessione oppure scrivi i km a mano.", true);
  }
}
async function act(v) {
  if (v === "clearmonth") { if (VIEW.v === "mese") cancellaMese(VIEW.m); else note("Apri prima il mese da cancellare, poi scegli di nuovo «Cancella i dati del mese».", true); return; }
  if (v === "clearyear") { cancellaAnno(); return; }
  if (v === "timbra") { timbraOra(); return; }
  if (v === "ui") { setUI2(!UI2()); note(UI2() ? "Interfaccia semplice attiva." : "Interfaccia classica attiva.", false, [["Annulla", () => { setUI2(!UI2()); route(); }]]); route(); return; }
  if (v === "drivestop") { if (window.Drive) Drive.scollega(); render("param", 0); return; }
  if (v === "vaioggi") { vaiOggi(); return; }
  if (v === "piugiorni") { codicePiuGiorni(); return; }
  if (v === "gprev" || v === "gnext") { const nd = pannello + (v === "gprev" ? -1 : 1); if (nd >= 1 && nd <= E.daysInMonth(cur().anno, VIEW.m)) { pannello = nd; disegnaPannello(true); } return; }
  if (v === "xadd") { pannelloX[pannello] = true; disegnaPannello(true); const sel = [...document.querySelectorAll((inDock() ? "#dock" : "#dlg") + ' select[data-f^="X"]')].pop(); if (sel) sel.focus(); return; }
  if (v === "xdel") {
    const k = ultimoXdel, st = cur(), mm = st.mesi[VIEW.m], g = mm.giorni[pannello];
    if (g && g.X && g.X[k]) { g.X.splice(k, 1); if (!g.X.length) delete g.X; tocca(mm, pannello); markMonth(VIEW.m); }
    else delete pannelloX[pannello];
    refreshMonth(); disegnaPannello(true); return;
  }
  if (v === "dchiudi") { chiudiDock(); return; }
  if (v === "calckm") { calcolaKm(pannello); return; }
  if (v === "simrtutte" || v === "simrmancanti") { calcolaTuttiSIMR(v === "simrmancanti"); return; }
  if (v === "simrcopia") {
    const st = cur(), tab = st.params.KmSIMR || {};
    const txt = (window.SIMR || []).map((x) => `${x}\t${tab[x] && tab[x].km !== null && tab[x].km !== undefined ? tab[x].km : ""}`).join("\n");
    try { await navigator.clipboard.writeText(txt); note("Tabella copiata: in Excel, foglio Trasferte, seleziona la cella AP5 della tabella «Distanze opere SIMR» e incolla."); }
    catch (e) { dialog(`<h2>Copia la tabella</h2><p class="muted">Seleziona tutto il testo e copialo (CTRL+C).</p><textarea style="width:100%;height:260px">${esc(txt)}</textarea>`, [["Chiudi", null, true]]); }
    return;
  }
  if (v === "gcanc") { cancellaTimbrature(pannello); return; }
  if (v === "gripr") { ripristinaTimbrature(pannello); return; }
  if (v === "vtab" || v === "vcal") { try { localStorage.setItem("cartellino-vista", v === "vcal" ? "cal" : "tab"); } catch (e) {} const g = document.querySelector(".mgrid"); if (g) { g.classList.toggle("vcal", v === "vcal"); g.classList.toggle("vtab", v === "vtab"); } document.querySelectorAll(".vsw button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.act === v)); return; }
  if (v === "gchiudi") { $("#dlg").close(); render("mese", VIEW.m); return; }
  if (v === "soloattn") { soloAttn = !soloAttn; $("#days").classList.toggle("solo", soloAttn); $("#kds").classList.toggle("solo", soloAttn); $("#kAttn").classList.toggle("on", soloAttn); return; }
  if (v === "extra") { extraOn = !$("#days").querySelector('th[data-x="E3"]'); render("mese", VIEW.m); return; }
  if (v === "rieall") { const box = document.querySelector('[data-rie="all-p"]'), st = cur(), val = readPicker(box); if (!val) { note("Scegli il secondo giorno di rientro.", true); return; } const from = +$("#rieDa").value; for (let k = from; k <= 12; k++) { st.mesi[k].rientri = val; toccaMese(st.mesi[k]); markMonth(k); } render("anno", 0); note(`Giorni di rientro "${val}" applicati da ${MESI[from - 1].toLowerCase()} a dicembre ${st.anno}.`); }
  else if (v === "xlsx") $("#xlsxIn").click();
  else if (v === "restore") { unisci = false; $("#restoreIn").click(); }
  else if (v === "merge") { unisci = true; $("#restoreIn").click(); }
  else if (v === "send") inviaCopia();
  else if (v === "drive") { if (!window.Drive) note("La sincronizzazione con Google Drive è disponibile nella versione installabile (PWA).", true); else if (Drive.attivo()) Drive.sincronizza(true); else Drive.collega(); }
  else if (v === "backup") save(`Cartellino presenze backup ${new Date().toLocaleDateString("it-IT").replace(/\//g, "-")}.json`, JSON.stringify(store, null, 1));
  else if (v === "export") exportMonth();
  else if (v === "print") stampaMese();
  else if (v === "newyear") creaAnno(Math.max(...Object.keys(store.years).map(Number)) + 1);
}
async function creaAnno(a) {
  const prev = store.years[a - 1];
  let html;
  if (prev) {
    const Y = E.calcYear(prev), MO = E.calcMonte(prev, Y, 12);
    const fe = Math.round(((MO.FER?.L || 0) + (MO.FAP?.L || 0)) * 100) / 100, sd = Math.min(0, Y.months[11].sum.sal);
    html = `<h2>Creare il ${a}?</h2><ul><li>Ferie anni precedenti: <b>${dec(fe)}</b> giorni (residuo ${a - 1})</li><li>Saldo negativo di dicembre ${a - 1}: <b>${hm(sd)}</b></li><li>Banca ore azzerata, permessi annuali pieni, mesi vuoti</li><li>Giorni di rientro come dicembre ${a - 1}: <b>${esc(prev.mesi[12].rientri)}</b></li></ul><p class="muted">Il ${a - 1} resta com'è.${Y.meseRif < 12 ? " Attenzione: dicembre non è ancora compilato." : ""}</p>`;
  } else html = `<h2>Creare il ${a}?</h2><p>Anno vuoto con le regole e i codici del ${store.current}. Ferie anni precedenti, saldo iniziale e banca ore si impostano nel monte ore e nei parametri.</p>`;
  const ok = await dialog(html, [["Annulla", null], ["Crea il " + a, true, true]]);
  if (!ok) return;
  const y = prev ? newYear(a, prev) : newYear(a);
  if (!prev) { const c = cur(); y.params = clone(c.params); y.params.SaldoIniziale = 0; y.params.BancaIniziale = 0; y.codes = clone(c.codes); y.fest = clone(c.fest); }
  store.years[a] = y; store.current = a; store.nuovo = false;
  markDirty("y" + a); for (let m = 1; m <= 12; m++) markMonth(m);
  location.hash = "anno"; route(); note(`Anno ${a} creato. Imposta qui sotto i giorni di rientro se cambiano.`);
}
let downloads;
async function save(name, data) {
  downloads = downloads === undefined ? (window.claude ? await window.claude.use("downloads").catch(() => null) : null) : downloads;
  if (!downloads) {
    if (window.claude) { note("Il salvataggio di file non è disponibile qui: apri l'app su claude.ai da computer.", true); return; }
    /* versione PWA: scarica il file dal browser */
    const type = name.endsWith(".json") ? "application/json" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const url = URL.createObjectURL(new Blob([data], { type })), a = document.createElement("a");
    a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
    if (name.endsWith(".json")) { try { localStorage.setItem(LS + ":backup", String(Date.now())); } catch (e) {} }
    note("File scaricato: " + name); return;
  }
  try { await downloads.save({ filename: name, data }); note("File salvato: " + name); }
  catch (e) { if (e && e.code !== "declined") note("File non salvato (" + (e.message || e.code) + ").", true); }
}
$("#restoreIn").addEventListener("change", async (ev) => {
  const f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
  let inc;
  try { inc = JSON.parse(await f.text()); if (!inc.years) throw new Error("file non valido"); }
  catch (e) { note("Non riesco a leggere la copia: " + e.message, true); return; }
  if (unisci) { unisciCopia(inc, f.name); return; }
  const ok = await dialog(`<h2>Ripristinare la copia?</h2><p>Anni nella copia: ${esc(Object.keys(inc.years).join(", "))}. <b>Sostituiscono</b> quelli attuali con lo stesso anno.</p><p class="muted">Per aggiungere solo le timbrature nuove senza perdere quelle di questo dispositivo usa invece «Unisci una copia (sincronizza)».</p>`, [["Annulla", null], ["Ripristina", true, true]]);
  if (!ok) return;
  for (const [a, y] of Object.entries(inc.years)) store.years[a] = y;
  store.current = +Object.keys(inc.years).sort().pop(); store.nuovo = false; markAll(); route(); note("Copia ripristinata.");
});

/* ---------- sincronizzazione tra dispositivi: invia e unisci ---------- */
let unisci = false;
async function inviaCopia() {
  const ora = new Date(), nome = `Cartellino presenze ${ora.toLocaleDateString("it-IT").replace(/\//g, "-")} ${String(ora.getHours()).padStart(2, "0")}.${String(ora.getMinutes()).padStart(2, "0")}.json`;
  const testo = JSON.stringify(store);
  try {
    const file = new File([testo], nome, { type: "application/json" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "Cartellino presenze", text: "Copia del cartellino da unire sull'altro dispositivo (Altro… → Unisci una copia)." });
      try { localStorage.setItem(LS + ":backup", String(Date.now())); } catch (e) {}
      note("Copia inviata. Sull'altro dispositivo apri il file con «Altro… → Unisci una copia (sincronizza)».");
      return;
    }
  } catch (e) { if (e && e.name === "AbortError") return; }
  await save(nome, testo);
  note("Copia salvata come file. Spostala sull'altro dispositivo (email, OneDrive, Google Drive…) e aprila con «Altro… → Unisci una copia (sincronizza)».");
}
function unisciDati(inc) {
  const riepilogo = [];
  let nGiorni = 0, nMesi = 0, nAnni = 0;
  for (const [a, R] of Object.entries(inc.years)) {
    const L = store.years[a];
    if (!L) { store.years[a] = R; nAnni++; riepilogo.push(`anno ${a} aggiunto`); markDirty("y" + a); for (let m = 1; m <= 12; m++) markDirty("y" + a + "m" + String(m).padStart(2, "0")); continue; }
    if ((R.mody || 0) > (L.mody || 0)) { for (const k of ["params", "codes", "fest", "monte"]) if (R[k]) L[k] = R[k]; L.mody = R.mody; riepilogo.push(`impostazioni ${a}`); markDirty("y" + a); }
    for (let m = 1; m <= 12; m++) {
      const Lm = L.mesi[m], Rm = R.mesi && R.mesi[m]; if (!Rm) continue;
      let cambiato = false;
      if ((Rm.modm || 0) > (Lm.modm || 0)) { Lm.rientri = Rm.rientri; Lm.banca = Rm.banca; if (Rm.sap) Lm.sap = Rm.sap; Lm.modm = Rm.modm; cambiato = true; }
      else if (Rm.sap && !Lm.sap) { Lm.sap = Rm.sap; cambiato = true; }
      const giorni = new Set([...Object.keys(Rm.giorni || {}), ...Object.keys(Rm.mod || {}), ...Object.keys(Lm.giorni), ...Object.keys(Lm.mod || {})]);
      for (const d of giorni) {
        const tl = (Lm.mod && Lm.mod[d]) || 0, tr = (Rm.mod && Rm.mod[d]) || 0;
        const lv = Lm.giorni[d], rv = Rm.giorni && Rm.giorni[d];
        const prendi = tr > tl || (tr === 0 && tl === 0 && !lv && rv);
        if (!prendi || JSON.stringify(lv || null) === JSON.stringify(rv || null)) continue;
        if (rv) Lm.giorni[d] = clone(rv); else delete Lm.giorni[d];
        (Lm.mod = Lm.mod || {})[d] = tr; nGiorni++; cambiato = true;
      }
      if (cambiato) { nMesi++; markDirty("y" + a + "m" + String(m).padStart(2, "0")); }
    }
  }
  return { nGiorni, nMesi, nAnni };
}
function unisciCopia(inc, nome) {
  const prima = clone(store);
  const { nGiorni, nMesi, nAnni } = unisciDati(inc);
  store.nuovo = false; saveLocal(); flush(); route();
  const msg = nGiorni || nMesi || nAnni ? `Copia unita: ${nGiorni} ${nGiorni === 1 ? "giorno aggiornato" : "giorni aggiornati"}${nAnni ? `, ${nAnni} ${nAnni === 1 ? "anno aggiunto" : "anni aggiunti"}` : ""}. Per ogni giorno è stata tenuta la versione modificata più di recente.` : "Nessuna differenza: questo dispositivo ha già tutti i dati della copia.";
  note(msg, false, [["Annulla", () => { store = prima; markAll(); route(); note("Unione annullata."); }]]);
}


/* importazione dal file Excel del cartellino (v2.x) */
$("#xlsxIn").addEventListener("change", async (ev) => {
  const f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
  if (!window.XLSX) { note("Il lettore Excel non si è caricato: ricarica la pagina.", true); return; }
  try {
    note("Lettura del file Excel…");
    const wb = XLSX.read(await f.arrayBuffer(), { cellFormula: true, cellNF: false, bookVBA: false });
    const { anno, y, nMesi } = window.XlsImport.fromWorkbook(wb, newYear, store.current);
    note("");
    const ok = await dialog(`<h2>Importare l'anno ${anno}?</h2><p>Trovati ${nMesi} mesi compilati, ${y.codes.length} codici giustificativo e il monte ore.${store.years[anno] ? ` <b>Sostituisce i dati ${anno} già presenti nell'app.</b>` : ""}</p>`, [["Annulla", null], ["Importa", true, true]]);
    if (!ok) return;
    const ora = Date.now(); y.mody = ora;
    for (const mm of Object.values(y.mesi)) { mm.modm = ora; mm.mod = {}; for (const d of Object.keys(mm.giorni)) mm.mod[d] = ora; }
    store.years[anno] = y; store.current = anno; store.nuovo = false; markAll(); location.hash = "anno"; route(); note(`Anno ${anno} importato dal file Excel: ${nMesi} mesi.`);
  } catch (e) { note("Non riesco a leggere il file Excel: " + e.message, true); }
});

/* stampa / PDF del mese su A4, con il confronto con il saldo SAP */
function stampaMese() {
  const st = cur(), Y = E.calcYear(st), m = VIEW.v === "mese" ? VIEW.m : Y.meseRif, mr = Y.months[m - 1], s = mr.sum;
  const ext = mr.days.some((r) => r.inp && ["L", "M", "N", "O"].some((f) => r.inp[f] !== undefined));
  const camp = ext ? CAMPI : CAMPI.slice(0, 4);
  const v = (x) => (x ? hm(x) : ""), sv = (x) => (x ? sgn(x) : "");
  let nSap = 0, nDiff = 0;
  const righe = mr.days.map((r) => {
    const x = stato(st, m, r), i = r.inp || {}, sap0 = sapDi(st, m, r.d), sap = sap0 && (r.dov || sap0[0] || sap0[1] || r.sg) ? sap0 : null;
    const sapTot = sap ? sap[0] + sap[1] : null, diff = sap ? r.sg - sapTot : 0;
    if (sap) { nSap++; if (diff) nDiff++; }
    const cod = (r.D ? esc(r.D) + (i.F !== undefined ? ` ${hhmm(i.F)}–${hhmm(i.G)}` : "") : "") + (i.X || []).map((x) => `<br>${esc(x.D || "?")} ${hhmm(x.F)}–${hhmm(x.G)}`).join("");
    const corta = (a) => { a = a.replace(/^⚠\s*/, "! ").replace(/ – timbrare .*$/, "").replace(/ entro il mese successivo$/, ""); return a.length > 70 ? a.slice(0, 68) + "…" : a; };
    const note = x.note.filter((a) => !a.startsWith("⚠ Diverso da SAP")).map((a) => esc(corta(a))).join("; ");
    return `<tr class="${r.dov === 0 ? "off" : ""}${diff ? " diff" : ""}${x.attn && !diff ? " attn" : ""}">
      <td class="l"><b>${r.d}</b> ${r.ggNome}${r.rie && r.dov ? " R" : ""}</td><td class="l">${cod}</td>
      ${camp.map(([f]) => `<td>${hhmm(i[f])}</td>`).join("")}
      <td>${v(r.dov)}</td><td>${v(r.prest)}</td><td>${sv(r.sm)}</td><td>${sv(r.sp)}</td><td><b>${sv(r.sg)}</b></td>
      <td>${sap ? sgn(sapTot) : ""}</td><td>${sap && diff ? sgn(diff) : sap ? "=" : ""}</td><td>${r.buono ? "✔" : ""}</td><td class="l n">${note}</td></tr>`;
  }).join("");
  const MO = E.calcMonte(st, Y, m);
  const monte = ["FAP", "FER", "FEO", "FSO", "GRA", "PEP", "ASS", "HGG", "ORS", "BOR", "PNR"].filter((c) => MO[c]).map((c) => { const r = MO[c]; const br = (st.codes.find((k) => k.cod === c) || {}).breve || r.des; return `<tr><td class="l">${c} – ${esc(br)}</td><td>${dec(r.H)}</td><td>${r.uni === "ore" ? hmDec(r.J) : dec(r.J)}</td><td>${r.uni === "ore" ? hmDec(r.K) : dec(r.K)}</td><td><b>${r.uni === "ore" ? hmDec(r.L) : dec(r.L)}</b></td><td class="l">${esc(r.uni)}</td></tr>`; }).join("");
  const ora = new Date().toLocaleString("it-IT", { dateStyle: "short", timeStyle: "short" });
  let el = $("#stampa"); if (!el) { el = document.createElement("div"); el.id = "stampa"; document.body.append(el); }
  el.innerHTML = `<header><h1>Cartellino presenze – ${MESI[m - 1]} ${st.anno}</h1><p>Rientri: ${esc(st.mesi[m].rientri)} · dovuto ${E.tm(st.params.DovutoMe)} nei giorni di rientro, ${E.tm(s.dovNR)} negli altri${nSap ? ` · confronto con SAP su ${nSap} giorni: ${nDiff ? `<b>${nDiff} ${nDiff === 1 ? "differenza" : "differenze"}</b>` : "nessuna differenza"}` : " · saldi SAP non presenti (importa il PDF SAP del mese per il confronto)"}</p></header>
  <table class="g"><thead><tr><th class="l">Giorno</th><th class="l">Giustificativo</th>${camp.map(([, l]) => `<th>${l}</th>`).join("")}<th>Dovuto</th><th>Timbr.</th><th>Saldo matt.</th><th>Saldo pom.</th><th>Saldo giorno</th><th>SAP</th><th>Diff.</th><th>Buono</th><th class="l">Note</th></tr></thead><tbody>${righe}</tbody></table>
  <div class="due"><table class="r"><tbody>
    <tr><td class="l">Ore dovute</td><td>${hm(s.dov)}</td></tr><tr><td class="l">Ore timbrate</td><td>${hm(s.prest)}</td></tr>
    <tr><td class="l">Ore in eccesso / in meno</td><td>${hm(s.ecc)} / ${hm(s.deb)}</td></tr><tr><td class="l">Saldo negativo riportato</td><td>${hm(s.prev)}</td></tr>
    <tr class="t"><td class="l">SALDO DEL MESE</td><td>${sgn(s.sal)}</td></tr><tr><td class="l">Banca ore / straordinario</td><td>${hm(s.banca)} / ${hm(s.str)}</td></tr>
    <tr><td class="l">ADG · PNR · PNR da recuperare</td><td>${hm(s.adg)} · ${hm(s.pnr)} · ${hm(s.prr)}</td></tr><tr><td class="l">Buoni pasto</td><td>${s.buoni}</td></tr></tbody></table>
    <table class="r"><thead><tr><th class="l">Monte ore a fine mese</th><th>Maturati</th><th>Nel mese</th><th>Da gennaio</th><th>Residui</th><th class="l"></th></tr></thead><tbody>${monte}</tbody></table></div>
  <footer>Righe evidenziate: saldo diverso da SAP (grigio scuro) o giorno da controllare (grigio chiaro). Generato il ${ora} con l'app Cartellino presenze.</footer>`;
  /* il rapporto resta pronto per la stampa finché non cambi pagina: su alcuni telefoni la stampa parte dopo
     che window.print() è già tornato, e togliere subito il rapporto farebbe stampare la schermata dell'app */
  el.classList.add("pronta"); document.body.classList.add("printing");
  setTimeout(() => { try { window.print(); } catch (e) { note("La stampa non è disponibile qui: apri l'app dal suo link per stampare o salvare in PDF.", true); } }, 80);
}

/* esportazione del mese in Excel (solo valori) */
function exportMonth() {
  if (!window.XLSX) { note("Il modulo Excel non si è caricato: ricarica la pagina.", true); return; }
  const st = cur(), Y = E.calcYear(st), m = VIEW.v === "mese" ? VIEW.m : Y.meseRif, mr = Y.months[m - 1], s = mr.sum;
  const rows = [[`Cartellino presenze ${MESI[m - 1]} ${st.anno}`], [`Rientri: ${st.mesi[m].rientri}`], [],
    ["Giorno", "Gg", "Festività", "Cod.", "Dalle", "Alle", "E1", "U1", "E2", "U2", "E3", "U3", "E4", "U4", "Rimb. pasto", "Dovuto", "Pausa", "Timbrato", "Saldo mattina", "Saldo pomeriggio", "Saldo giorno", "ADG", "PNR", "Buono", "Uscita prevista", "Note"]];
  for (const r of mr.days) { const i = r.inp || {}; rows.push([r.d, r.ggNome, r.fest, [r.D, ...(i.X || []).map((x) => `${x.D} ${hhmm(x.F)}-${hhmm(x.G)}`)].filter(Boolean).join(" + "), hhmm(i.F), hhmm(i.G), ...CAMPI.map(([f]) => hhmm(i[f])), i.P ? "sì" : "", r.dov ? hm(r.dov) : "", r.pausaShow !== null ? hm(r.pausaShow) : "", r.prest ? hm(r.prest) : "", r.sm ? hm(r.sm) : "", r.sp ? hm(r.sp) : "", r.sg ? hm(r.sg) : "", r.adgt ? hm(r.adgt) : "", r.pnr ? hm(r.pnr) : "", r.buono ? 1 : "", r.uscitaPrevista !== null ? hhmm(r.uscitaPrevista) : "", r.anomalie.join("; ")]); }
  rows.push([], ["Riepilogo"], ["Ore dovute", hm(s.dov)], ["Ore timbrate", hm(s.prest)], ["Ore in eccesso", hm(s.ecc)], ["Ore in meno", hm(s.deb)], ["Saldo negativo riportato", hm(s.prev)], ["SALDO MESE", hm(s.sal)], ["Banca ore", hm(s.banca)], ["Straordinario", hm(s.str)], ["ADG", hm(s.adg)], ["PNR", hm(s.pnr)], ["PNR da recuperare", hm(s.prr)], ["Buoni pasto", s.buoni]);
  const MO = E.calcMonte(st, Y, m);
  const mrow = [[`Monte ore a fine ${MESI[m - 1]} ${st.anno}`], [], ["Codice", "Descrizione", "Unità", "Maturati", "Nel mese", "Totale da gennaio", "Residui"]];
  for (const r of Object.values(MO)) mrow.push([r.cod, r.des, r.uni, r.H ?? "", r.J, r.K, r.L ?? ""]);
  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.aoa_to_sheet(rows); ws1["!cols"] = [{ wch: 7 }, { wch: 4 }, { wch: 14 }, { wch: 6 }, ...Array(10).fill({ wch: 7 }), { wch: 6 }, ...Array(10).fill({ wch: 8 }), { wch: 9 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, ws1, `${MESI[m - 1]} ${st.anno}`);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(mrow), "Monte ore");
  const out = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  save(`Cartellino presenze ${MESI[m - 1]} ${st.anno}.xlsx`, out);
}


/* ================= sincronizzazione con Google Drive (solo PWA) =================
   Un solo file, "cartellino-presenze.json", nella cartella nascosta dell'app sul Drive dell'utente (appDataFolder):
   a ogni sincronizzazione si scarica, si unisce giorno per giorno e si RISCRIVE lo stesso file (nessuna copia in più). */
window.Drive = (() => {
  if (!window.PWA) return null;
  const SCOPE = "https://www.googleapis.com/auth/drive.appdata", NOME = "cartellino-presenze.json";
  const K = "cartellino-drive";
  let cfg = {}; try { cfg = JSON.parse(localStorage.getItem(K) || "{}"); } catch (e) {}
  const salvaCfg = () => { try { localStorage.setItem(K, JSON.stringify(cfg)); } catch (e) {} };
  const clientId = () => (window.CARTELLINO_CONFIG && window.CARTELLINO_CONFIG.googleClientId) || cfg.clientId || "";
  let token = cfg.token && cfg.scade > Date.now() + 60000 ? cfg.token : null, tc = null, inCorso = false, inAttesa = false, timer = null, stato = "", muto = false;
  const pronto = () => !!(window.google && google.accounts && google.accounts.oauth2);
  function mostra(s, err) {
    stato = s; const b = $("#drive"); if (!b) return;
    b.hidden = !cfg.attivo; b.textContent = s; b.classList.toggle("err", !!err);
    let bar = $("#driveBar");
    const serveTocco = cfg.attivo && /tocca per sincronizzare/.test(s);
    if (serveTocco && !bar) { bar = document.createElement("button"); bar.id = "driveBar"; bar.className = "drivebar"; bar.type = "button"; bar.textContent = "☁ Tocca qui per aggiornare da Google Drive (timbrature dall'altro dispositivo)"; $("#msg").before(bar); }
    if (bar) bar.hidden = !serveTocco;
    const w = $("#who"); if (w) w.textContent = cfg.attivo ? "· sincronizzato con Google Drive" : "· dati solo su questo dispositivo";
    const p = $("#driveStato"); if (p) p.textContent = s;
  }
  function chiediToken(interattivo) {
    return new Promise((ok, ko) => {
      if (!clientId()) return ko(new Error("manca l'ID client Google"));
      if (!pronto()) return ko(new Error("il servizio di accesso Google non si è caricato (serve internet)"));
      tc = google.accounts.oauth2.initTokenClient({
        client_id: clientId(), scope: SCOPE,
        callback: (r) => {
          if (r.error) return ko(new Error(r.error_description || r.error));
          token = r.access_token; cfg.token = token; cfg.scade = Date.now() + (r.expires_in || 3600) * 1000; salvaCfg(); ok(token);
        },
        error_callback: (e) => ko(new Error(e && e.type === "popup_closed" ? "accesso annullato" : e && e.type === "popup_failed_to_open" ? "il browser ha bloccato la finestra di Google" : (e && e.message) || "accesso non riuscito")),
      });
      tc.requestAccessToken({ prompt: interattivo && !cfg.consenso ? "consent" : "" });
    });
  }
  async function api(url, opt = {}) {
    const r = await fetch(url, Object.assign({}, opt, { headers: Object.assign({ Authorization: "Bearer " + token }, opt.headers || {}) }));
    if (r.status === 401) { token = null; cfg.token = null; salvaCfg(); throw Object.assign(new Error("accesso scaduto"), { scaduto: true }); }
    if (!r.ok) throw new Error("Google Drive ha risposto " + r.status);
    return r;
  }
  async function trova() {
    if (cfg.fileId) return cfg.fileId;
    const r = await api("https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&fields=files(id,modifiedTime)&q=" + encodeURIComponent(`name='${NOME}'`));
    const f = (await r.json()).files || [];
    cfg.fileId = f.length ? f[0].id : null; salvaCfg(); return cfg.fileId;
  }
  async function scarica(id) {
    try { return await (await api(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`)).json(); }
    catch (e) { if (/404/.test(e.message)) { cfg.fileId = null; salvaCfg(); return null; } throw e; }
  }
  async function carica(id, testo) {
    if (id) { await api(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: testo }); return id; }
    const b = "cartellino" + Math.random().toString(36).slice(2);
    const corpo = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: NOME, parents: ["appDataFolder"] })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${testo}\r\n--${b}--`;
    const r = await api("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", { method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + b }, body: corpo });
    cfg.fileId = (await r.json()).id; salvaCfg(); return cfg.fileId;
  }
  /* scarica → unisce → riscrive lo stesso file */
  async function sincronizza(interattivo) {
    if (!cfg.attivo) return;
    if (inCorso) { inAttesa = true; return; }
    inCorso = true; clearTimeout(timer);
    try {
      if (token && cfg.scade && cfg.scade < Date.now() + 60000) token = null;
      if (!token) {
        if (!interattivo || interattivo === "muto") { mostra("☁ Drive: tocca per sincronizzare"); return; }
        await chiediToken(true); cfg.consenso = true; salvaCfg();
      }
      mostra("☁ Drive: sincronizzazione…");
      let id = await trova(), n = 0;
      if (id) {
        const remoto = await scarica(id);
        if (remoto && remoto.years) {
          muto = true; let r; try { r = unisciDati(remoto); } finally { muto = false; } n = r.nGiorni + r.nAnni;
          if (n) { store.nuovo = false; try { localStorage.setItem(LS, JSON.stringify(store)); } catch (e) {} flush(); if (!pannello || inDock()) route(); }
        }
        id = cfg.fileId;
      }
      await carica(id, JSON.stringify(store));
      cfg.ultima = Date.now(); salvaCfg();
      const ora = new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
      mostra(`☁ Drive: sincronizzato alle ${ora}`);
      if (n && interattivo !== "muto") note(`Google Drive: ${n} ${n === 1 ? "giorno aggiornato" : "giorni aggiornati"} dall'altro dispositivo.`);
    } catch (e) {
      mostra(e.scaduto ? "☁ Drive: tocca per sincronizzare" : "☁ Drive: errore, tocca per riprovare", !e.scaduto);
      if (interattivo === true && !(e.message || "").includes("annullato")) note("Sincronizzazione con Google Drive non riuscita: " + e.message + ".", true);
    } finally {
      inCorso = false;
      if (inAttesa) { inAttesa = false; timer = setTimeout(() => sincronizza(false), 1500); }
    }
  }
  function modificato() { if (muto) return; if (!cfg.attivo || inCorso) { if (inCorso) inAttesa = true; return; } clearTimeout(timer); mostra("☁ Drive: modifiche da inviare…"); timer = setTimeout(() => sincronizza(false), 4000); }
  async function collega() {
    if (!clientId()) { note("Per collegare Google Drive inserisci prima l'ID client in Parametri → Sincronizzazione con Google Drive.", true); location.hash = "parametri"; return; }
    cfg.attivo = true; salvaCfg(); await sincronizza(true);
    if (!token) { cfg.attivo = false; salvaCfg(); mostra(""); return; }
    note("Google Drive collegato: d'ora in poi le timbrature si sincronizzano da sole quando l'app è aperta.");
  }
  function scollega() {
    if (token && pronto()) try { google.accounts.oauth2.revoke(token, () => {}); } catch (e) {}
    cfg = { clientId: cfg.clientId }; token = null; salvaCfg(); mostra(""); note("Google Drive scollegato. La copia resta sul tuo Drive finché non scolleghi l'app anche dalle impostazioni dell'account Google.");
  }
  function avvio() {
    if (!cfg.attivo) return;
    mostra(token ? "☁ Drive" : "☁ Drive: tocca per sincronizzare");
    const vai = () => sincronizza("muto");
    if (pronto()) vai(); else { let k = 0; const t = setInterval(() => { if (pronto() || ++k > 20) { clearInterval(t); vai(); } }, 500); }
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") sincronizza("muto"); });
    addEventListener("online", () => sincronizza("muto"));
    setInterval(() => { if (document.visibilityState === "visible" && token) sincronizza("muto"); }, 120000);
  }
  /* l'accesso Google dura circa un'ora: al primo tocco successivo nell'app lo si rinnova (serve un gesto dell'utente) */
  let ultimoTentativo = 0;
  document.addEventListener("click", (ev) => {
    if (!cfg.attivo || token || inCorso || Date.now() - ultimoTentativo < 60000 || ev.target.id === "drive" || ev.target.id === "driveBar" || ev.target.closest("#dlg")) return;
    ultimoTentativo = Date.now(); sincronizza("gesto");
  }, true);
  return { sincronizza, modificato, collega, scollega, avvio, attivo: () => !!cfg.attivo, clientId, setClientId: (v) => { cfg.clientId = v.trim(); cfg.fileId = null; salvaCfg(); }, stato: () => stato, ultima: () => cfg.ultima };
})();
document.addEventListener("click", (ev) => { if ((ev.target.id === "drive" || ev.target.id === "driveBar") && window.Drive) Drive.sincronizza(true); });

load();
if (window.Drive) Drive.avvio();
/* se l'app resta aperta a cavallo della mezzanotte, il riquadro "Oggi" passa al nuovo giorno */
let giornoVisto = new Date().toDateString();
setInterval(() => {
  const g = new Date().toDateString();
  if (g === giornoVisto) return;
  giornoVisto = g;
  if (document.activeElement && document.activeElement.matches("input, select")) return;
  if (!pannello || inDock()) route();
}, 60000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && new Date().toDateString() !== giornoVisto) { giornoVisto = new Date().toDateString(); if (!pannello || inDock()) route(); } });

/* Interfaccia semplificata ("nuova"): finestra del giorno a domanda, permesso con orari già compilati,
   cose da sistemare, consuntivo del mese, barra in basso sul telefono.
   Caricato prima di app.js: qui solo funzioni e ascoltatori, che usano le variabili di app.js quando vengono chiamati. */

function UI2() { try { return localStorage.getItem("cartellino-ui") !== "classica"; } catch (e) { return true; } }
function setUI2(on) { try { localStorage.setItem("cartellino-ui", on ? "nuova" : "classica"); } catch (e) {} document.body.classList.toggle("u2", on); }
const u2scelta = {}, u2bozza = {}, u2classica = {};
function u2Attivo(d) { return UI2() && !u2classica[d]; }

const U2_SCELTE = [
  ["normale", "Giornata normale", "Solo timbrature, niente da giustificare", '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>', "var(--pri)"],
  ["permesso", "Esco prima / permesso a ore", "PEP, ferie a ore, PNR… orari compilati da soli", '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', "#b45309"],
  ["trasferta", "Trasferta", "Destinazione, km, pasto e indennità", '<path d="M3 17h13l3-5h2"/><circle cx="7" cy="18" r="2"/><circle cx="16" cy="18" r="2"/><path d="M5 17V9h8l3 3"/>', "var(--grn)"],
  ["servizio", "Uscita di servizio", "SER: conta come lavoro", '<rect x="4" y="7" width="16" height="12" rx="2"/><path d="M9 7V5h6v2"/>', "#6a5acd"],
  ["assente", "Assente tutto il giorno", "Ferie, L. 104, malattia… senza orari", '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>', "var(--soft)"],
];
const u2Codice = (st, c) => st.codes.find((k) => k.cod === c);
const u2Tipo = (st, c) => (u2Codice(st, c) || {}).tipo;
const u2Ore = (st, c) => ["O", "GO", "P"].includes(u2Tipo(st, c)) && c !== "SER" && c !== "MIS";
function u2Inferisci(st, i) {
  if (haMIS(i)) return "trasferta";
  if (i.D === "SER" || (i.X || []).some((x) => x && x.D === "SER")) return "servizio";
  if (i.D && u2Tipo(st, i.D) === "G") return "assente";
  if ((i.D && u2Ore(st, i.D)) || (i.X || []).some((x) => x && x.D && u2Ore(st, x.D))) return "permesso";
  return "normale";
}
const u2Ord = ["H", "I", "J", "K", "L", "M", "N", "O"];
function u2UltimaUscita(i) { const ult = u2Ord.filter((f) => i[f] !== undefined).pop(); return ult && "IKMO".includes(ult) ? i[ult] : undefined; }
const u2Ora = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
const u2In = (k, l, v, extra) => `<label class="pf"><span>${l}</span><input class="tm u2t${v !== undefined && v !== null ? " v" : ""}" inputmode="numeric" maxlength="5" placeholder="--:--" data-u2f="${k}" value="${hhmm(v)}" ${extra || ""}></label>`;

/* permesso/servizio/trasferta già salvato nel giorno: in D (dalle/alle) o in una riga X */
function u2Salvato(st, i, filtro) {
  if (i.D && filtro(i.D)) return { D: i.D, F: i.F, G: i.G, dove: "D" };
  const k = (i.X || []).findIndex((x) => x && x.D && filtro(x.D));
  return k >= 0 ? { D: i.X[k].D, F: i.X[k].F, G: i.X[k].G, dove: k } : null;
}
function u2Bozza(st, d, r, i, filtro, codDef) {
  const s = u2Salvato(st, i, filtro), b = (u2bozza[d] = u2bozza[d] || {});
  if (b.sc !== u2scelta[d]) { b.sc = u2scelta[d]; b.cod = s ? s.D : codDef; b.F = s ? s.F : u2UltimaUscita(i); b.G = s ? s.G : r.uscitaPrevista ?? undefined; b.salvato = !!s; }
  return b;
}
/* anteprima: applica la bozza su una copia e ricalcola giorno e monte ore */
function u2Anteprima(st, m, d, b, scrivi) {
  const st2 = clone(st), g = (st2.mesi[m].giorni[d] = st2.mesi[m].giorni[d] || {});
  scrivi(g, b);
  const Y2 = E.calcYear(st2), r2 = Y2.months[m - 1].days[d - 1];
  const Y = E.calcYear(st), M1 = E.calcMonte(st, Y, m), M2 = E.calcMonte(st2, Y2, m);
  return { r2, prima: M1[b.cod], dopo: M2[b.cod] };
}
function u2ScriviOrario(cod) {
  return (g, b) => {
    const c = cod || b.cod;
    const k = (g.X || []).findIndex((x) => x && x.D === c);
    if (g.D === c || !g.D || u2Ore(cur(), g.D) && !(cod)) { g.D = c; if (b.F !== undefined) g.F = b.F; else delete g.F; if (b.G !== undefined) g.G = b.G; else delete g.G; }
    else if (k >= 0) { g.X[k].F = b.F; g.X[k].G = b.G; }
    else { g.X = (g.X || []).filter(Boolean); g.X.push({ D: c, F: b.F, G: b.G }); }
  };
}
function u2Sovrapposte(i, F, G) {
  if (F === undefined || G === undefined) return [];
  return [["H", "I"], ["J", "K"], ["L", "M"], ["N", "O"]].filter(([e, u]) => i[e] !== undefined && i[u] !== undefined && Math.min(G, i[u]) - Math.max(F, i[e]) > 0);
}
function u2Cosa(st, a, b, cod, etich) {
  const r2 = a.r2, des = (u2Codice(st, cod) || {}).breve || cod;
  const mo = a.prima && a.dopo && a.prima.L !== null && a.dopo.L !== null;
  const pct = mo && a.dopo.H ? Math.max(0, Math.min(100, (a.dopo.L / a.dopo.H) * 100)) : 0;
  const fin = mo && a.dopo.L < -0.004;
  return `<div class="u2cosa"><b class="u2h">Cosa succede</b>
    <div class="u2two"><div><span>${etich}</span><b>${hm(r2.perm + (r2.xu || []).filter((u) => u.D === cod).reduce((s, u) => s + u.min, 0))} ore</b></div><div><span>Saldo del giorno</span><b class="${r2.sg < 0 ? "neg" : ""}">${r2.sg ? sgn(r2.sg) : "0.00"}</b></div></div>
    ${mo ? `<div class="u2mo${fin ? " fin" : ""}"><span>${esc(des)}</span><span><b>${dec(a.prima.L)}</b> → <b>${dec(a.dopo.L)}</b> ${a.dopo.uni === "ore" ? "ore" : "giorni"}</span></div><div class="bar"><i style="width:${pct}%"></i></div>${fin ? '<p class="u2err">Supera il monte ore: non verrà salvato.</p>' : ""}` : ""}</div>`;
}
function u2PannelloOrario(st, m, d, r, i, x, cfg) {
  const b = u2Bozza(st, d, r, i, cfg.filtro, cfg.codDef);
  if (!b.cod) b.cod = cfg.codDef;
  const chips = cfg.chips ? `<div class="u2l">${cfg.chipsLabel}</div><div class="u2chips">${cfg.chips.map((c) => `<button class="u2chip" data-u2="cod" data-c="${esc(c)}" aria-pressed="${b.cod === c}">${esc(c)}${(u2Codice(st, c) || {}).breve && !(u2Codice(st, c).breve.startsWith(c)) ? " · " + esc(u2Codice(st, c).breve) : ""}</button>`).join("")}
    <select class="u2altri" data-u2sel="cod" aria-label="Altri codici"><option value="">Altri codici…</option>${st.codes.filter((c) => cfg.filtro(c.cod) && !cfg.chips.includes(c.cod)).map((c) => `<option value="${esc(c.cod)}"${b.cod === c.cod ? " selected" : ""}>${esc(c.cod)} – ${esc(c.des)}</option>`).join("")}</select></div>` : "";
  const sov = u2Sovrapposte(i, b.F, b.G);
  const ok = b.cod && b.F !== undefined && b.G !== undefined && b.G > b.F;
  const a = ok ? u2Anteprima(st, m, d, b, u2ScriviOrario(cfg.cod)) : null;
  return `${chips}
    <div class="u2box"><div class="pts">${u2In("F", cfg.lF, b.F)}${u2In("G", cfg.lG, b.G)}</div>
    <p class="muted u2hint">${cfg.hint}</p>
    <div class="u2rap">${x.today ? `<button class="btn" data-u2="adesso">${cfg.adesso}</button>` : ""}${r.uscitaPrevista !== null && r.uscitaPrevista !== undefined && !b.salvato ? `<button class="btn" data-u2="fine">Fino alla fine dell'orario (${hhmm(r.uscitaPrevista)})</button>` : ""}</div></div>
    ${sov.length ? `<div class="u2warn"><b>Le ore ${hhmm(b.F)}–${hhmm(b.G)} sono anche timbrate.</b> Contano come lavorate e il ${esc(b.cod)} non verrebbe scalato. Le ore di ${cfg.nome} non si timbrano.<button class="btn" data-u2="toglitimbr">Togli le timbrature dentro ${cfg.nome === "permesso" ? "il permesso" : "l'uscita"}</button></div>` : cfg.nota ? `<p class="u2note">${cfg.nota}</p>` : ""}
    ${a ? u2Cosa(st, a, b, b.cod, cfg.etich) : ""}
    <div class="u2act">${b.salvato ? `<button class="btn" data-u2="togli">Togli ${cfg.nome === "permesso" ? "il permesso" : cfg.nome === "trasferta" ? "la trasferta" : "l'uscita"}</button>` : ""}<button class="btn pri" data-u2="salva" ${ok ? "" : "disabled"}>${b.salvato ? "Aggiorna" : "Salva"} ${cfg.nome}</button></div>`;
}
function u2Html(st, m, d, r, x, i, nd) {
  const sc = (u2scelta[d] = u2scelta[d] || u2Inferisci(st, i));
  const t = (f, l) => `<label class="pf"><span>${l}</span><input class="tm${i[f] !== undefined ? " v" : ""}" inputmode="numeric" maxlength="5" placeholder="--:--" data-d="${d}" data-f="${f}" value="${hhmm(i[f])}" aria-label="${l} giorno ${d}"></label>`;
  const extra = ["L", "M", "N", "O"].some((f) => i[f] !== undefined) || u2bozza["ext" + d];
  let pan = "";
  if (!r.dov && sc === "normale") pan = "";
  else if (sc === "normale") {
    const cod = i.D || (i.X || []).some((z) => z && z.D);
    pan = `${cod ? `<div class="u2note">Nel giorno c'è ${esc([i.D, ...(i.X || []).map((z) => z && z.D)].filter(Boolean).join(" + "))}.<button class="btn" data-u2="togli">Togli i giustificativi</button></div>` : ""}
      <div class="u2l">Uscite durante l'orario</div><div id="gauto">${giustAuto(st, r)}</div>`;
  } else if (sc === "permesso") {
    const uso = usoCodici(st), base = ["PEP", "FEO", "PNR", "ASS"].filter((c) => u2Codice(st, c));
    const piu = st.codes.filter((c) => u2Ore(st, c.cod) && !base.includes(c.cod) && uso[c.cod]).sort((a, b) => uso[b.cod] - uso[a.cod]).slice(0, 2).map((c) => c.cod);
    pan = u2PannelloOrario(st, m, d, r, i, x, { nome: "permesso", filtro: (c) => u2Ore(st, c), codDef: "PEP", chips: base.concat(piu), chipsLabel: "Che permesso?", lF: "Esco alle", lG: "Permesso fino alle",
      hint: "Già compilati: dall'ultima uscita alla fine dell'orario dovuto. Cambiali solo se rientri prima o esci a un'altra ora.", adesso: "Esco adesso", etich: "Permesso", nota: "Le ore di permesso non si timbrano: niente entrata e uscita per il permesso." });
  } else if (sc === "servizio") {
    pan = u2PannelloOrario(st, m, d, r, i, x, { nome: "uscita di servizio", cod: "SER", filtro: (c) => c === "SER", codDef: "SER", lF: "Esco alle", lG: "Rientro alle",
      hint: "Massimo 7 ore continue; non serve timbrare l'uscita e il rientro.", adesso: "Esco adesso", etich: "Servizio" });
  } else if (sc === "trasferta") {
    if (haMIS(i)) pan = `${trasfBlocco(st, d, i)}<label class="chk"><input type="checkbox" data-d="${d}" data-f="P"${i.P ? " checked" : ""}> Pasto rimborsato</label>
      <details class="u2orari"><summary>Orari della trasferta</summary>${u2PannelloOrario(st, m, d, r, i, x, { nome: "trasferta", cod: "MIS", filtro: (c) => c === "MIS", codDef: "MIS", lF: "Parto alle", lG: "Rientro alle", hint: "La durata si conta dalla timbratura di uscita a quella di rientro.", adesso: "Parto adesso", etich: "Trasferta" })}</details>`;
    else pan = u2PannelloOrario(st, m, d, r, i, x, { nome: "trasferta", cod: "MIS", filtro: (c) => c === "MIS", codDef: "MIS", lF: "Parto alle", lG: "Rientro alle",
      hint: "Dopo il salvataggio scrivi destinazione, km, pasto e indennità.", adesso: "Parto adesso", etich: "Trasferta" });
  } else if (sc === "assente") {
    const base = ["FER", "HGG", "MAL", "FSO", "AGL"].filter((c) => u2Codice(st, c));
    pan = `<div class="u2l">Che giornata?</div><div class="u2chips">${base.map((c) => `<button class="u2chip" data-u2="assente" data-c="${c}" aria-pressed="${i.D === c}">${c} · ${esc((u2Codice(st, c) || {}).breve || "")}</button>`).join("")}
      <select class="u2altri" data-u2sel="assente" aria-label="Altri codici"><option value="">Altri codici…</option>${st.codes.filter((c) => c.tipo === "G" && !base.includes(c.cod)).map((c) => `<option value="${esc(c.cod)}"${i.D === c.cod ? " selected" : ""}>${esc(c.cod)} – ${esc(c.des)}</option>`).join("")}</select></div>
      <p class="muted u2hint">Un tocco basta: la giornata vale ${hm(r.dov)} e scala dal monte ore. Le ferie fino a giugno scalano prima quelle degli anni precedenti.</p>
      ${i.D && u2Tipo(st, i.D) === "G" ? `<div class="u2act"><button class="btn" data-u2="togli">Togli ${esc(i.D)}</button></div>` : ""}`;
  }
  return `<div class="ph"><button class="btn nav" data-act="gprev" aria-label="Giorno precedente" ${d === 1 ? "disabled" : ""}>‹</button>
      <h2>${["Lunedì", "Martedì", "Mercoledì", "Giovedì", "Venerdì", "Sabato", "Domenica"][r.gg - 1]} ${d} ${MESI[m - 1].toLowerCase()} ${st.anno}</h2>
      <button class="btn nav" data-act="gnext" aria-label="Giorno successivo" ${d === nd ? "disabled" : ""}>›</button></div>
    <p class="muted">${r.dov ? `Dovuto ${hm(r.dov)}${r.rie ? " · giorno di rientro" : ""}` : "Giornata non lavorativa"}${r.fest ? ` · ${esc(r.fest)}` : ""}</p>
    <div class="u2grid"><div class="u2col">
      <div class="pblock"><h3>Timbrature</h3>${x.today && r.dov && !r.giust ? timbraBtn(i) : ""}
        <div class="pts">${t("H", "Entrata")}${t("I", "Uscita")}${t("J", "Rientro")}${t("K", "Uscita")}${extra ? t("L", "Entrata 3") + t("M", "Uscita 3") + t("N", "Entrata 4") + t("O", "Uscita 4") : ""}</div>
        ${extra ? "" : '<button class="lnk" data-u2="ext">+ altre timbrature</button>'}</div>
      <div id="pnRes"></div></div>
    <div class="u2col">
      <h3 class="u2q">Com'è andata la giornata?</h3>
      <div class="u2scelte" role="group" aria-label="Com'è andata la giornata">${U2_SCELTE.map(([k, l, s, ic, col]) => `<button class="u2s" data-u2="scelta" data-s="${k}" aria-pressed="${sc === k}"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="${col}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ic}</svg><span><b>${l}</b><small>${s}</small></span></button>`).join("")}</div>
      <div class="u2pan">${pan}</div>
      <p class="u2cl"><button class="lnk" data-u2="classica">Finestra completa (tutti i campi)</button></p>
    </div></div>`;
}
/* salva nel giorno con il controllo del monte ore, poi ridisegna */
function u2SalvaGiorno(d, fn) {
  const st = cur(), mm = st.mesi[VIEW.m];
  const primaG = mm.giorni[d] ? clone(mm.giorni[d]) : null, prima = residuiMonte(st, [VIEW.m]);
  const g = (mm.giorni[d] = mm.giorni[d] || {});
  fn(g); tocca(mm, d);
  if (g.X) { g.X = g.X.filter((z) => z && Object.keys(z).length); if (!g.X.length) delete g.X; }
  if (!Object.keys(g).length) delete mm.giorni[d];
  const msg = superamentoMonte(prima, residuiMonte(st, [VIEW.m]));
  if (msg) { if (primaG) mm.giorni[d] = primaG; else delete mm.giorni[d]; note("Monte ore esaurito. " + msg, true); }
  markMonth(VIEW.m); store.nuovo = false; refreshMonth();
  delete u2bozza[d]; delete u2scelta[d];
  disegnaPannello(true);
  return !msg;
}
function u2Togli(g, filtro) {
  if (g.D && filtro(g.D)) { delete g.D; delete g.F; delete g.G; }
  if (g.X) g.X = g.X.filter((z) => z && !(z.D && filtro(z.D)));
}
document.addEventListener("click", (ev) => {
  const a = ev.target.closest("[data-u2]"); if (!a || !pannello) return;
  const st = cur(), d = pannello, k = a.dataset.u2, b = u2bozza[d] || {};
  const sc = u2scelta[d], filtro = sc === "servizio" ? (c) => c === "SER" : sc === "trasferta" ? (c) => c === "MIS" : (c) => u2Ore(st, c);
  if (k === "scelta") { u2scelta[d] = a.dataset.s; disegnaPannello(true); return; }
  if (k === "ext") { u2bozza["ext" + d] = true; disegnaPannello(true); return; }
  if (k === "classica") { u2classica[d] = true; disegnaPannello(true); return; }
  if (k === "semplice") { delete u2classica[d]; disegnaPannello(true); return; }
  if (k === "cod") { b.cod = a.dataset.c; disegnaPannello(true); return; }
  if (k === "adesso") { b.F = u2Ora(); disegnaPannello(true); return; }
  if (k === "fine") { const Y = E.calcYear(st), r = Y.months[VIEW.m - 1].days[d - 1]; if (r.uscitaPrevista !== null) b.G = r.uscitaPrevista; disegnaPannello(true); return; }
  if (k === "assente") { u2SalvaGiorno(d, (g) => { u2Togli(g, (c) => u2Tipo(st, c) === "G"); g.D = a.dataset.c; delete g.F; delete g.G; }); u2scelta[d] = "assente"; disegnaPannello(true); return; }
  if (k === "togli") { u2SalvaGiorno(d, (g) => { if (sc === "normale") { delete g.D; delete g.F; delete g.G; delete g.X; } else if (sc === "assente") { delete g.D; } else u2Togli(g, filtro); }); return; }
  if (k === "toglitimbr") {
    u2SalvaGiorno(d, (g) => { u2Sovrapposte(g, b.F, b.G).forEach(([e, u]) => { delete g[e]; delete g[u]; }); const v = u2Ord.map((f) => g[f]).filter((z) => z !== undefined); u2Ord.forEach((f) => delete g[f]); u2Ord.slice(0, v.length).forEach((f, j) => (g[f] = v[j])); });
    u2bozza[d] = b; u2scelta[d] = sc; disegnaPannello(true); return;
  }
  if (k === "salva") {
    const keep = { ...b }, cod = sc === "servizio" ? "SER" : sc === "trasferta" ? "MIS" : null;
    const ok = u2SalvaGiorno(d, (g) => u2ScriviOrario(cod)(g, keep));
    if (!ok) { u2bozza[d] = keep; u2scelta[d] = sc; disegnaPannello(true); }
    else { u2scelta[d] = sc; disegnaPannello(true); note(sc === "trasferta" ? "Trasferta salvata: ora scrivi destinazione e km." : `${sc === "servizio" ? "Uscita di servizio" : keep.cod} salvato.`); }
  }
});
document.addEventListener("change", (ev) => {
  const t = ev.target; if (!pannello || !t.closest || !t.closest("#dlg")) return;
  const d = pannello, b = (u2bozza[d] = u2bozza[d] || {});
  if (t.dataset.u2f) { const v = toMin(t.value); if (Number.isNaN(v)) { note("Orario non valido: scrivi ad esempio 14:30 oppure 1430.", true); return; } b[t.dataset.u2f] = v === null ? undefined : v; disegnaPannello(true); return; }
  if (t.dataset.u2sel === "cod" && t.value) { b.cod = t.value; disegnaPannello(true); return; }
  if (t.dataset.u2sel === "assente" && t.value) { const st = cur(), c = t.value; u2SalvaGiorno(d, (g) => { u2Togli(g, (z) => u2Tipo(st, z) === "G"); g.D = c; delete g.F; delete g.G; }); u2scelta[d] = "assente"; disegnaPannello(true); }
});

/* ---------- mese: cose da sistemare e consuntivo ---------- */
function u2FixHtml(st, mr, m, st8) {
  const it = mr.days.map((r, k) => ({ r, x: st8[k] })).filter((o) => o.x.attn);
  if (!it.length) return `<section class="u2fix ok"><h2>Niente da sistemare</h2><p class="muted">Tutti i giorni passati del mese sono a posto.</p></section>`;
  return `<section class="u2fix"><h2>${it.length} ${it.length === 1 ? "cosa" : "cose"} da sistemare</h2><div class="u2fixl">${it.slice(0, 12).map(({ r, x }) => {
    const n = x.note.filter((a) => !INFO(a)); const prima = (n[0] || x.note[0] || "").replace(/^⚠\s*/, "");
    return `<div class="u2fi${x.grave ? " grave" : ""}"><i></i><div><b>${r.ggNome} ${r.d}</b> · ${esc(prima)}${n.length > 1 ? ` <span class="muted">(+${n.length - 1})</span>` : ""}</div><button class="btn" data-giorno="${r.d}">Apri il giorno</button></div>`;
  }).join("")}${it.length > 12 ? `<p class="muted">… e altri ${it.length - 12} giorni: usa il filtro «da controllare».</p>` : ""}</div></section>`;
}
function u2ConsHtml(st, Y, m) {
  const mr = Y.months[m - 1], s = mr.sum, c = E.calcCompensi(st, mr, m), MO = E.calcMonte(st, Y, m);
  const usati = Object.values(MO).filter((r) => r && r.J > 0).map((r) => `${esc(r.cod)} ${dec(r.J)} ${r.uni === "ore" ? "ore" : r.J === 1 ? "g" : "gg"}`);
  const riga = (l, v, cls) => `<div class="u2r"><span>${l}</span><b class="${cls || ""}">${v}</b></div>`;
  return `<section class="sec u2cons"><h2>Consuntivo di ${MESI[m - 1].toLowerCase()}</h2><div class="u2cg">
    <div class="u2cb"><h3>Ore</h3>${riga("Dovute", hm(s.dov))}${riga("Timbrate", hm(s.prest))}${riga("Saldo del mese", s.compilato ? sgn(s.sal) : "—", s.sal < 0 ? "neg" : "")}${riga("Saldo negativo mese prima", s.prev ? hm(s.prev) : "0.00")}${riga("PNR da recuperare · ADG", `${hm(s.prr)} · ${hm(s.adg)}`)}</div>
    <div class="u2cb bp"><h3>Da trovare in busta paga di ${bustaDi(st.anno, m)}</h3>${riga("Straordinario", s.incarico ? `azzerato (incarico)` : `${oreDec(s.str)} ore decimali`)}${riga(`Trasferte (${c.n})`, eu(c.totale))}${c.n ? riga("Ancora da liquidare", c.daLiq > 0 ? eu(c.daLiq) : "✓ niente") : ""}</div>
    <div class="u2cb"><h3>Nel mese</h3>${riga("Buoni pasto", s.buoni)}${riga("Permessi usati", usati.length ? usati.join(" · ") : "nessuno")}${riga("Banca ore", hm(s.banca))}${riga("Rientri", esc(st.mesi[m].rientri || ""))}</div>
  </div></section>`;
}
/* barra in basso sul telefono */
function u2Nav() {
  let n = document.getElementById("u2nav");
  if (!n) { n = document.createElement("nav"); n.id = "u2nav"; n.setAttribute("aria-label", "Sezioni"); document.body.appendChild(n); }
  const v = VIEW.v, t = oggi();
  const ic = { oggi: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', mese: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16"/>', anno: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', trasf: '<path d="M3 17h13l3-5h2"/><circle cx="7" cy="18" r="2"/><circle cx="16" cy="18" r="2"/><path d="M5 17V9h8l3 3"/>', monte: '<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6"/>' };
  const b = (k, l, on, attr) => `<${attr.startsWith("href") ? "a" : "button"} ${attr} class="${on ? "on" : ""}"${on ? ' aria-current="page"' : ""}><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${ic[k]}</svg>${l}</${attr.startsWith("href") ? "a" : "button"}>`;
  const mOggi = cur() && cur().anno === t.y ? t.m : 1;
  n.innerHTML = b("oggi", "Oggi", false, 'data-u2nav="oggi" type="button"') + b("mese", "Mese", v === "mese", `href="#${slug(VIEW.v === "mese" ? VIEW.m : mOggi)}"`) + b("anno", "Anno", v === "anno", 'href="#anno"') + b("trasf", "Trasferte", v === "trasf", 'href="#trasferte"') + b("monte", "Monte ore", v === "monte", 'href="#monte-ore"');
}
document.addEventListener("click", (ev) => {
  const a = ev.target.closest("[data-u2nav]"); if (!a) return;
  vaiOggi(); const t = oggi(); setTimeout(() => { if (VIEW.v === "mese" && VIEW.m === t.m && cur().anno === t.y) apriGiorno(t.d); }, 150);
});

}
