/* Cahier Malin (version Python) : À CHAQUE OUVERTURE, on retrouve les cours rangés sur l'ordinateur.
   Inséré dans le bloc du script principal (après dedupe.js : il réutilise ddNorm, ddContain, ddText).
   - Chaque dossier de « Mes cours\<Matière>\<date - titre> » que l'appli ne connaît pas encore est ajouté,
     avec ses fiches et son quiz s'ils sont déjà écrits dans « fiches et quiz.md ».
   - Pas de doublon : si le même cours est déjà dans l'appli (même titre dans la même matière, ou au moins
     85 % du même texte), le dossier en trop part dans Mes cours\_Corbeille (ses fiches sont reprises si besoin).
   - Les documents (PDF, Word, PowerPoint, texte) posés dans le dossier d'un cours y sont ajoutés, et les fiches
     et le quiz sont refaits avec (vérifié chaque minute).
   - Les quiz abîmés (réponses réduites à des lettres) sont réparés ou refaits.
   - Ensuite, les cours qui n'ont pas encore leurs fiches sont préparés tout de suite par l'IA. */

const DIR_RENAME = {
  "Administration des systèmes et des réseaux": "Administration",
  "Conception et développement d'applications": "Conception d'application",
  "Cybersécurité des services informatiques": "Cybersécurité (BTS, première année)",
  "Support et mise à disposition de services informat": "Support",
  "Culture General": "Culture générale",
  "Eco Management": "CEJM",
  "Eco Mangement": "CEJM",
  "Droit": "CEJM",
  "Cybersecurité": "Cybersécurité (BTS, première année)",
  "Cybersecurite": "Cybersécurité (BTS, première année)",
};
let dirSynced = false;

/* Matières en double regroupées (une seule matière, un seul dossier dans Mes cours) :
   - économie, management et droit font partie du CEJM (culture économique, juridique et managériale) ;
   - « Culture General » (sans accent) -> « Culture générale » ;
   - « Cybersecurité » (sans accent) -> « Cybersécurité (BTS, première année) ».
   Le cours change de matière et son dossier est déplacé. Fait à l'ouverture puis chaque minute
   (un nouveau cours créé dans l'ancienne matière est rangé aussitôt). */
const SUBJECT_MERGE = [
  [/^(?:[ée]co(?:nomie)?(?:\s*(?:et|&|-)?\s*mana?ge?ment)?|mana?ge?ment|droit|juridique)$/i, "CEJM"],
  [/^culture\s*g[ée]n[ée]rale?$/i, "Culture générale"],
  [/^cyber\s*-?\s*s[ée]curit[ée]$/i, "Cybersécurité (BTS, première année)"],
];
const mergedSubject = s => { s = String(s || "").trim(); const r = SUBJECT_MERGE.find(([re, to]) => re.test(s) && s !== to); return r ? r[1] : null; };
let mergeBusy = false;
async function mergeSubjects() {
  if (mergeBusy || !S.loaded) return 0;
  mergeBusy = true;
  const moved = {};
  try {
    const all = S.courses.filter(c => c && c.kind === "course");
    for (const c of all) {
      const to = mergedSubject(c.subject);
      if (!to) continue;
      if (R.course === c && (R.on || R.finishing)) continue;   // cours en train d'être enregistré : à la vérification suivante
      const ref = all.find(x => x.subject === to && x.subjectId && x.subjectId !== "new");
      const from = c.subject;
      c.subject = to;
      c.subjectId = ref ? ref.subjectId : "new";
      delete c.webKey;
      // Windows ne distingue pas les majuscules : « Culture Générale\… » est déjà le bon dossier, on n'y touche pas
      const sameDir = c.folder && c.folder.normalize("NFC").toLowerCase() === wantRel(c).normalize("NFC").toLowerCase();
      if (D.full && dev.root && c.folder && !sameDir) { try { await courseFolder(c); } catch (e) { console.warn("dossier de matière", e); } }
      saveCourse(c, true);
      (moved[to] = moved[to] || new Set()).add(from);
    }
    const parts = Object.entries(moved).map(([to, from]) => [...from].join(" / ") + " → " + to);
    if (parts.length) { toast("📚 Matières regroupées : " + parts.join(" ; ") + ".", "ok"); try { rerender(); } catch (e) {} }
  } finally { mergeBusy = false; }
  return Object.keys(moved).length;
}

