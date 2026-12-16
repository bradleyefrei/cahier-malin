/* Cahier Malin (version Python) : FUSION DES COURS EN DOUBLE, avant la rédaction du soir.
   Inséré dans le bloc du script principal (comme auto-notion.js) : il enveloppe autoRun (rédaction de 18:00).
   Deux cours sont « identiques » s'ils sont dans la même matière ET
     - ont le même titre (sans tenir compte des accents, majuscules, ponctuation), ou
     - ont presque le même contenu (l'un contient au moins 85 % de l'autre).
   On garde le plus complet (révisions, page Notion, texte le plus long) ; le texte de l'autre y est ajouté
   s'il apporte quelque chose, ses progrès de flashcards et sa date de contrôle sont repris.
   Une copie du cours retiré est gardée (kind « merged-backup ») et son dossier va dans Mes cours\_Corbeille. */

const DD_KEY = "cmn-dedupe";
const ddNorm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function ddShingles(text) {
  const w = ddNorm(text).split(" ").filter(Boolean), out = new Set();
  for (let i = 0; i + 4 < w.length; i++) out.add(w.slice(i, i + 5).join(" "));
  return out;
}
/* part du plus petit texte qui se retrouve dans le plus grand (0 à 1) */
function ddContain(a, b) {
  const A = ddShingles(a), B = ddShingles(b);
  if (A.size < 8 || B.size < 8) return 0;
  const [small, big] = A.size <= B.size ? [A, B] : [B, A];
  let n = 0; small.forEach(x => { if (big.has(x)) n++; });
  return n / small.size;
}
function ddText(c) { return plainOf(c.html || "") || c.raw || ""; }
function ddScore(c) { return (c.dayTitles ? 16 : 0) + (c.kit ? 4 : 0) + (c.notion && c.notion.url ? 2 : 0) + (c.notes ? 1 : 0) + ddText(c).length / 1e6; }

function ddSources(c) {
  const src = (c.imported && c.imported.from) || "";
  const pages = [...src.matchAll(/([^,]+?\.pdf) p\.(\d+)/gi)].map(m => m[1].trim().toLowerCase() + "#" + m[2]).sort();
  return pages.length ? pages.join("|") : "";
}
function findDuplicates() {
  const cs = S.courses.filter(c => c && c.kind === "course" && !(typeof editing !== "undefined" && c === editing));
  const pairs = [];
  for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
    const a = cs[i], b = cs[j];
    // importés depuis exactement les mêmes pages d'un fichier (même réécrits par l'IA ou rangés ailleurs) : doublons
    const sa = ddSources(a), sb = ddSources(b);
    if (sa && sa === sb) { pairs.push([a, b, 1]); continue; }
    if (ddNorm(a.subject) !== ddNorm(b.subject)) continue;
    const sameTitle = ddNorm(a.title) && ddNorm(a.title) === ddNorm(b.title);
    const overlap = sameTitle ? 1 : ddContain(ddText(a), ddText(b));
    if (sameTitle || overlap >= 0.85) pairs.push([a, b, overlap]);
  }
  return pairs;
}

