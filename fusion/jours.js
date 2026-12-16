/* Cahier Malin (version Python) : UN SEUL COURS PAR JOUR dans chaque matière.
   Inséré dans le bloc du script principal (après dossiers.js : il réutilise ddNorm, ddContain, ddText, ddScore).
   Les cours de la même matière et de la même date sont réunis en un seul, à l'ouverture puis chaque minute :
   - le texte de chacun est gardé, l'un après l'autre, sous son titre (une copie exacte n'est gardée qu'une fois) ;
   - fiches, flashcards (avec les progrès), quiz, mnémotechniques et cartes mentales sont mis bout à bout, rien n'est refait ;
     un cours qui n'avait pas encore ses fiches : l'IA prépare seulement les siennes et les ajoute ;
   - l'audio et les documents vont dans le dossier du cours réuni ;
   - chaque cours d'origine est gardé en copie (kind « merged-backup »), son dossier va dans Mes cours\_Corbeille.
   Attendent leur tour : un cours ouvert, en enregistrement, ou pas encore rédigé par l'IA alors que les autres le sont. */

const dayFold = s => String(s || "").normalize("NFC").toLowerCase();   // Windows ne distingue pas les majuscules
const dayTime = c => { const m = /^c-([0-9a-z]{8})-/.exec(c.id || ""); return m ? parseInt(m[1], 36) : 0; };
const dayEmpty = c => !plainOf(c.html || "").trim() && !c.notes && !c.kit && !String(c.raw || "").trim();
const daySame = (a, b) => {
  const ra = ddNorm(a.raw), rb = ddNorm(b.raw);
  // même enregistrement rédigé deux fois par l'IA sous deux titres : les deux versions sont gardées
  return (ra.length >= 40 && ra === rb && ddNorm(dayTitle(a)) === ddNorm(dayTitle(b))) || ddContain(ddText(a), ddText(b)) >= 0.85;
};

/* cours qu'on ne doit pas toucher maintenant */
function dayBusy(c) {
  if (c === editing || (R.course === c && (R.on || R.finishing))) return true;
  if (viewOf() === "course" && S.current === c.id) return true;      // en train d'être lu ou révisé
  return dayEmpty(c) && (c.createdAt || "") >= today();               // vient d'être créé (ou audio du téléphone en route)
}

/* listes de cours à réunir : même matière, même jour */
function dayGroups() {
  const g = {};
  for (const c of S.courses) {
    if (!c || c.kind !== "course" || !c.createdAt || dayBusy(c)) continue;
    const k = ddNorm(c.subject) + "|" + c.createdAt;
    (g[k] = g[k] || []).push(c);
  }
  return Object.values(g).flatMap(list => {
    // cours que l'IA doit réécrire avec ses documents : il absorbe ses copies, et rejoindra les autres une fois réécrit
    const out = [];
    for (const c of list.filter(x => x.notesRedo)) {
      if (!list.includes(c)) continue;
      const same = list.filter(x => x !== c && !x.dayTitles && daySame(x, c));
      list = list.filter(x => x !== c && !same.includes(x));
      out.push([c, ...same]);
    }
    return [...out, list];
  }).map(list => {
    // un brouillon n'est pas mélangé à un cours déjà rédigé : il le rejoint dès que l'IA l'a rédigé
    const ready = list.filter(c => c.status === "ready");
    return ready.length ? list.filter(c => c.status === "ready" || dayEmpty(c)) : list;
  }).filter(list => list.length > 1);
}

const dayTitle = c => {
  const t = plain(c.title || "").trim(), s = String(c.subject || "").trim();
  return s && t.toLowerCase().startsWith(s.toLowerCase() + " - ") ? t.slice(s.length + 3).trim() : t;
};
function dayAutoTitle(titles) {
  if (titles.length <= 2) return titles.join(" + ");
  return `${titles[0]}, ${titles[1]} et ${titles.length - 2} autre${titles.length > 3 ? "s" : ""}`;
}

