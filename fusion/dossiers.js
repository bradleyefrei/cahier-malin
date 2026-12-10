/* Cahier Malin (version Python) : À CHAQUE OUVERTURE, on retrouve les cours rangés sur l'ordinateur.
   Inséré dans le bloc du script principal (après dedupe.js : il réutilise ddNorm, ddContain, ddText).
   - Chaque dossier de « Mes cours\<Matière>\<date - titre> » que l'appli ne connaît pas encore est ajouté,
     avec ses fiches et son quiz s'ils sont déjà écrits dans « fiches et quiz.md ».
   - Pas de doublon : si le même cours est déjà dans l'appli (même titre dans la même matière, ou au moins
     85 % du même texte), le dossier en trop part dans Mes cours\_Corbeille (ses fiches sont reprises si besoin).
   - Les quiz abîmés (réponses réduites à des lettres) sont réparés ou refaits.
   - Ensuite, les cours qui n'ont pas encore leurs fiches sont préparés tout de suite par l'IA. */

const DIR_RENAME = {
  "Administration des systèmes et des réseaux": "Administration",
  "Conception et développement d'applications": "Conception d'application",
  "Cybersécurité des services informatiques": "Cybersécurité (BTS, première année)",
  "Support et mise à disposition de services informat": "Support",
  "Culture General": "Culture générale",
};
let dirSynced = false;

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
    const twin = courses().find(c =>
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
  }
  // fiches tout de suite pour les cours qui n'en ont pas encore
  setTimeout(() => { try { if (pendingC().length) autoRun(true); } catch (e) {} }, 4000);
}

const dirWait = setInterval(() => {
  if (dirSynced) { clearInterval(dirWait); return; }
  syncFolders().catch(e => console.warn("Mes cours", e));
}, 2000);
window.cmSyncFolders = () => { dirSynced = false; return syncFolders(); };
/* diagnostic (lecture seule) : [nombre de cours, dont avec fiches] */
window.cmCourseCount = () => { const cs = S.courses.filter(c => c && c.kind === "course"); return [cs.length, cs.filter(c => c.kit).length, dirSynced]; };
