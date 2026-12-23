/* Motore di calcolo del cartellino presenze (stesse regole del file Excel v2.1.6).
   Tutti gli orari sono in minuti dalla mezzanotte; durate in minuti. */
(function (root) {
  "use strict";
  const GG = ["Lu", "Ma", "Me", "Gi", "Ve", "Sa", "Do"];
  const MESI = ["Gennaio", "Febbraio", "Marzo", "Aprile", "Maggio", "Giugno", "Luglio", "Agosto", "Settembre", "Ottobre", "Novembre", "Dicembre"];
  const has = (x) => x !== undefined && x !== null && x !== "";
  const N = (x) => (has(x) ? x : 0);
  const max = Math.max, min = Math.min;
  const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

  function easter(y) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(Date.UTC(y, month - 1, day));
  }
  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function weekday(y, m, d) { const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); return w === 0 ? 7 : w; } // Lu=1..Do=7

  function festivita(st, y, m, d) {
    for (const f of st.fest) if (+f.m === m && +f.d === d) return f.nome;
    const e = easter(y); e.setUTCDate(e.getUTCDate() + 1);
    if (e.getUTCMonth() + 1 === m && e.getUTCDate() === d) return "PASQUETTA";
    return "";
  }
  function codeInfo(st, cod) { return st.codes.find((c) => c.cod === cod); }
  function nRientri(s) { return ["Lu", "Ma", "Me", "Gi", "Ve"].filter((g) => (s || "").toLowerCase().includes(g.toLowerCase())).length; }
  function dovutoNoRientro(P, rientri) {
    const nr = min(4, nRientri(rientri));
    return Math.round((4 * P.DovutoStd + P.DovutoMe - nr * P.DovutoMe) / (5 - nr));
  }
  const inList = (s, gg) => has(s) && String(s).toLowerCase().includes(GG[gg - 1].toLowerCase());

  /* calcolo di un giorno */
  function calcDay(st, y, m, d, inp, ctx) {
    const P = st.params;
    inp = inp || {};
    const H = inp.H, I = inp.I, J = inp.J, K = inp.K, L = inp.L, M = inp.M, Nn = inp.N, O = inp.O, F = inp.F, G = inp.G;
    const gg = weekday(y, m, d);
    const fest = festivita(st, y, m, d);
    const rie = inList(ctx.rientri, gg) ? 1 : 0;
    const dov = gg > 5 || fest ? 0 : rie ? P.DovutoMe : ctx.dovNR;
    const pairs = [[H, I], [J, K], [L, M], [Nn, O]];
    const inizio = P.IngressoMin ?? 420; /* l'orario di lavoro conta dalle 7:00 */
    const blk = pairs.map(([e, u]) => (has(e) && has(u) ? max(0, min(u, P.UscitaMax) - max(e, inizio)) : 0));
    const prima = pairs.reduce((s0, [e, u]) => s0 + (has(e) && has(u) ? max(0, min(u, inizio) - e) : 0), 0);
    const bt = blk[0] + blk[1] + blk[2] + blk[3];
    /* giustificativi aggiuntivi a ore (es. PNR per il ritardo + SER nel pomeriggio): [{D, F, G}] */
    const X = (inp.X || []).filter((x) => x && x.D && has(x.F) && has(x.G) && x.G > x.F)
      .map((x) => { const t = (codeInfo(st, x.D) || {}).tipo || "?"; return { D: x.D, F: x.F, G: x.G, tipo: t, OG: t === "O" || t === "GO" }; })
      .filter((x) => ["O", "GO", "P", "A", "?"].includes(x.tipo));
    let copriIngresso = has(F) && has(G) && F <= P.IngressoMax ? G : P.IngressoMax;
    for (const x of X) if (x.F <= P.IngressoMax && x.G > copriIngresso) copriIngresso = x.G;
    const ritin = dov === 0 || !has(H) ? 0 : max(0, H - max(P.IngressoMax, copriIngresso));
    const nGaps = (has(I) && has(J) ? 1 : 0) + (has(K) && has(L) ? 1 : 0) + (has(M) && has(Nn) ? 1 : 0);
    const rit = dov === 0 ? 0 : ritin + (nGaps >= 2 ? 1 : 0);
    const auto = !has(inp.D);
    const D = auto ? (rit > 0 ? "ADG" : "") : inp.D;
    const ci = D ? codeInfo(st, D) : null;
    const tipo = !D ? "" : ci ? ci.tipo : "?";
    const OG = tipo === "O" || tipo === "GO";
    const FG = has(F) && has(G);
    const gap = (u, e) => {
      if (!(has(u) && has(e))) return null;
      if (OG && FG && F <= u + 1 && G >= e - 1 && (u < P.PausaDa || D === "MIS")) return null;
      for (const x of X) if (x.OG && x.F <= u + 1 && x.G >= e - 1 && (u < P.PausaDa || x.D === "MIS")) return null;
      return e - u;
    };
    const g1 = gap(I, J), g2 = gap(K, L), g3 = gap(M, Nn);
    let p = 0;
    if (g1 !== null && I >= P.PausaDa) p = 1; else if (g2 !== null && K >= P.PausaDa) p = 2; else if (g3 !== null && M >= P.PausaDa) p = 3; else if (g1 !== null) p = 1;
    const pausa = p ? [g1, g2, g3][p - 1] : null;
    const up = p ? [I, K, M][p - 1] : null;
    const rp = p ? [J, L, Nn][p - 1] : null;
    const pausav = p ? max(0, rp - max(up, P.PausaDa)) : null;
    const mdov = dov === 0 ? 0 : rie ? P.MattMe : dov;
    const pdov = dov === 0 ? 0 : rie ? P.PomMe : 0;
    /* uscita giustificata con PNR più lunga della soglia (15 min) dopo l'ingresso: niente taglio oltre le 7 ore continue */
    const sogliaPNR = P.SogliaPNR7 ?? 15;
    const copreUscita = (a, b) => [[I, J], [K, L], [M, Nn]].some(([u, e]) => has(u) && has(e) && a <= u + 1 && b >= e - 1);
    const pnrLungo = [tipo === "P" && FG ? { F, G } : null, ...X.filter((x) => x.tipo === "P")]
      .some((j) => j && j.G - j.F > sogliaPNR && has(H) && j.F >= H - 1 && copreUscita(j.F, j.G));
    const ba = blk.map((b) => (D === "BRK" || pnrLungo ? b : min(b, P.MaxBlocco)));
    const adgman = D === "ADG" && FG ? G - F : 0;
    const pnrman = D === "PNR" && FG ? G - F : 0;
    const ovl = FG ? pairs.reduce((s, [e, u]) => s + (has(e) && has(u) ? max(0, min(G, u) - max(F, e)) : 0), 0) : 0;
    const extra = N(g1) + N(g2) + N(g3) - N(pausa);
    /* parte delle uscite extra coperta dai giustificativi aggiuntivi */
    const sovr = (a, b, c, d2) => max(0, min(b, d2) - max(a, c));
    let cov = 0;
    if (X.length) [[I, J, g1, 1], [K, L, g2, 2], [M, Nn, g3, 3]].forEach(([u, e, gv, k]) => { if (gv !== null && k !== p) cov += min(gv, X.reduce((s2, x) => s2 + sovr(x.F, x.G, u, e), 0)); });
    const ritt = ritin + (dov === 0 ? 0 : extra - cov);
    const ovlDi = (a, b) => pairs.reduce((s2, [e, u]) => s2 + (has(e) && has(u) ? sovr(a, b, e, u) : 0), 0);
    /* SER vale come lavoro: se insieme alle timbrature che lo toccano supera le 7 ore continue, l'eccedenza è tagliata */
    const UM = P.UscitaMax;
    const serTaglio = (Fs, Gs) => {
      if (pnrLungo) return 0;
      const Ge = min(Gs, UM);
      let start = Fs, end = Ge;
      pairs.forEach(([e, u]) => { if (has(e) && has(u)) { if (e <= Fs && u >= Fs - 1) start = min(start, e); if (e <= Ge + 1 && u >= Ge) end = max(end, min(u, UM)); } });
      const tagliBlk = pairs.reduce((s0, [e, u], k) => s0 + (has(e) && has(u) && e >= start - 1 && min(u, UM) <= end + 1 ? blk[k] - ba[k] : 0), 0);
      return max(0, end - start - P.MaxBlocco - tagliBlk);
    };
    let serCut = 0, serOltre = 0;
    let permX = 0, pnrX = 0, adgX = 0, ovlPX = 0, servX = 0;
    const xu = X.map((x) => {
      const len = x.OG ? max(0, min(x.G, UM) - x.F) : x.G - x.F, o = ovlDi(x.F, x.G);
      if (x.OG) {
        serOltre += max(0, x.G - max(x.F, UM));
        let v = max(0, len - o);
        if (x.D === "SER") { const c = min(v, serTaglio(x.F, x.G)); v -= c; serCut += c; }
        permX += v; if (x.D === "SER" || x.D === "MIS") servX += v; return { D: x.D, min: v, tipo: x.tipo }; }
      if (x.tipo === "P") { pnrX += len; ovlPX += o; return { D: x.D, min: len, tipo: x.tipo }; }
      if (x.tipo === "A") { adgX += len; return { D: x.D, min: len, tipo: x.tipo }; }
      return { D: x.D, min: 0, tipo: x.tipo };
    });
    let perm = 0, permLordo = 0, serCutM = 0, oltreCod = 0;
    if (OG) {
      if (FG) {
        const len = max(0, min(G, UM) - F);
        oltreCod = max(0, G - max(F, UM));
        const misPausa = D === "MIS" && pausa === null && len - ovl + bt > P.MaxBlocco ? P.PausaMin : 0;
        permLordo = max(0, len - ovl - misPausa);
        if (D === "SER") serCutM = min(permLordo, serTaglio(F, G));
        perm = permLordo - serCutM;
      } else perm = permLordo = ritt;
    }
    const adgt = (tipo === "P" || (OG && !has(F) && !has(G)) ? 0 : adgman > 0 ? adgman : max(0, ritt - permLordo - (D === "BRK" && FG ? G - F : 0))) + adgX;
    const pnr = (tipo === "P" ? (pnrman > 0 ? pnrman : ritt) : 0) + pnrX;
    const giust = tipo === "G" || (OG && perm === 0 && !has(H)) ? 1 : 0;
    const usog = dov === 0 ? 0 : giust ? 1 : tipo === "GO" && perm > 0 ? perm / dov : 0;
    const usom = dov === 0 ? 0 : tipo === "O" ? (perm > 0 ? perm : giust ? dov : 0) : tipo === "GO" ? perm : tipo === "P" ? pnr : 0;
    const ue = has(O) ? O : has(M) ? M : has(K) ? K : has(I) ? I : 0;
    const s15 = pairs.reduce((s, [e, u]) => s + (has(e) && has(u) ? max(0, min(u, P.UscitaMax) - max(e, P.LimiteNoPausa)) : 0), 0);
    const oltre = pairs.reduce((s, [e, u]) => s + (has(e) && has(u) ? max(0, u - max(e, P.UscitaMax)) : 0), 0);
    const wnp = bt === 0 ? 0 : ue > P.SogliaTaglio ? bt - s15 : min(bt, P.MaxBlocco);
    const noPausaTardi = p === 0 && bt > 0 && ue > P.SogliaTaglio;
    const npm = noPausaTardi && ((tipo === "P" && ovl === 0) || (OG && has(F)) || inList(P.GiorniPomNoPausa, gg)) ? s15 : 0;
    const npsap = npm > 0 && tipo !== "P" && !(OG && has(F)) && !inList(P.GiorniSAPPom, gg) ? npm : 0;
    const t15 = noPausaTardi ? bt - wnp - npm : 0;
    const sumBa = ba[0] + ba[1] + ba[2] + ba[3];
    const tagl = p === 0 ? bt - wnp - npm : bt - sumBa;
    const matt = p === 0 ? wnp : ba[0] + (p >= 2 ? ba[1] : 0) + (p >= 3 ? ba[2] : 0);
    const pom = p === 0 ? npm : sumBa - matt;
    const ppom = OG && FG ? max(0, G - max(F, P.PausaDa)) : 0;
    /* pausa coperta da un PNR lungo (oltre 15 min dopo l'ingresso): non si arrotonda a 0:30 */
    const pausaPNR = pnrLungo && p > 0 && [tipo === "P" && FG ? { F, G } : null, ...X.filter((x) => x.tipo === "P")]
      .some((j) => j && j.F <= up + 1 && j.G >= rp - 1);
    let defp = 0;
    if (D === "BRK" || pausaPNR) defp = 0;
    else if (p === 0 && npm + ppom > 0 && rie && D !== "MIS" && D !== "SER") defp = min(npm + ppom, P.PausaMin);
    else if (pom > 0 && pausav !== null) {
      if (OG && FG && F <= up && G >= rp) defp = 0;
      else if (!rie && N(pausa) >= P.PausaValida && N(up) <= P.PausaArrotonda) defp = min(pom, max(0, P.PausaMin - pausav));
    }
    const attivo = dov > 0 && (has(H) || D) ? 1 : 0;
    const macc = giust ? mdov : matt + adgt + perm + permX - (tipo === "P" ? ovl : 0) - ovlPX;
    const sm = attivo ? macc - mdov : 0;
    const sp = !attivo || giust ? 0 : pom - defp - pdov;
    const sg = sm + sp;
    const prest = bt + oltre;
    const soglia = ctx.dovNR + P.ExtraBuono;
    let buono = 0;
    if (dov === 0 || (D === "MIS" && inp.P)) buono = 0;
    else if (D === "MIS") buono = rie || bt + perm - defp >= soglia ? 1 : 0;
    else if (D === "SER" && p === 0 && !rie && ppom > 0) buono = bt + perm - defp >= soglia ? 1 : 0;
    else if ((D === "AGL" || D === "SER" || (giust === 0 && prest > 0 && pom + ppom > 0)) && rie) buono = 1;
    else if ((D === "AGL" || giust === 0) && pom > 0 && up !== null) {
      const upEff = OG && FG ? (F <= up && G > up ? G : up) : D === "BRK" ? P.PausaDa : up;
      const tot = matt + pom - defp + (D === "SER" || D === "MIS" ? perm : 0) + servX;
      const rientroTardi = N(P.RientroBuono) > 0 && rp !== null && rp >= P.RientroBuono && pom >= 60;
      buono = upEff >= P.PausaDa && (tot >= soglia || rientroTardi) ? 1 : 0;
    }
    let uscitaPrevista = dov === 0 || giust || !has(H) ? null : max(H, inizio) + (rie ? P.DovutoMe + P.PausaMin : ctx.dovNR);
    /* con la pausa pranzo già timbrata (uscita 1 dalle 13:00 e rientro, senza timbrature 3 e 4):
       uscita = rientro + (dovuto - mattina accreditata) + pausa da integrare (arrotondamento a 0:30), come la colonna AD dell'Excel */
    if (uscitaPrevista !== null && has(I) && has(J) && J > I && I >= P.PausaDa && ![L, M, Nn, O].some(has)) {
      const integra = D === "BRK" || pausaPNR ? 0 : OG && FG && F <= up && G >= rp ? 0 : !rie && N(pausa) >= P.PausaValida && up <= P.PausaArrotonda ? max(0, P.PausaMin - pausav) : 0;
      const u = max(J, J + dov - macc + integra);
      uscitaPrevista = u > P.UscitaMax ? null : u;
    }
    /* permesso a ore previsto nel pomeriggio con la giornata ancora aperta (solo entrata): si esce all'inizio del permesso */
    if (uscitaPrevista !== null && OG && FG && has(H) && F > H && ![I, J, K, L, M, Nn, O].some(has)) uscitaPrevista = max(F, uscitaPrevista - perm);
    const sett = Math.floor((d + weekday(y, m, 1) - 2) / 7) + 1;
    const res = { d, gg, ggNome: GG[gg - 1], fest, rie, dov, D, Dauto: auto && D !== "", tipo, b: blk, bt, g: [g1, g2, g3], p, pausa, up, rp, pausav, ritin, rit, giust, mdov, pdov,
      ba, adgman, pnrman, ovl, perm, permLordo, serCutM, oltreCod, serCut, serOltre, adgt, pnr, usog, usom, X, xu, prima, pnrLungo, pausaPNR, cov, permX, pnrX, adgX, wnp, npm, npsap, t15, tagl, matt, pom, defp, extra, attivo, macc, sm, sp, sg,
      ecc: max(0, sg), deb: max(0, -sg), prest, sett, buono, ue, s15, ritt, oltre, ppom, uscitaPrevista, inp };
    res.anomalie = anomalie(st, res);
    res.pausaShow = pausa === null ? null : pausa + defp;
    return res;
  }

  function hm(x) { if (x === null || x === undefined) return ""; const s = x < 0 ? "-" : ""; x = Math.abs(Math.round(x)); return s + Math.floor(x / 60) + "." + String(x % 60).padStart(2, "0"); }
  function hhmm(t) { if (!has(t)) return ""; t = Math.round(t); return String(Math.floor(t / 60)).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0"); }
  function tm(t) { if (!has(t)) return ""; t = Math.round(t); return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0"); }

  function anomalie(st, r) {
    const P = st.params, i = r.inp, a = [];
    const pr = [["H", "I", 1], ["J", "K", 2], ["L", "M", 3], ["N", "O", 4]];
    for (const [e, u, k] of pr) {
      if (has(i[e]) && !has(i[u])) a.push(`Uscita ${k} mancante`);
      if (!has(i[e]) && has(i[u])) a.push(`Entrata ${k} mancante`);
    }
    if (r.ritin > 0 && r.adgt > 0) a.push(`Ingresso oltre le ${tm(P.IngressoMax)} (ritardo ${hm(r.ritin)})`);
    if (r.adgt > 0) a.push(`ADG da giustificare ${hm(r.adgt)} (inserire PNR per giustificare)`);
    if (r.pnr > 0) a.push(`PNR ${hm(r.pnr)} da recuperare entro il mese successivo`);
    if (r.pnr > 180) a.push("PNR oltre 3 ore giornaliere");
    if (r.tipo === "GO" && r.perm % 60 > 0) a.push("GRA a ore: solo ore intere");
    if ((r.tipo === "O" || r.tipo === "GO") && !["SER", "MIS", "PTC"].includes(r.D) && r.perm === 0 && r.ovl > 0 && r.inp && r.inp.F !== undefined)
      a.push(`${r.D} ${hhmm(r.inp.F)}–${hhmm(r.inp.G)} coincide con le timbrature: ${hm(r.ovl)} contate come lavorate e non scalate dal monte ore. Se eri in permesso, togli l'entrata/uscita di quelle ore`);
    (r.xu || []).forEach((u, k) => { const x = (r.inp && r.inp.X || []).filter((x) => x && x.D)[k]; if (x && (u.tipo === "O" || u.tipo === "GO") && !["SER", "MIS", "PTC"].includes(u.D) && u.min === 0 && x.G > x.F) a.push(`${u.D} ${hhmm(x.F)}–${hhmm(x.G)} coincide con le timbrature: non scalato dal monte ore`); });
    if (r.perm > 0) a.push(`${r.D} ${hm(r.perm)}`);
    else if ((r.tipo === "O" || r.tipo === "GO") && !r.giust && r.inp && r.inp.F === undefined && r.inp.H !== undefined && ["H","I","J","K","L","M","N","O"].filter((f) => r.inp[f] !== undefined).length % 2 === 1)
      a.push(`${r.D} senza orario: con la giornata aperta indica dalle/alle (es. 14:30–18:19) perché sia scalato dal monte ore`);
    (r.X || []).forEach((x, k) => { if (x.tipo === "?") a.push(`Codice ${x.D} non in tabella`); else if (x.OG) a.push(`${x.D} ${hm(r.xu[k].min)}`); });
    if (r.tipo === "?") a.push("Codice non in tabella");
    if (r.npsap > 0) a.push(`⚠ DIFFERENZA SAP: ${hm(r.npsap)} lavorate dopo le 15:00 senza pausa, contate dal file ma non da SAP – segnalare all'ufficio personale`);
    if (r.tagl > 0) a.push(r.t15 > 0 ? `⚠ LAVORO SENZA PAUSA: orario tagliato alle ${tm(P.LimiteNoPausa)}, non accreditate ${hm(r.t15)} – timbrare la pausa pranzo per non perderle` : `Oltre ${tm(P.MaxBlocco)} senza pausa: tagliate ${hm(r.tagl)}`);
    if (r.oltre > 0) a.push(`Uscita oltre le ${tm(P.UscitaMax)}: non accreditate ${hm(r.oltre)}`);
    if (r.prima > 0) a.push(`Ingresso prima delle ${tm(P.IngressoMin ?? 420)}: non accreditate ${hm(r.prima)}`);
    if (r.p > 0 && r.up < P.PausaDa && r.D !== "BRK") a.push(`Uscita per pausa prima delle ${tm(P.PausaDa)}`);
    if (r.defp > 0) a.push(r.pausav === null ? `Rientro senza pausa pranzo: detratti ${tm(P.PausaMin)}` : `Pausa ${hm(r.pausav)} arrotondata a ${tm(P.PausaMin)}`);
    if (r.extra - N(r.cov) - r.perm > 0) a.push(`Uscite extra (non lavorato ${hm(r.extra - N(r.cov) - r.perm)})`);
    if (r.dov > 0 && !has(i.H) && !has(i.D)) a.push("Nessuna timbratura/giustificativo");
    if (r.dov === 0 && r.prest > 0) a.push("Timbratura in giorno non lavorativo");
    if (i.P && r.D !== "MIS") a.push("Rimborso pasto spuntato senza codice MIS");
    if (r.D === "MIS" && i.P) a.push("Pasto rimborsato: niente buono");
    if (r.D === "MIS" && has(i.F) && has(i.G) && r.pausa === null && i.G - i.F - r.ovl + r.bt > P.MaxBlocco) a.push(`Trasferta oltre ${tm(P.MaxBlocco)}: detratta pausa pranzo di ${tm(P.PausaMin)}`);
    if (r.oltreCod > 0) a.push(`${r.D} oltre le ${tm(P.UscitaMax)}: non accreditate ${hm(r.oltreCod)}`);
    if (r.serCutM > 0) a.push(`SER oltre ${tm(P.MaxBlocco)} continue: tagliate ${hm(r.serCutM)}`);
    if (r.serOltre > 0) a.push(`Giustificativi aggiuntivi oltre le ${tm(P.UscitaMax)}: non accreditate ${hm(r.serOltre)}`);
    if (r.serCut > 0) a.push(`SER aggiuntivo oltre ${tm(P.MaxBlocco)} continue: tagliate ${hm(r.serCut)}`);
    return a;
  }

  /* calcolo di un mese (prevSaldo = saldo del mese precedente in minuti, o null per gennaio) */
  function calcMonth(st, m, prevSaldo) {
    const y = st.anno, mm = st.mesi[m] || { rientri: "Me", giorni: {} };
    const ctx = { rientri: mm.rientri || "Me" };
    ctx.dovNR = dovutoNoRientro(st.params, ctx.rientri);
    const days = [];
    for (let d = 1; d <= daysInMonth(y, m); d++) days.push(calcDay(st, y, m, d, (mm.giorni || {})[d], ctx));
    const S = (k) => days.reduce((s, r) => s + N(r[k]), 0);
    const sm = {};
    sm.dov = S("dov"); sm.prest = S("prest"); sm.tagl = S("tagl"); sm.defp = S("defp"); sm.extra = S("extra"); sm.t15 = S("t15"); sm.npsap = S("npsap");
    sm.oltre = S("oltre") + S("oltreCod") + S("serOltre"); sm.serCut = S("serCutM") + S("serCut");
    sm.smat = S("sm"); sm.spom = S("sp"); sm.ritin = S("ritin"); sm.pnr = S("pnr"); sm.perm = S("perm");
    sm.rientri = days.filter((r) => r.pom > 0).length; sm.buoni = S("buono");
    sm.hgg = days.filter((r) => r.D === "HGG").length; sm.agl = days.filter((r) => r.D === "AGL").length;
    sm.ser = days.filter((r) => r.D === "SER").reduce((s, r) => s + r.perm, 0);
    sm.mis = days.filter((r) => r.D === "MIS").reduce((s, r) => s + r.perm, 0);
    sm.anom = days.filter((r) => r.anomalie.length > 0).length;
    sm.ecc = S("ecc"); sm.deb = S("deb");
    sm.prev = m === 1 ? N(st.params.SaldoIniziale) : min(0, prevSaldo);
    sm.sal = sm.ecc - sm.deb + sm.prev;
    sm.banca = min(Math.round(N(mm.banca)), max(0, sm.sal));
    sm.str = max(0, sm.sal) - sm.banca;
    /* incarico conferito nel mese (spunta manuale): lo straordinario non viene liquidato */
    sm.incarico = !!mm.incarico; sm.strAzz = sm.incarico ? sm.str : 0; if (sm.incarico) sm.str = 0;
    sm.neg = max(0, -sm.sal);
    sm.adg = S("adgt");
    sm.prr = sm.pnr - min(sm.pnr, max(0, sm.sal + sm.pnr));
    sm.attivo = S("attivo");
    sm.compilato = sm.attivo > 0;
    const weeks = {};
    for (const r of days) { weeks[r.sett] = weeks[r.sett] || { dov: 0, prest: 0, da: r.d, a: r.d }; weeks[r.sett].dov += r.dov; weeks[r.sett].prest += r.prest; weeks[r.sett].a = r.d; }
    sm.settimane = weeks;
    sm.dovNR = ctx.dovNR; sm.rientriGiorni = ctx.rientri;
    return { m, days, sum: sm };
  }

  function calcYear(st) {
    const months = [];
    let prev = 0;
    for (let m = 1; m <= 12; m++) { const r = calcMonth(st, m, prev); months.push(r); prev = r.sum.sal; }
    let meseRif = 1;
    for (const r of months) if (r.sum.compilato) meseRif = r.m;
    return { months, meseRif };
  }

  /* monte ore a fine mese MM */
  function calcMonte(st, year, MM) {
    const P = st.params, out = {};
    const use = {}; // use[cod][m]
    for (const c of st.codes) {
      if (["ADG", "AGL", "SER", "MIS", "BRK", "PTC"].includes(c.cod)) continue;
      use[c.cod] = year.months.map((mr) => {
        const rows = mr.days.filter((r) => r.D === c.cod);
        const xm = mr.days.reduce((s, r) => s + (r.xu || []).filter((u) => u.D === c.cod).reduce((s2, u) => s2 + (c.uni === "ore" ? u.min : r.dov ? u.min / r.dov : 0), 0), 0);
        return c.uni === "ore" ? r2((rows.reduce((s, r) => s + r.usom, 0) + xm) / 60) : r2(rows.reduce((s, r) => s + r.usog, 0) + xm);
      });
    }
    const sumTo = (arr, k) => arr.slice(0, max(1, k)).reduce((s, x) => s + x, 0);
    const mon = st.monte || {};
    const I = (c) => N((mon[c] || {}).I), Sx = (c) => N((mon[c] || {}).S);
    for (const c of st.codes) {
      const cod = c.cod; if (!use[cod]) continue;
      const u = use[cod], row = { cod, des: c.des, uni: c.uni, U: u };
      row.J = u[MM - 1];
      if (cod === "PNR") { row.H = null; row.K = r2(sumTo(u, MM)); row.L = null; }
      else if (cod === "HGG") { row.H = N((mon[cod] || {}).H ?? 3); row.K = row.J; row.L = row.H - row.K; }
      else if (cod === "BOR") {
        const tr = year.months.slice(0, MM).reduce((s, mr) => s + mr.sum.banca, 0);
        row.H = r2(N(P.BancaIniziale) + tr / 60); row.K = r2(I(cod) + Sx(cod) + sumTo(u, MM)); row.L = r2(row.H - row.K);
      } else {
        const h = (mon[cod] || {}).H; row.H = has(h) ? h : null;
        row.K = r2(I(cod) + Sx(cod) + sumTo(u, MM)); row.L = row.H === null ? null : r2(row.H - row.K);
      }
      out[cod] = row;
    }
    if (out.FAP && out.FER) {
      const lim = max(1, min(MM, N(P.MeseLimiteAP) || 6)), ogf = N(P.OreGiornoFerie) || 7.2;
      const feo = (k) => (use.FEO ? r2((I("FEO") + Sx("FEO") + sumTo(use.FEO, k)) / ogf) : 0);
      const base = I("FER") + Sx("FER") + I("FAP") + Sx("FAP");
      const kAP = min(max(0, N(out.FAP.H)), base + sumTo(use.FER, lim) + sumTo(use.FAP, lim) + feo(lim));
      const tot = base + sumTo(use.FER, MM) + sumTo(use.FAP, MM) + feo(MM);
      out.FAP.K = r2(kAP); out.FER.K = r2(tot - kAP);
      out.FAP.L = r2(N(out.FAP.H) - out.FAP.K); out.FER.L = r2(N(out.FER.H) - out.FER.K);
    }
    return out;
  }

  /* ---------- trasferte (giustificativo MIS) e straordinario in euro ---------- */
  const TRASF_DEF = { TrasfKm: 80, TrasfDiaria: 42.04, TrasfOraria: null, TrasfMinOre: 240, TrasfRidPasto: 1 / 3, TrasfOreIntere: 1,
    IndRischio: 2.82, IndCampagna: 3.76, IndGuida: 3.76, StraordOrario: 23.6429, SedePartenza: "ENAS, Via Mameli 88, 09123 Cagliari" };
  const tp = (P, k) => (P[k] === undefined || P[k] === null || P[k] === "" ? TRASF_DEF[k] : +P[k]);
  /* trasferta oraria: 1/24 della diaria intera per ogni ora (42,04 / 24 = 1,7517 €/h), ridotta di 1/3 con il pasto (1,1678 €/h).
     Verificato sulle buste paga: 14/7 8.30 h → 9 h × 1,1678 = 10,51; marzo 8 h + 11 h = 19 h × 1,1678 = 22,19 */
  const orariaDi = (P) => { const v = P.TrasfOraria; return v === undefined || v === null || v === "" || +v === 1.24 || !(+v > 0) ? tp(P, "TrasfDiaria") / 24 : +v; };
  const eur = (x) => Math.round(x * 100) / 100;
  function trasfertaGiorno(P, g) {
    if (!g) return null;
    const mis = [g.D === "MIS" && g.F !== undefined && g.G !== undefined ? { F: g.F, G: g.G } : null,
      ...(g.X || []).filter((x) => x && x.D === "MIS" && x.F !== undefined && x.G !== undefined)].filter(Boolean);
    if (!mis.length) return null;
    /* durata: dalla timbratura di uscita per la trasferta alla timbratura di rientro (se mancano, dalle/alle del MIS) */
    const uscite = ["I", "K", "M", "O"].map((f) => g[f]).filter((v) => v !== undefined);
    const entrate = ["H", "J", "L", "N"].map((f) => g[f]).filter((v) => v !== undefined);
    const ivl = mis.map((x) => {
      const u = uscite.filter((v) => v <= x.F + 1 && !entrate.some((e) => e > v && e <= x.F)).sort((a, b) => b - a)[0];
      const e = entrate.filter((v) => v >= x.G - 1 && !uscite.some((w) => w >= x.G && w < v)).sort((a, b) => a - b)[0];
      return { F: u !== undefined ? u : x.F, G: e !== undefined ? e : x.G, uT: u !== undefined, eT: e !== undefined };
    });
    const min = ivl.reduce((a, x) => a + max(0, x.G - x.F), 0);
    const km = g.Tkm === undefined || g.Tkm === "" ? null : +g.Tkm;
    const t = { alle: Math.max(...mis.map((x) => x.G)), min, km, dest: g.Tdest || "",
      pasto: !!g.P, valida: min > tp(P, "TrasfMinOre"), tipo: km !== null && km > tp(P, "TrasfKm") ? "diaria" : "oraria",
      ind: { rischio: g.Tr === true, campagna: g.Tc === true, guida: g.Tg === true } };
    t.dalle = Math.min(...ivl.map((x) => x.F)); t.alle = Math.max(...ivl.map((x) => x.G));
    t.daTimbr = ivl.some((x) => x.uT || x.eT);
    t.pastoEur = t.pasto ? eur(+String(g.Tpasto ?? 0).replace(",", ".") || 0) : 0;
    t.ore = tp(P, "TrasfOreIntere") ? Math.floor(min / 60 + 0.5) : min / 60; /* ore intere: da 30 minuti si arrotonda per eccesso */
    const tutto = g.Tliq === true;
    t.lq = { M: tutto || g.TlM === true, C: tutto || g.TlC === true, G: tutto || g.TlG === true, R: tutto || g.TlR === true, P: tutto || g.TlP === true };
    t.liq = false; t.daLiq = 0;
    if (!t.valida) { t.base = 0; t.rid = 0; t.miss = 0; t.eurR = 0; t.eurC = 0; t.eurG = 0; t.indTot = 0; t.tot = 0; t.pastoEur = 0; t.totPasto = 0; return t; }
    t.base = t.tipo === "diaria" ? tp(P, "TrasfDiaria") : eur(t.ore * orariaDi(P));
    t.rid = t.pasto ? eur(t.base * tp(P, "TrasfRidPasto")) : 0;
    t.miss = eur(t.base - t.rid);
    t.eurR = t.ind.rischio ? tp(P, "IndRischio") : 0; t.eurC = t.ind.campagna ? tp(P, "IndCampagna") : 0; t.eurG = t.ind.guida ? tp(P, "IndGuida") : 0;
    t.indTot = eur(t.eurR + t.eurC + t.eurG);
    t.tot = eur(t.base - t.rid + t.indTot);
    t.totPasto = eur(t.tot + t.pastoEur);
    /* liquidazione: ogni voce si spunta da sola (possono arrivare in buste paga diverse) */
    const voci = [["M", t.miss], ["C", t.eurC], ["G", t.eurG], ["R", t.eurR], ["P", t.pastoEur]].filter(([, v]) => v > 0);
    t.daLiq = eur(voci.filter(([k]) => !t.lq[k]).reduce((a, [, v]) => a + v, 0));
    t.liq = voci.length > 0 && voci.every(([k]) => t.lq[k]);
    t.liqParz = !t.liq && voci.some(([k]) => t.lq[k]);
    return t;
  }
  function calcCompensi(st, mr, m) {
    const P = st.params, giorni = ((st.mesi[m] || {}).giorni) || {};
    const trasf = [];
    for (const r of mr.days) { const t = trasfertaGiorno(P, giorni[r.d]); if (t) trasf.push(Object.assign({ d: r.d, gg: r.ggNome }, t)); }
    const ok = trasf.filter((t) => t.valida);
    const S = (k) => eur(ok.reduce((a, t) => a + t[k], 0));
    const strMin = max(0, mr.sum.str || 0), strEur = eur(strMin / 60 * tp(P, "StraordOrario"));
    return { trasf, n: ok.length, nDiaria: ok.filter((t) => t.tipo === "diaria").length, nOraria: ok.filter((t) => t.tipo === "oraria").length,
      base: S("base"), rid: S("rid"), miss: S("miss"), eurR: S("eurR"), eurC: S("eurC"), eurG: S("eurG"), nLiq: ok.filter((t) => t.liq).length, liqTot: eur(ok.reduce((a, t) => a + t.totPasto - t.daLiq, 0)), daLiq: S("daLiq"), ind: S("indTot"), tot: S("tot"), pasto: S("pastoEur"), nPasti: ok.filter((t) => t.pastoEur > 0).length, strMin, strEur, totale: eur(S("tot") + S("pastoEur")) };
  }

  const api = { orariaDi, calcCompensi, trasfertaGiorno, TRASF_DEF, calcDay, calcMonth, calcYear, calcMonte, hm, hhmm, tm, MESI, GG, daysInMonth, weekday, festivita, dovutoNoRientro, nRientri, easter };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Engine = api;
})(typeof window !== "undefined" ? window : globalThis);
