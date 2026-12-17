/* Lettura del cartellino SAP (PDF) – stessa logica della macro ImportaTimbrature */
(function (root) {
  "use strict";
  const MAPPA = { USV: "SER", "M+T": "MIS", FES: "FSO", FOR: "FEO" };
  const isOra = (s) => /^\d{1,2}:\d{2}$/.test(s || "");
  const toMin = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  const durata = (a, b) => (isOra(a) && isOra(b) ? toMin(b) - toMin(a) : 0);

  /* testo del PDF riga per riga (gli elementi con la stessa altezza formano una riga) */
  async function pdfLines(pdfjsLib, data) {
    const doc = await pdfjsLib.getDocument({ data }).promise;
    const lines = [], righe = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const rows = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const x = it.transform[4], y = it.transform[5];
        let row = rows.find((r) => Math.abs(r.y - y) < 2.5);
        if (!row) { row = { y, items: [] }; rows.push(row); }
        row.items.push({ x, s: it.str, w: it.width || 0 });
      }
      rows.sort((a, b) => b.y - a.y);
      for (const r of rows) { r.items.sort((a, b) => a.x - b.x); lines.push(r.items.map((i) => i.s).join(" ")); righe.push(r.items); }
    }
    lines.righe = righe;
    return lines;
  }

  function parseSap(text, codici) {
    const set = new Set(codici);
    const t0 = String(text).replace(/[\t\r\n  -​ 　]/g, " ").replace(/\s+/g, " ").trim();
    const tk = (t0 + " | | |").split(" ");
    const nTok = tk.length - 3;
    let mese = 0, anno = 0;
    for (let i = 0; i < nTok; i++) if (tk[i].toLowerCase() === "dal") { const p = tk[i + 1].replace(/[\/-]/g, ".").split("."); if (p.length === 3) { mese = +p[1]; anno = +p[2]; break; } }
    const days = {}; const ignoti = new Set();
    let g = 0, residuo = false, colonne = false;
    const day = (n) => (days[n] = days[n] || { pairs: [], cod: "", F: "", G: "", nCod: 0, tutti: [] });
    const codiceSap = (t) => {
      if (MAPPA[t]) return MAPPA[t];
      if (t.length < 2 || t.length > 4 || !/^[A-Z]+$/.test(t)) return null;
      return set.has(t) ? t : null;
    };
    for (let i = 0; i < nTok; i++) {
      const t = tk[i]; let tipo = "", ora = "";
      const tNum = t.replace(/\*/g, ""), next = (tk[i + 1] || "").replace(/\*/g, "");
      if (/^\d{1,2}$/.test(tNum) && ["Lu", "Ma", "Me", "Gi", "Ve", "Sa", "Do"].includes(next)) {
        const v = +tNum;
        if (v < g) { residuo = true; break; }
        if (v >= 1 && v <= 31) { g = v; day(g).visto = true; }
        continue;
      }
      let cc;
      if ((t === "E" || t === "U") && isOra(tk[i + 1])) { tipo = t; ora = tk[i + 1]; }
      else if (g > 0 && (cc = codiceSap(t))) {
        const dd = day(g); dd.nCod++;
        const a = tk[i + 1], b = tk[i + 2], hasT = isOra(a) && isOra(b);
        if (hasT && !dd.tutti.some((x) => x.cod === cc && x.F === a && x.G === b)) dd.tutti.push({ cod: cc, F: a, G: b });
        if (dd.nCod === 1) { dd.cod = cc; if (hasT) { dd.F = a; dd.G = b; } }
        else if (cc === dd.cod) { if (durata(a, b) > durata(dd.F, dd.G)) { dd.F = a; dd.G = b; } }
        else if ((cc === "SER" || cc === "MIS") && (dd.cod === "PNR" || dd.cod === "ADG" || ((dd.cod === "SER" || dd.cod === "MIS") && durata(a, b) > durata(dd.F, dd.G)))) {
          dd.cod = cc; dd.F = hasT ? a : ""; dd.G = hasT ? b : "";
        }
      } else if (g > 0 && /^[A-Z]{3}$/.test(t) && isOra(tk[i + 1]) && isOra(tk[i + 2])) { ignoti.add(t); }
      else if (/^[EU]\d{1,2}:\d{2}$/.test(t)) { tipo = t[0]; ora = t.slice(1); }
      if (tipo && g > 0) {
        const pr = day(g).pairs;
        if (tipo === "E") { if (pr.length < 8) pr.push([ora, ""]); else colonne = true; }
        else {
          const last = pr[pr.length - 1];
          if (last && last[1] === "") last[1] = ora;
          else if (pr.length < 8) pr.push(["", ora]); else colonne = true;
        }
      }
    }
    /* più giustificativi a ore nello stesso giorno: il principale è il PNR/ADG del ritardo (se c'è), gli altri diventano aggiuntivi */
    for (const dd of Object.values(days)) {
      const diversi = dd.tutti.filter((x, k, arr) => arr.findIndex((y) => y.cod === x.cod && y.F === x.F && y.G === x.G) === k);
      if (diversi.length < 2) { dd.altri = []; continue; }
      const rit = diversi.find((x) => x.cod === "PNR" || x.cod === "ADG");
      const princ = rit || diversi.find((x) => x.cod === dd.cod && x.F === dd.F && x.G === dd.G) || diversi[0];
      dd.cod = princ.cod; dd.F = princ.F; dd.G = princ.G;
      dd.altri = diversi.filter((x) => x !== princ).slice(0, 2);
    }
    return { mese, anno, days, ignoti: [...ignoti], residuo, colonne };
  }

  /* saldi del cartellino SAP giorno per giorno (colonne "Presenza matt." e "Presenza pom." e Ticket), letti per posizione */
  function sapSaldi(righe) {
    const col = {}, cx = (i) => i.x + i.w / 2, out = {};
    const hm = (v) => { const n = v.startsWith("-"), [h, m] = v.replace("-", "").split("."); return (n ? -1 : 1) * (+h * 60 + +m); };
    for (const r of righe || []) {
      for (const i of r) {
        const t = i.s.trim().toLowerCase();
        if (t === "teoriche") col.teo = cx(i); else if (t === "effettive") col.eff = cx(i); else if (t === "assenza") col.ass = cx(i);
        else if (t === "matt.") col.m = cx(i); else if (t === "pom.") col.p = cx(i); else if (t === "ticket") col.t = cx(i); else if (t === "30%-50%") col.str = cx(i);
      }
      if (col.m === undefined || col.p === undefined) continue;
      const g = r[0] && /^\d{2}$/.test(r[0].s.trim()) ? +r[0].s : 0;
      if (!g || g > 31) continue;
      const rec = {};
      for (const i of r.slice(1)) {
        const v = i.s.trim();
        if (!/^-?\d+\.\d{2}$/.test(v) && !(/^\d$/.test(v) && col.t !== undefined)) continue;
        let best = null, dist = 1e9;
        for (const [k, x] of Object.entries(col)) { const dd = Math.abs(cx(i) - x); if (dd < dist) { dist = dd; best = k; } }
        if (best === "m" || best === "p") rec[best] = hm(v); else if (best === "t" && /^\d$/.test(v)) rec.t = +v;
      }
      if (out[g] === undefined) out[g] = { m: rec.m ?? 0, p: rec.p ?? 0, t: rec.t ?? 0 };
    }
    return out;
  }

  const api = { pdfLines, parseSap, sapSaldi, toMin, isOra };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Sap = api;
})(typeof window !== "undefined" ? window : globalThis);