function mergeCourses2(keep, drop) {
  const tk = ddText(keep), td = ddText(drop), same = ddContain(td, tk);
  if (td.trim() && same < 0.85) {
    // contenus différents (même titre) : on ajoute le texte du cours retiré à la suite
    const add = `<h2>${escH(drop.title || "Suite du cours")}</h2>${drop.html || ""}`;
    keep.html = (keep.html || "") + add;
    keep.raw = ((keep.raw || "") + "\n\n" + (drop.raw || "")).trim();
    if (keep.notion && keep.notion.url) keep.notionAppend = (keep.notionAppend || "") + add;
    if (keep.kit) keep.kitStale = true;  // révisions faites avant l'ajout
  } else if (td.length > tk.length * 1.15) {
    // presque le même texte, mais le cours retiré est plus complet : on garde sa version
    keep.html = drop.html; keep.raw = drop.raw || keep.raw;
    if (keep.kit) keep.kitStale = true;
  }
  if (!keep.kit && drop.kit) { keep.kit = drop.kit; keep.cards = drop.cards || {}; keep.quizBest = drop.quizBest ?? null; }
  else if (keep.kit && drop.kit && JSON.stringify(keep.kit.flashcards) === JSON.stringify(drop.kit.flashcards)) {
    keep.cards = keep.cards || {};
    Object.entries(drop.cards || {}).forEach(([k, v]) => { keep.cards[k] = Math.max(keep.cards[k] || 1, v); });
  }
  const dates = [keep.examDate, drop.examDate].filter(d => d && d >= today()).sort();
  if (dates.length) keep.examDate = dates[0];
  if (!keep.notion && drop.notion) keep.notion = drop.notion;
  if ((drop.createdAt || "") < (keep.createdAt || "9")) keep.createdAt = drop.createdAt;
  keep.mergedFrom = (keep.mergedFrom || []).concat({ id: drop.id, title: drop.title, at: today() });
  saveCourse(keep);
  // copie de sécurité du cours retiré, puis suppression
  Store.put("merged-" + drop.id, Object.assign({}, drop, { kind: "merged-backup", mergedInto: keep.id, at: today() }));
  clearTimeout(timers[drop.id]);
  Store.del(drop.id);
  S.courses = S.courses.filter(x => x !== drop);
  // copie rangée dans le même dossier qu'un cours gardé : ce dossier (et son audio) reste où il est
  const fk = s => String(s || "").normalize("NFC").toLowerCase();
  if (!S.courses.some(c => fk(c.folder) === fk(drop.folder))) { try { trashFolder(drop); } catch (e) {} }
}

function dedupeCourses() {
  let merged = 0, names = [];
  for (let guard = 0; guard < 200; guard++) {
    const p = findDuplicates()[0];
    if (!p) break;
    const [a, b] = p, keep = ddScore(a) >= ddScore(b) ? a : b, drop = keep === a ? b : a;
    names.push(`« ${drop.title || "sans titre"} » → « ${keep.title || "sans titre"} »`);
    mergeCourses2(keep, drop);
    merged++;
  }
  try { localStorage.setItem(DD_KEY, today()); } catch (e) {}
  if (merged) {
    toast(`${merged} cours en double fusionné${merged > 1 ? "s" : ""} : ${names.slice(0, 3).join(" ; ")}${names.length > 3 ? "…" : ""}`, "ok");
    try { notify(`${merged} cours en double fusionné${merged > 1 ? "s" : ""} avant la préparation des fiches.`); } catch (e) {}
    try { rerender(); } catch (e) {}
  }
  return merged;
}

/* avant la rédaction du soir : on fusionne d'abord les doublons, une fois par jour */
const ddOrigAutoRun = autoRun;
autoRun = async function (force) {
  try {
    const st = settings();
    let last = ""; try { last = localStorage.getItem(DD_KEY) || ""; } catch (e) {}
    const time = force || (st.auto && new Date().getHours() >= st.hour);
    if (S.loaded && time && last !== today() && !autoBusy && !aiBusy) dedupeCourses();
  } catch (e) { console.warn("fusion des doublons", e); }
  return ddOrigAutoRun(force);
};

/* diagnostic (lecture seule) : nombre de doublons détectés en ce moment */
window.cmDuplicates = () => findDuplicates().map(([a, b, o]) => `${a.subject} | ${a.title} <-> ${b.title} (${Math.round(o * 100)} %)`);

/* filet de sécurité : vérification chaque minute (au cas où la rédaction du soir démarre par un autre chemin) */
setInterval(() => {
  try {
    const st = settings();
    let last = ""; try { last = localStorage.getItem(DD_KEY) || ""; } catch (e) {}
    const now = new Date(), m = now.getHours() * 60 + now.getMinutes();
    // 10 minutes avant la rédaction du soir, pour que les fiches ne soient faites qu'une fois par cours
    if (S.loaded && st.auto && m >= st.hour * 60 - 10 && last !== today() && !autoBusy && !aiBusy) dedupeCourses();
  } catch (e) {}
}, 60000);
window.cmDedupeNow = dedupeCourses;
