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
    const lines = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const rows = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const x = it.transform[4], y = it.transform[5];
        let row = rows.find((r) => Math.abs(r.y - y) < 2.5);
        if (!row) { row = { y, items: [] }; rows.push(row); }
        row.items.push({ x, s: it.str });
      }
      rows.sort((a, b) => b.y - a.y);
      for (const r of rows) lines.push(r.items.sort((a, b) => a.x - b.x).map((i) => i.s).join(" "));
    }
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
    const day = (n) => (days[n] = days[n] || { pairs: [], cod: "", F: "", G: "", nCod: 0 });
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
    return { mese, anno, days, ignoti: [...ignoti], residuo, colonne };
  }

  const api = { pdfLines, parseSap, toMin, isOra };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Sap = api;
})(typeof window !== "undefined" ? window : globalThis);