/* ajoute les révisions `from` à la suite de `into` ; renvoie la nouvelle place de chaque flashcard */
function dayAddKit(into, from) {
  const pos = {}, key = x => ddNorm(x && x.q), at = new Map();
  into.flashcards = arr(into.flashcards).slice();
  into.flashcards.forEach((x, i) => { if (!at.has(key(x))) at.set(key(x), i); });
  arr(from.flashcards).forEach((x, i) => {
    const k = key(x);
    if (k && at.has(k)) { pos[i] = at.get(k); return; }
    pos[i] = into.flashcards.length; at.set(k, pos[i]); into.flashcards.push(x);
  });
  for (const f of ["fiches", "quiz", "mnemos", "feynman"]) {
    const have = new Set(arr(into[f]).map(x => JSON.stringify(x)));
    into[f] = arr(into[f]).concat(arr(from[f]).filter(x => !have.has(JSON.stringify(x))));
  }
  const a = into.carte_mentale, b = from.carte_mentale;
  if (!a || !a.centre) { if (b) into.carte_mentale = b; }
  else if (b && b.centre && JSON.stringify(a) !== JSON.stringify(b))
    into.carte_mentale = { centre: "Cours du jour", branches: arr(a.branches).concat(arr(b.branches)) };
  into.qv = 2;
  if (into.quiz.length) delete into.qRedo;
  return pos;
}

/* cours réuni à partir de la liste (ne modifie aucun cours) : { keep, drops, patch } */
function dayMerge(list) {
  const keep = list.find(c => c.notesRedo) || list.find(c => c.dayTitles) || list.slice().sort((a, b) => ddScore(b) - ddScore(a))[0];
  const rest = list.filter(c => c !== keep);
  // copies exactes : leur texte et leurs révisions sont déjà là, on ne reprend que les progrès
  const parts = [keep], twins = [];
  for (const c of rest.slice().sort((a, b) => ddScore(b) - ddScore(a))) {
    const twin = dayEmpty(c) ? keep : parts.find(p => daySame(p, c));
    if (twin) twins.push([twin, c]); else parts.push(c);
  }
  parts.sort((a, b) => (b === keep && !!keep.dayTitles) - (a === keep && !!keep.dayTitles) || dayTime(a) - dayTime(b) || String(a.id).localeCompare(String(b.id)));

  const many = parts.length > 1, p = {};
  const draft = list.every(c => c.status !== "ready");
  if (many) {
    const titles = parts.flatMap(c => c.dayTitles || [dayTitle(c)]).filter(Boolean);
    const uniq = titles.filter((t, i) => titles.findIndex(x => ddNorm(x) === ddNorm(t)) === i);
    p.html = parts.map(c => (c.dayTitles || !dayTitle(c) ? "" : `<h1>${escH(dayTitle(c))}</h1>`) + (c.html || "")).join("");
    p.raw = parts.map(c => c.raw || "").filter((x, i, l) => x.trim() && l.findIndex(y => ddNorm(y) === ddNorm(x)) === i).join("\n\n———\n\n");
    if (!draft) {
      p.dayTitles = uniq;
      // titre changé à la main : on le garde
      if (!keep.dayTitles || keep.title === keep.dayAuto) p.title = p.dayAuto = dayAutoTitle(uniq) || keep.title;
    } else if (!keep.title) p.title = uniq[0] || "";
    const ns = parts.map(c => c.notes);
    if (ns.every(n => n && typeof n === "object")) {
      const all = f => ns.flatMap(n => arr(n[f]));
      p.notes = Object.assign({}, keep.notes, { titre: p.title || keep.title, resume: ns.map(n => [].concat(n.resume || []).join(" ")).filter(Boolean).join(" "),
        sections: all("sections"), definitions: all("definitions"), a_retenir: all("a_retenir"), dates_formules: all("dates_formules"), consignes: all("consignes") });
    } else p.notes = undefined;   // l'IA se sert alors du texte complet
  }

  // révisions : celles qui existent mises bout à bout, les autres préparées à part
  const twinOf = c => twins.filter(([t]) => t === c).map(([, d]) => d);
  const cards = {};
  let kit = null;
  const missing = [];
  for (const c of parts) {
    missing.push(...arr(c.kitMissing));
    const src = c.kit ? c : twinOf(c).find(d => d.kit);
    if (!src) { if (!dayEmpty(c)) missing.push({ title: dayTitle(c), html: c.html || "", notes: c.notes }); continue; }
    if (!kit) kit = { qv: 2 };
    const k = JSON.parse(JSON.stringify(src.kit));
    fixQuiz(k);
    const pos = dayAddKit(kit, k);
    for (const d of [src, c, ...twinOf(c)]) {
      const same = d === src || (d.kit && JSON.stringify(d.kit.flashcards) === JSON.stringify(src.kit.flashcards));
      if (same) for (const [i, v] of Object.entries(d.cards || {})) if (pos[i] != null) cards[pos[i]] = Math.max(cards[pos[i]] || 1, v);
    }
  }
  if (kit) {
    p.kit = kit; p.cards = cards;
    p.kitMissing = missing.length ? missing : undefined;
    p.kitRedo = missing.length || list.some(c => c.kitRedo) ? true : undefined;
    if (many) { p.quizBest = null; p.best = undefined; }   // le quiz a changé
  }

  const dates = list.map(c => c.examDate).filter(d => d && d >= today()).sort();
  if (dates.length) p.examDate = dates[0];
  p.minutes = parts.reduce((n, c) => n + (+c.minutes || 0), 0);
  p.done = Object.assign({}, ...list.map(c => c.done || {}));
  if (list.some(c => c.audio)) p.audio = true;
  const web = list.flatMap(c => arr(c.web));
  if (web.length) p.web = web.filter((x, i) => web.findIndex(y => y.title === x.title) === i);
  p.mergedFrom = list.flatMap(c => c.mergedFrom || []).concat(rest.map(c => ({ id: c.id, title: c.title, at: today() })));
  return { keep, drops: rest, patch: p };
}

