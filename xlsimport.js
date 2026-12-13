/* Importazione dei dati dal file Excel del cartellino (v2.x): mesi, rientri, banca ore, monte ore, parametri */
(function (root) {
  "use strict";
  const MESI = ["Gennaio", "Febbraio", "Marzo", "Aprile", "Maggio", "Giugno", "Luglio", "Agosto", "Settembre", "Ottobre", "Novembre", "Dicembre"];
  function fromWorkbook(wb, newYear, fallbackYear) {
    const names = {}; for (const n of wb.Workbook?.Names || []) names[n.Name] = n.Ref;
    const ref = (n) => { const r = names[n]; if (!r || !r.includes("!")) return undefined; let [s, c] = r.split("!"); s = s.replace(/^'|'$/g, ""); const cell = wb.Sheets[s]?.[c.replace(/\$/g, "")]; return cell ? cell.v : undefined; };
    const anno = +ref("AnnoFile") || +(wb.Sheets["Gennaio"]?.E2?.v) || fallbackYear;
    const y = newYear(anno);
    const tmin = (v) => (typeof v === "number" ? Math.round((v % 1) * 1440) : null);
    for (const k of ["DovutoStd", "DovutoMe", "MattMe", "PomMe", "IngressoMax", "PausaDa", "PausaMin", "MaxBlocco", "LimiteNoPausa", "SogliaTaglio", "UscitaMax", "PausaValida", "PausaArrotonda", "RientroBuono", "ExtraBuono"]) { const v = ref(k); if (typeof v === "number") y.params[k] = tmin(v); }
    for (const k of ["SaldoIniziale", "BancaIniziale", "MeseLimiteAP", "OreGiornoFerie"]) { const v = ref(k); if (typeof v === "number") y.params[k] = v; }
    for (const k of ["GiorniPomNoPausa", "GiorniSAPPom"]) { const v = ref(k); y.params[k] = v ? String(v) : ""; }
    const ps = wb.Sheets["Parametri"];
    if (ps) {
      const codes = []; let fest = [];
      for (let r = 1; r < 200; r++) {
        const a = ps["A" + r]?.v, c = ps["C" + r]?.v, d = ps["D" + r]?.v;
        if (typeof a === "string" && /^[A-Z]{2,4}$/.test(a) && ["G", "GO", "O", "P", "A", "B"].includes(c)) codes.push({ cod: a, des: ps["B" + r]?.v || "", tipo: c, uni: d || "ore", note: ps["E" + r]?.v || "", breve: ps["F" + r]?.v || "" });
        const b = ps["B" + r]?.v, cc = ps["C" + r]?.v;
        if (typeof a === "string" && /^[A-ZÀ-Ü .']+$/.test(a) && a.length > 3 && typeof b === "number" && typeof cc === "number" && b >= 1 && b <= 12 && cc >= 1 && cc <= 31) fest.push({ nome: a, m: b, d: cc });
      }
      if (codes.length > 5) y.codes = codes;
      if (fest.length > 3) y.fest = fest;
    }
    let nMesi = 0;
    MESI.forEach((nome, i) => {
      const sh = wb.Sheets[nome]; if (!sh) return;
      const mm = y.mesi[i + 1];
      if (sh.H2?.v === "Rientri" && sh.I2?.v) mm.rientri = String(sh.I2.v);
      for (let r = 36; r < 120; r++) { const a = sh["A" + r]?.v; if (typeof a === "string" && a.startsWith("Ore da trasferire in BANCA ORE")) { const v = sh["F" + r]; if (v && !v.f && typeof v.v === "number") mm.banca = Math.round(v.v * 1440); break; } }
      for (let d = 1; d <= 31; d++) {
        const r = 4 + d, g = {};
        const D = sh["D" + r]; if (D && !D.f && D.v) g.D = String(D.v);
        for (const c of "FGHIJKLMNO") { const v = sh[c + r]; if (v && !v.f && typeof v.v === "number") g[c] = tmin(v.v); }
        const p = sh["P" + r]; if (p && !p.f && p.v !== undefined && p.v !== "" && sh.P4?.v === "Rimborso pasto") g.P = true;
        if (Object.keys(g).length) mm.giorni[d] = g;
      }
      if (Object.keys(mm.giorni).length) nMesi++;
    });
    const mo = wb.Sheets["Monte ore"];
    if (mo) for (let r = 40; r < 80; r++) {
      const c = mo["B" + r]?.v; if (typeof c !== "string" || !/^[A-Z]{2,4}$/.test(c)) continue;
      const num = (x) => (typeof x?.v === "number" && !x.f ? x.v : null);
      y.monte[c] = { H: num(mo["H" + r]), I: num(mo["I" + r]) || 0, S: num(mo["S" + r]) };
    }
    return { anno, y, nMesi };
  }
  const api = { fromWorkbook };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.XlsImport = api;
})(typeof window !== "undefined" ? window : globalThis);
