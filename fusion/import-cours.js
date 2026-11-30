/* Cahier Malin × Notion (version Python) : importer des cours écrits ailleurs (OneNote, Word, PDF, texte).
   Inséré dans le bloc du script principal au lancement (comme auto-notion.js) : il réutilise S, saveCourse, targets, aiJson…

   Un fichier qui mélange plusieurs matières (export PDF d'un bloc-notes OneNote) est découpé par page,
   puis l'IA range chaque page dans une matière et un thème. Résultat : un cours par thème de chaque matière.
   Un thème qui existe déjà dans l'appli est fusionné avec le cours existant (et ajouté à sa page Notion à 23:00).
   Les cours importés suivent ensuite le circuit normal : fiches et quiz à 18:00, envoi dans Notion à 23:00. */
(function () {
  "use strict";
  const dlg = document.createElement("dialog");
  dlg.id = "dImport";
  dlg.style.maxWidth = "760px";
  document.body.appendChild(dlg);
  const IMP = { items: [], sel: {}, errors: [], groups: [], gsel: {}, mode: "keep", stage: "pick" };
  const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  function subjectsKnown() {
    const names = new Set();
    targets.forEach(t => names.add(t.name));
    S.courses.forEach(c => { if (c.subject) names.add(c.subject); });
    return [...names].sort((a, b) => a.localeCompare(b, "fr"));
  }
  const courseById = id => S.courses.find(c => c.id === id && c.kind === "course");

  /* ---------- étape 1 : morceaux trouvés dans les fichiers ---------- */
  function renderPick() {
    const n = IMP.items.filter((_, i) => IMP.sel[i]).length;
    dlg.innerHTML = `<h3 style="margin-top:0">Importer des cours</h3>
      <p class="small muted" style="margin:0 0 10px">${IMP.items.length} page${IMP.items.length > 1 ? "s" : ""} trouvée${IMP.items.length > 1 ? "s" : ""}. L'IA va les ranger par matière et par thème : <b>un cours par thème</b>, fusionné avec le cours existant quand le thème est déjà dans l'appli.</p>
      ${IMP.errors.length ? `<p class="note warn small">${IMP.errors.map(escH).join("<br>")}</p>` : ""}
      <div class="nfl">${IMP.items.map((c, i) => `<label class="nfi"><input type="checkbox" data-imp="${i}" ${IMP.sel[i] ? "checked" : ""}><span><b>${escH(c.source)}</b> · <span class="small muted">${c.words.toLocaleString("fr-FR")} mots</span><br><span class="small muted">${escH(c.text.slice(0, 140))}…</span>${c.warn ? `<br><span class="small" style="color:var(--danger)">⚠ ${escH(c.warn)}</span>` : ""}</span></label>`).join("")}</div>
      <div style="margin-top:10px;display:grid;gap:6px">
        <label class="chk"><input type="radio" name="impMode" value="keep" ${IMP.mode !== "ai" ? "checked" : ""}> Garder mes notes telles quelles (l'IA prépare seulement fiches, flashcards et quiz)</label>
        <label class="chk"><input type="radio" name="impMode" value="ai" ${IMP.mode === "ai" ? "checked" : ""}> L'IA remet aussi les nouveaux cours au propre</label>
      </div>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" data-impx="no">Annuler</button><button class="btn main" data-impx="classify" ${n ? "" : "disabled"}>Ranger ${n} page${n > 1 ? "s" : ""} avec l'IA</button></div>`;
  }

  /* ---------- étape 2 : l'IA range chaque page (matière, thème, cours existant) ---------- */
  /* La matière vient de OneNote (nom de la section, écrit en bas de chaque page du PDF) : on la relie à une matière de l'appli */
  const SYN = { mathematiques: "maths", math: "maths", anglaise: "anglais", english: "anglais", applications: "application", reseaux: "reseau" };
  const STOP = new Set(["et", "de", "des", "du", "la", "le", "les", "en", "d", "l", "a", "aux", "pour", "e", "si", "bts", "premiere", "annee", "services", "service"]);
  const toks = s => norm(s).split(" ").filter(w => w && !STOP.has(w)).map(w => SYN[w] || w);
  function mapSection(section) {
    if (!section) return "";
    const a = toks(section);
    let best = "", score = 0;
    for (const s of subjectsKnown()) {
      const b = toks(s);
      if (!b.length) continue;
      const common = b.filter(w => a.some(x => x === w || (x.length > 4 && w.length > 4 && (x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5)))))).length;
      const sc = common / b.length;
      if (sc > score) { score = sc; best = s; }
    }
    if (score >= 0.5) return best;
    if (/^culture economique juridique/.test(norm(section))) return "CEJM";
    // pas de matière proche : nom de la section, sans le bout coupé par OneNote
    return section.replace(/\s+-\s*\w?$/, "").replace(/\s+\S{1,6}$/, m => /^\s+(de|des|du|et|la|le|en)$/i.test(m) ? "" : m).trim();
  }

  function classifyPrompt(list, prevTheme) {
    const bySub = {};
    S.courses.filter(c => c.kind === "course").forEach(c => { (bySub[c.subject || "?"] = bySub[c.subject || "?"] || []).push(`${c.id} = « ${c.title || "sans titre"} »`); });
    const subs = [...new Set(list.map(x => x.matiere))];
    return `Tu ranges les notes de cours d'un élève de BTS SIO, exportées de OneNote. La matière de chaque morceau est déjà connue.
Pour chaque morceau, donne seulement :
- "t" : le THÈME, un titre court de 2 à 6 mots (ex. « Adressage IP », « Les contrats », « Logique des propositions », « Lettre de motivation »). Ne recopie jamais une phrase du texte. Un morceau qui continue le même sujet que le précédent (même matière) garde exactement le même thème : regroupe les pages d'une même notion (ex. plusieurs pages sur les contrats = « Les contrats »).${prevTheme ? " Le thème de la page juste avant ces morceaux était « " + prevTheme + " »." : ""}
- "e" : si le thème est déjà traité par un cours existant de la MÊME matière (liste ci-dessous), son identifiant ; sinon null.

COURS EXISTANTS PAR MATIÈRE :
${subs.map(s => `${s} : ${(bySub[s] || []).join(" ; ") || "aucun"}`).join("\n")}

Réponds uniquement en JSON, un élément par morceau, avec son identifiant : {"r":[{"id":"M1","t":"…","e":null}]}

MORCEAUX :
${list.map(x => `${x.mid} [${x.matiere}] ${x.text.replace(/\s+/g, " ").slice(0, 380)}`).join("\n")}`;
  }

  async function classify() {
    IMP.mode = (dlg.querySelector('input[name="impMode"]:checked') || {}).value || "keep";
    const chosen = IMP.items.map((c, i) => ({ ...c, n: i + 1, idx: i, mid: "M" + (i + 1), matiere: mapSection(c.section) || "" })).filter(x => IMP.sel[x.idx]);
    // sans nom de section (PDF d'une autre origine) : la matière reste à choisir dans la liste
    dlg.close();
    // petits lots par matière (6 pages au plus) : la petite IA locale se perd sur une longue liste
    const batches = [];
    let curB = null;
    for (const x of chosen) {
      if (!curB || curB.matiere !== x.matiere || curB.items.length >= 6) { curB = { matiere: x.matiere, items: [] }; batches.push(curB); }
      curB.items.push(x);
    }
    const byId = {};
    let failed = 0, lastErr = "", lastTheme = "";
    for (let b = 0; b < batches.length; b++) {
      const B = batches[b];
      let res;
      try {
        res = await aiJson(classifyPrompt(B.items, b > 0 && batches[b - 1].matiere === B.matiere ? lastTheme : ""), `Rangement par thème : ${B.matiere || "pages"} (${b + 1}/${batches.length})`,
          ["Lecture des pages…", "Recherche des thèmes…", "Comparaison avec tes cours…"]);
      } catch (e) {
        if (e && e.code === "cancelled") { toast("Rangement arrêté.", ""); return; }
        failed++; lastErr = (e && (e.message || e.code)) || "erreur"; continue;
      }
      const rows = Array.isArray(res && res.r) ? res.r : Array.isArray(res && res.pages) ? res.pages : Array.isArray(res) ? res : [];
      // on ne garde que les réponses qui concernent CE lot : dans l'ordre si le nombre correspond, sinon par identifiant du lot
      const mine = new Set(B.items.map(x => x.mid));
      rows.forEach((r, k) => {
        if (!r) return;
        let id = rows.length === B.items.length ? B.items[k].mid : (r.id ? String(r.id).toUpperCase() : null);
        if (!id || !mine.has(id)) return;
        byId[id] = { t: r.t || r.theme, e: r.e !== undefined ? r.e : r.existant };
        if (byId[id].t) lastTheme = String(byId[id].t);
      });
    }
    if (failed === batches.length) {
      toast("Le rangement par l'IA n'a pas pu se faire : " + lastErr + ". Réessaie quand l'IA est prête (Réglages › IA de rédaction).", "err");
      return;
    }
    const groups = [], index = {};
    let prev = null;
    for (const x of chosen) {
      // thème manquant ou trop long (phrase recopiée) : la page suit le thème de la page d'avant, dans la même matière
      let r = byId[x.mid];
      const bad = !r || !r.t || String(r.t).split(/\s+/).length > 9;
      if (bad) r = prev && prev.matiere === x.matiere ? prev.r : { t: x.title.split(/\s+/).slice(0, 6).join(" "), e: null };
      const exC = r.e && courseById(String(r.e));
      const ex = exC && norm(exC.subject) === norm(x.matiere) ? String(r.e) : null;
      const theme = String(r.t).replace(/^[«"\s]+|[»"\s.]+$/g, "").trim();
      const key = ex ? "ex:" + ex : norm(x.matiere) + "|" + norm(theme);
      if (!index[key]) { index[key] = { key, matiere: x.matiere, theme, existant: ex, items: [] }; groups.push(index[key]); }
      index[key].items.push(x);
      prev = { matiere: x.matiere, r };
    }
    IMP.groups = groups; IMP.gsel = {};
    groups.forEach((_, i) => { IMP.gsel[i] = true; });
    IMP.stage = "groups";
    renderGroups();
    dlg.showModal();
  }

  /* ---------- étape 3 : proposition de rangement, modifiable ---------- */
  function renderGroups() {
    const n = IMP.groups.filter((_, i) => IMP.gsel[i]).length;
    const subs = subjectsKnown();
    dlg.innerHTML = `<h3 style="margin-top:0">Voici comment l'IA a rangé tes notes</h3>
      <p class="small muted" style="margin:0 0 10px">Un cours par thème. Tu peux corriger la matière ou le thème avant d'importer.</p>
      <datalist id="impSubs">${subs.map(s => `<option value="${escH(s)}">`).join("")}</datalist>
      <div class="nfl" style="max-height:460px">${IMP.groups.map((g, i) => {
        const ex = g.existant && courseById(g.existant);
        return `<div class="nfi" style="cursor:default;flex-direction:column;gap:6px">
          <label class="row" style="gap:10px;align-items:center"><input type="checkbox" data-gi="${i}" ${IMP.gsel[i] ? "checked" : ""}>
            <b>${ex ? "Fusion avec « " + escH(ex.title || "cours") + " »" : "Nouveau cours"}</b>
            <span class="small muted">${g.items.map(x => "p." + (x.page || x.n)).join(", ")} · ${g.items.reduce((a, x) => a + x.words, 0).toLocaleString("fr-FR")} mots</span></label>
          <div class="row" style="gap:8px;width:100%">
            <input data-gm="${i}" list="impSubs" value="${escH(ex ? ex.subject || g.matiere : g.matiere)}" ${ex ? "disabled" : ""} aria-label="Matière" style="flex:1 1 180px;min-width:0">
            <input data-gt="${i}" value="${escH(ex ? ex.title || g.theme : g.theme)}" ${ex ? "disabled" : ""} aria-label="Thème" style="flex:2 1 240px;min-width:0">
            ${ex ? `<button class="btn ghost" data-gsplit="${i}" title="Créer un nouveau cours au lieu de fusionner">Ne pas fusionner</button>` : ""}
          </div></div>`;
      }).join("")}</div>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" data-impx="no">Annuler</button><button class="btn main" data-impx="ok" ${n ? "" : "disabled"}>Importer ${n} cours</button></div>`;
  }

  function doImport() {
    let created = 0, merged = 0;
    // deux cours qui finissent avec la même matière et le même thème (après correction) n'en font qu'un
    const seen = {};
    const final = [];
    IMP.groups.forEach((g, i) => {
      if (!IMP.gsel[i]) return;
      const key = g.existant ? "ex:" + g.existant : norm(g.matiere) + "|" + norm(g.theme);
      if (seen[key]) { seen[key].items.push(...g.items); return; }
      seen[key] = { ...g, items: g.items.slice() };
      final.push(seen[key]);
    });
    final.forEach(g => {
      const html = g.items.map(x => x.html).join("<p><br></p>");
      const text = g.items.map(x => x.text).join("\n\n");
      const ex = g.existant && courseById(g.existant);
      if (ex) {
        const add = `<h2>Notes de OneNote</h2>${html}`;
        ex.html = (ex.html || "") + add;
        ex.raw = ((ex.raw || "") + "\n\n" + text).trim();
        if (ex.notion && ex.notion.url) ex.notionAppend = (ex.notionAppend || "") + add;  // ajouté à sa page Notion à 23:00
        ex.updatedAt = Date.now();
        saveCourse(ex);
        merged++;
        return;
      }
      const subject = (g.matiere || "Divers").trim(), title = (g.theme || "Cours importé").trim();
      const t = targets.find(x => norm(x.name) === norm(subject));
      const dates = g.items.map(x => x.date).filter(Boolean).sort();
      const course = {
        id: newId(), kind: "course", title, subject, subjectId: t ? t.id : "new",
        createdAt: dates[0] || today(), status: IMP.mode === "ai" ? "draft" : "ready", html, raw: text,
        updatedAt: Date.now(), imported: { from: g.items.map(x => x.source).join(", "), at: today() },
      };
      S.courses.push(course);
      saveCourse(course);
      created++;
    });
    dlg.close();
    toast(`${created} cours créé${created > 1 ? "s" : ""}, ${merged} fusionné${merged > 1 ? "s" : ""}. Révisions à 18:00, Notion à 23:00.`, "ok");
    rerender();
  }

  /* ---------- import simple : un seul morceau (ou pas d'IA) ---------- */
  function importSingle() {
    IMP.groups = IMP.items.map((c, i) => ({ key: "s" + i, matiere: "", theme: c.title, existant: null, items: [{ ...c, n: i + 1 }] }));
    IMP.gsel = {}; IMP.groups.forEach((_, i) => { IMP.gsel[i] = true; });
    renderGroups();
    dlg.showModal();
  }

  async function pick() {
    let r;
    try { r = await window.pywebview.api.import_pick(); }
    catch (e) { toast("Import impossible : " + ((e && e.message) || e), "err"); return; }
    if (!r) return;  // fenêtre de choix fermée
    IMP.items = r.courses || []; IMP.errors = r.errors || []; IMP.sel = {};
    IMP.items.forEach((c, i) => { IMP.sel[i] = !c.warn; });
    if (!IMP.items.length) { toast(IMP.errors[0] || "Aucun cours trouvé dans ces fichiers.", "err"); return; }
    if (IMP.items.length === 1 && !IMP.errors.length) { importSingle(); return; }
    IMP.stage = "pick";
    renderPick();
    dlg.showModal();
  }

  dlg.addEventListener("change", e => {
    const t = e.target;
    if (t.dataset.imp !== undefined) { IMP.sel[t.dataset.imp] = t.checked; IMP.mode = (dlg.querySelector('input[name="impMode"]:checked') || {}).value; renderPick(); }
    else if (t.dataset.gi !== undefined) { IMP.gsel[t.dataset.gi] = t.checked; const b = dlg.querySelector('[data-impx="ok"]'); const n = IMP.groups.filter((_, i) => IMP.gsel[i]).length; b.disabled = !n; b.textContent = "Importer " + n + " cours"; }
  });
  dlg.addEventListener("input", e => {
    const t = e.target;
    if (t.dataset.gm !== undefined) IMP.groups[t.dataset.gm].matiere = t.value;
    if (t.dataset.gt !== undefined) IMP.groups[t.dataset.gt].theme = t.value;
  });
  dlg.addEventListener("click", e => {
    const s = e.target.closest("[data-gsplit]");
    if (s) { const g = IMP.groups[s.dataset.gsplit]; const ex = courseById(g.existant); g.matiere = ex ? ex.subject : g.matiere; g.existant = null; renderGroups(); return; }
    const b = e.target.closest("[data-impx]"); if (!b) return;
    if (b.dataset.impx === "classify") classify();
    else if (b.dataset.impx === "ok") {
      const empty = IMP.groups.some((g, i) => IMP.gsel[i] && !g.existant && !String(g.matiere || "").trim());
      if (empty) { toast("Indique la matière de chaque cours.", "err"); return; }
      doImport();
    } else dlg.close();
  });
  document.addEventListener("click", e => {
    if (!e.target.closest("[data-import]")) return;
    e.preventDefault();
    pick();
  });
})();