let dayRunning = false;
async function groupDays() {
  if (dayRunning || !S.loaded || !D.full || !dev.root || !dirSynced || autoBusy || aiBusy || docsBusy || mergeBusy) return 0;
  if (CLS.busy || Object.keys(CLS.files).length) return 0;   // synchronisation ou transcription d'un audio du téléphone en cours
  dayRunning = true;
  let n = 0;
  const where = [];
  try {
    if (typeof exLoad === "function") await exLoad();
    for (const first of dayGroups()) {
      // copie de sécurité de chaque cours avant d'y toucher, relue sur le disque
      let saved = true;
      const stamp = first.map(c => c.updatedAt);
      for (const c of first) {
        const id = (c.dayTitles ? "merged-" + Date.now().toString(36) + "-" : "merged-") + c.id;
        await Store.put(id, Object.assign({}, c, { kind: "merged-backup", at: today() }));
        if (Store.mode === "db" && !(await Store.col().doc(id).get()).exists) saved = false;
      }
      if (!saved) { console.warn("copie de sécurité impossible : cours non réunis"); continue; }
      // quelque chose a changé pendant la copie (cours ouvert, modifié, IA lancée) : à la prochaine minute
      if (autoBusy || aiBusy || first.some((c, i) => !S.courses.includes(c) || c.updatedAt !== stamp[i] || dayBusy(c))) continue;

      const { keep, drops, patch } = dayMerge(first);
      for (const [k, v] of Object.entries(patch)) if (v === undefined) delete keep[k]; else keep[k] = v;
      S.courses = S.courses.filter(c => !drops.includes(c));
      if (FC && FC.id === keep.id) FC = null;
      if (QZ && QZ.id === keep.id) QZ = null;
      for (const d of drops) {
        clearTimeout(timers[d.id]); clearTimeout(expT[d.id]);
        if (R.course === d) { R.course = null; R.folder = null; }
        Store.put("merged-" + d.id, Object.assign({}, d, { kind: "merged-backup", mergedInto: keep.id, at: today() }));
      }
      // examens : le cours réuni remplace ceux qu'il contient
      const gone = new Set(drops.map(d => d.id));
      for (const e of EX.list || []) {
        if (!(e.courseIds || []).some(id => gone.has(id))) continue;
        e.courseIds = [...new Set(e.courseIds.map(id => gone.has(id) ? keep.id : id))];
        exSave(e);
      }
      await saveCourse(keep);
      for (const d of drops) Store.del(d.id);
      n += drops.length;
      where.push(`${keep.subject} (${niceDate(keep.createdAt)})`);

      // dossiers : audio et documents rejoignent le cours réuni
      try {
        await courseFolder(keep);
        for (const d of drops) {
          if (!d.folder || S.courses.some(c => dayFold(c.folder) === dayFold(d.folder))) continue;   // dossier partagé : déjà au bon endroit
          const names = (await window.pywebview.api.absorb_folder(dev.root, d.folder, keep.folder)) || {};
          for (const [name, doc] of Object.entries(d.docs || {})) {
            keep.docs = keep.docs || {};
            keep.docs[names[name] || name] = keep.docs[names[name] || name] || doc;
          }
          await trashFolder(d);
        }
        saveCourse(keep);
      } catch (e) { console.warn("dossiers du jour", e); }
    }
  } catch (e) { console.warn("cours réunis par jour", e); }
  finally { dayRunning = false; }
  if (n) {
    toast(`📅 Un seul cours par jour : ${n} cours réuni${n > 1 ? "s" : ""} avec ${where.length > 1 ? "ceux" : "celui"} du même jour (${where.slice(0, 3).join(" ; ")}${where.length > 3 ? "…" : ""}).`, "ok");
    try { rerender(); } catch (e) {}
  }
  return n;
}