async function syncFolders() {
  if (dirSynced || !S.loaded || !D.full || !dev.root || !(window.pywebview && window.pywebview.api)) return;
  dirSynced = true;
  const courses = () => S.courses.filter(c => c && c.kind === "course");
  const subjOf = name => {
    const n = DIR_RENAME[name] || name, hit = courses().find(c => ddNorm(c.subject) === ddNorm(n));
    return hit ? hit.subject : n;
  };
  let res = {};
  try { res = (await window.pywebview.api.scan_course_folders(dev.root, courses().map(c => c.folder).filter(Boolean))) || {}; }
  catch (e) { console.warn("lecture de Mes cours", e); }
  // Windows ne distingue pas les majuscules : on ne touche jamais au dossier d'un cours de l'appli
  const fkey = s => String(s || "").normalize("NFC").toLowerCase();
  const inUse = rel => courses().some(c => fkey(c.folder) === fkey(rel));
  let added = 0, dup = 0;
  // dossiers de cours déjà fusionnés avec un autre : restes en double, mis de côté
  for (const rel of res.merged || []) {
    if (inUse(rel)) continue;
    try { await trashFolder({ folder: rel }); dup++; } catch (e) {}
  }
  for (const f of res.found || []) {
    if (inUse(f.folder)) continue;
    const subject = subjOf(f.subject), text = plainOf(f.html || "") || f.raw || "";
    // dossier créé à la main avec des documents : jamais mis à la corbeille, même s'il ressemble à un cours
    const twin = f.docs ? null : courses().find(c =>
      (ddNorm(c.title) && ddNorm(c.title) === ddNorm(f.title) && ddNorm(c.subject) === ddNorm(subject)) ||
      ddContain(ddText(c), text) >= 0.85);
    if (twin) {
      if (!twin.kit && f.kit) { twin.kit = f.kit; twin.cards = {}; saveCourse(twin); }
      if (!inUse(f.folder)) { try { await trashFolder({ folder: f.folder }); } catch (e) {} }
      dup++;
      continue;
    }
    const c = {
      id: newId(), kind: "course", title: f.title || "Cours retrouvé", subject, subjectId: "new",
      createdAt: f.date || today(), status: "ready", html: f.html, raw: f.raw || "", updatedAt: Date.now(),
      folder: f.folder, imported: { from: "Mes cours/" + f.folder, at: today() },
    };
    if (f.kit) { c.kit = f.kit; c.cards = {}; }
    if (f.docs) { c.docs = {}; for (const [n, sig] of Object.entries(f.docs)) c.docs[n] = { sig, inCourse: true, at: today() }; }
    S.courses.push(c);
    saveCourse(c);
    added++;
  }
  if (added || dup) {
    toast(`Mes cours : ${added} cours retrouvé${added > 1 ? "s" : ""} sur l'ordinateur` +
      (dup ? `, ${dup} doublon${dup > 1 ? "s" : ""} mis de côté (Mes cours\\_Corbeille)` : "") + ".", "ok");
    try { rerender(); } catch (e) {}
  }
  // quiz abîmés (réponses réduites à « A, B, C, D ») : réparés, sinon marqués pour être refaits par l'IA
  for (const c of courses()) {
    if (c.kit && typeof c.kit === "object" && c.kit.qv !== 2) { try { fixQuiz(c.kit); saveCourse(c, true); } catch (e) {} }
    // documents déjà ajoutés avant cette version : un cours mal enregistré est réécrit avec leur texte
    try { if (checkNotesRedo(c)) saveCourse(c, true); } catch (e) {}
  }
  await mergeSubjects();
  await groupDays();   // un seul cours par jour et par matière (jours.js)
  await syncDocs();
  // fiches tout de suite pour les cours qui n'en ont pas encore
  setTimeout(() => { try { if (pendingC().length) autoRun(true); } catch (e) {} }, 4000);
}

/* Documents (PDF, Word, PowerPoint, texte, photos) posés dans le dossier d'un cours : ajoutés au cours,
   puis fiches, flashcards et quiz refaits par l'IA pour les prendre en compte. Vérifié à l'ouverture puis chaque minute. */