/* un cours réuni n'est jamais réécrit en entier à partir d'un document */
const dayCheckNotes = checkNotesRedo;
checkNotesRedo = c => c && c.dayTitles ? false : dayCheckNotes(c);

/* révisions d'un cours réuni : l'IA prépare seulement ce qui manque (un cours sans fiches, un nouveau document) et l'ajoute */
const dayGenerateKit = generateKit;
generateKit = async function (c, silent) {
  if (!silent || !c.dayTitles || !c.kit) {
    const ok = await dayGenerateKit(c, silent);
    if (ok && c.kitMissing) { delete c.kitMissing; saveCourse(c); }
    return ok;
  }
  let todo = arr(c.kitMissing).slice();
  if (!todo.length) {
    const docs = Object.values(c.docs || {}).filter(d => d && d.text && !d.inCourse);
    if (docs.length) todo = [{ title: "Documents", html: docs.map(d => "<p>" + escH(d.text) + "</p>").join("") }];
  }
  try {
    while (todo.length) {
      const t = todo[0], part = { id: c.id, title: t.title, subject: c.subject, createdAt: c.createdAt, examDate: c.examDate, html: t.html, notes: t.notes };
      const k = await aiJson(kitPrompt(part), "Préparation des révisions", ["Création des fiches et du quiz…"], true);
      if (!k || typeof k !== "object" || !arr(k.flashcards).length) throw { code: "bad_shape" };
      fixQuiz(k);
      dayAddKit(c.kit, k);
      todo.shift();
      c.kitMissing = todo.slice();
      await saveCourse(c);
    }
    delete c.kitMissing; delete c.kitRedo;
    if (FC && FC.id === c.id) FC = null;
    if (QZ && QZ.id === c.id) QZ = null;
    await saveCourse(c);
    return true;
  } catch (e) { S.autoErr = aiErr(e); return false; }
};

/* enregistrement du téléphone destiné à un cours réuni entre-temps : on retrouve le cours qui le contient */
const dayCourse = id => S.courses.find(c => c.id === id) || S.courses.find(c => arr(c.mergedFrom).some(m => m.id === id));

window.cmGroupDays = groupDays;
/* diagnostic (lecture seule) : ce qui serait réuni maintenant */
window.cmDayGroups = () => dayGroups().map(l => `${l[0].createdAt} | ${l[0].subject} | ${l.length} cours`);