let docsBusy = false;
async function syncDocs() {
  if (docsBusy || !dirSynced || !dev.root || !(window.pywebview && window.pywebview.api)) return 0;
  docsBusy = true;
  try {
    const list = S.courses.filter(c => c && c.kind === "course" && c.folder).map(c => ({
      id: c.id, folder: c.folder,
      seen: Object.fromEntries(Object.entries(c.docs || {}).map(([n, d]) => [n, d.sig])),
    }));
    if (!list.length) return 0;
    const res = (await window.pywebview.api.course_docs(dev.root, list)) || {};
    let added = 0, bad = [];
    const touched = [];
    for (const [id, r] of Object.entries(res)) {
      const c = S.courses.find(x => x.id === id);
      if (!c || !r) continue;
      const docs = c.docs || {};
      let changed = false, dirty = (r.new || []).length > 0;
      for (const d of r.new || []) {
        const was = docs[d.name];
        docs[d.name] = d.error ? { sig: d.sig, error: d.error, at: today() }
                               : { sig: d.sig, html: d.html || "", text: d.text || "", at: today() };
        if (d.error) { if (!was || was.error !== d.error) bad.push(d.name); }
        else { changed = true; added++; }
      }
      // document retiré du dossier : il ne compte plus pour les révisions
      const here = new Set(r.present || []);
      for (const n of Object.keys(docs)) {
        if (!here.has(n)) { if (docs[n].text) changed = true; delete docs[n]; dirty = true; }
      }
      if (!dirty) continue;
      c.docs = docs;
      if (changed && c.kit) c.kitRedo = true;   // sans fiches : elles seront préparées avec les documents
      if (changed) checkNotesRedo(c);           // enregistrement raté + texte complet posé : le cours est réécrit avec
      saveCourse(c);
      if (changed) touched.push(c);
    }
    if (added) {
      toast(`📎 ${added} document${added > 1 ? "s" : ""} ajouté${added > 1 ? "s" : ""} à ` +
        (touched.length === 1 ? `« ${touched[0].title || "ton cours"} »` : `${touched.length} cours`) +
        " : fiches et quiz vont être refaits avec.", "ok");
      setTimeout(() => { try { autoRun(true); } catch (e) {} }, 1500);
    }
    if (bad.length) toast("Document non lu : " + bad.join(", ") + ". L'appli lit les PDF, Word, PowerPoint, fichiers texte et photos.", "err");
    if (added || bad.length) { try { rerender(); } catch (e) {} }
    return added;
  } catch (e) { console.warn("documents des cours", e); return 0; }
  finally { docsBusy = false; }
}
setInterval(() => { mergeSubjects().then(() => groupDays()).then(() => syncDocs()); }, 60000);
window.cmSyncDocs = syncDocs;

/* Mes cours\_Corbeille vidée le 30 de chaque mois (le dernier jour en février) pour libérer de la place.
   Vérifié à l'ouverture puis chaque heure ; appli fermée ce jour-là : c'est fait à la prochaine ouverture. */
async function trashCheck() {
  if (!dev.root || !(window.pywebview && window.pywebview.api && window.pywebview.api.empty_trash_if_due)) return;
  try {
    const r = await window.pywebview.api.empty_trash_if_due(dev.root);
    const got = (r && r.rescued) || [];
    if (got.length) {
      toast(`♻️ ${got.length} fichier${got.length > 1 ? "s" : ""} encore utile${got.length > 1 ? "s" : ""} sorti${got.length > 1 ? "s" : ""} de la corbeille et remis dans ${got.length > 1 ? "leurs cours" : "son cours"} : ` +
        got.map(x => x.split("/").pop()).slice(0, 4).join(", ") + (got.length > 4 ? "…" : "") + ".", "ok");
      setTimeout(() => { try { syncDocs(); } catch (e) {} }, 2000);   // documents récupérés : pris en compte pour les révisions
    }
    if (r && r.n) toast(`🗑 Corbeille du mois vidée : ${r.n} élément${r.n > 1 ? "s" : ""} supprimé${r.n > 1 ? "s" : ""} (${r.mb} Mo libérés).`, "ok");
  } catch (e) { console.warn("corbeille", e); }
}
setTimeout(trashCheck, 20000);
setInterval(trashCheck, 3600000);

const dirWait = setInterval(() => {
  if (dirSynced) { clearInterval(dirWait); return; }
  syncFolders().catch(e => console.warn("Mes cours", e));
}, 2000);
window.cmSyncFolders = () => { dirSynced = false; return syncFolders(); };
/* diagnostic (lecture seule) : [nombre de cours, dont avec fiches] */
window.cmCourseCount = () => { const cs = S.courses.filter(c => c && c.kind === "course"); return [cs.length, cs.filter(c => c.kit).length, dirSynced]; };
/* diagnostic (lecture seule) : documents d'un cours, révisions à refaire, et si la consigne de l'IA contient un mot */
window.cmCourseInfo = (part, word) => {
  const c = S.courses.find(x => x && x.kind === "course" && x.folder && x.folder.includes(part));
  if (!c) return null;
  return { id: c.id, title: c.title, subject: c.subject, date: c.createdAt, htmlLen: (c.html || "").length,
    docs: Object.fromEntries(Object.entries(c.docs || {}).map(([n, d]) => [n, d.error || (d.inCourse ? "dans le cours" : "texte " + (d.text || "").length)])),
    kitRedo: !!c.kitRedo, notesRedo: !!c.notesRedo, pending: pendingC().includes(c), promptHas: word ? kitPrompt(c).includes(word) : null,
    recLang: recLang(c), recHint: recHint(c), webTerms: webTerms(c) };
};
window.cmShowCourse = id => { location.hash = "cours-" + id; };
window.cmTestWeb = part => { const c = S.courses.find(x => x && x.folder && x.folder.includes(part)); window._web = null;
  addWeb(c).then(() => { window._web = [arr(c.web).map(x => x.title), kitPrompt(c).includes("COMPLÉMENTS TROUVÉS SUR INTERNET")]; }); };
window.cmTestWebResult = () => window._web;
