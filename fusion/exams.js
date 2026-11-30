/* Cahier Malin × Notion (version Python) : EXAMENS ET PARTIELS.
   Inséré dans le bloc du script principal au lancement (comme auto-notion.js) : il réutilise S, Store, saveCourse…
   - Un examen réunit plusieurs cours (une ou plusieurs matières) et une date.
   - Chaque cours reçoit la date de l'examen : le planning du soir (21:00–23:00) prépare tout jusqu'au jour J.
   - Révision commune : flashcards mélangées de tous les cours, examen blanc tiré de tous les quiz, fiches réunies.
   Les examens sont enregistrés comme les cours (fichiers dans fusion-db), avec kind: "exam". */

const EX = { list: null, edit: null, tab: "fc", fc: null, qz: null, n: 20 };

function exDays(d) { const a = new Date(today() + "T12:00:00"), b = new Date(d + "T12:00:00"); return Math.round((b - a) / 864e5); }
function exCourses(e) { return (e.courseIds || []).map(id => S.courses.find(c => c.id === id && c.kind === "course")).filter(Boolean); }
function exById(id) { return (EX.list || []).find(e => e.id === id); }
function exDayLabel(d) { const n = exDays(d); return n < 0 ? "passé" : n === 0 ? "aujourd'hui" : n === 1 ? "demain" : "J-" + n; }

async function exLoad() {
  if (EX.list) return;
  try { EX.list = (await Store.all()).filter(x => x && x.kind === "exam"); }
  catch (e) { EX.list = []; }
}
function exSave(e) { e.updatedAt = Date.now(); Store.put(e.id, e); }

/* le planning du soir se cale sur la date d'examen la plus proche de chaque cours */
function exApplyDates(e) {
  let n = 0;
  for (const c of exCourses(e)) {
    if (e.date < today()) continue;
    if (!c.examDate || c.examDate < today() || c.examDate > e.date) { c.examDate = e.date; saveCourse(c); n++; }
  }
  return n;
}

function exStats(e) {
  const cs = exCourses(e), ready = cs.filter(c => c.kit);
  let cards = 0, mastered = 0, best = [];
  ready.forEach(c => {
    const fc = arr(c.kit.flashcards); cards += fc.length;
    mastered += fc.filter((_, i) => ((c.cards || {})[i] || 1) >= 3).length;
    if (c.quizBest != null) best.push(c.quizBest);
  });
  return { n: cs.length, ready: ready.length, cards, mastered, quiz: best.length ? Math.round(best.reduce((a, b) => a + b, 0) / best.length) : null };
}

/* ---------- liste des examens + formulaire ---------- */
function renderExams() {
  const el = $("#v-exam");
  if (!EX.list) { el.innerHTML = '<div class="wrap"><p class="muted">Chargement…</p></div>'; exLoad().then(renderExams); return; }
  const h = location.hash.slice(1);
  if (h.startsWith("examen-")) return renderExam(h.slice(7));
  let out = `<div class="wrap"><div class="row between" style="margin:8px 0"><h2 style="font:800 26px Archivo,sans-serif;margin:0">Examens et partiels</h2>${EX.edit ? "" : '<button class="btn main" data-ex="new">+ Nouvel examen</button>'}</div>
    <p class="small muted" style="margin:0 0 12px">Réunis les cours d'un examen : le planning du soir prépare tout jusqu'au jour J, et tu révises tout ensemble avec des flashcards mélangées et un examen blanc.</p>`;
  if (EX.edit) out += exForm();
  const list = EX.list.slice().sort((a, b) => (a.date < today()) - (b.date < today()) || a.date.localeCompare(b.date));
  if (!list.length && !EX.edit) out += `<div class="empty"><h2>Aucun examen pour l'instant</h2><p class="muted">Crée ton premier partiel : choisis sa date et les cours à réviser.</p><div class="row"><button class="btn main" data-ex="new">Créer un examen</button></div></div>`;
  out += `<div class="clist">${list.map(e => {
    const st = exStats(e), past = e.date < today();
    return `<div class="panel" style="margin:0;${past ? "opacity:.6" : ""}"><div class="row between"><h3 style="margin:0">${escH(e.title)}</h3><span class="pill ${!past && exDays(e.date) <= 3 ? "warn" : ""}">${escH(niceDate(e.date))} · ${exDayLabel(e.date)}</span></div>
      <p class="small muted" style="margin:8px 0">${st.n} cours · révisions prêtes pour ${st.ready}/${st.n} · ${st.mastered}/${st.cards} cartes maîtrisées${st.quiz != null ? " · quiz " + st.quiz + " %" : ""}${e.best != null ? " · examen blanc " + e.best + " %" : ""}</p>
      <div class="row"><a class="btn main" href="#examen-${escH(e.id)}">Réviser</a><button class="btn" data-ex="edit" data-id="${escH(e.id)}">Modifier</button><button class="btn danger" data-ex="del" data-id="${escH(e.id)}">Supprimer</button></div></div>`;
  }).join("")}</div></div>`;
  el.innerHTML = out;
}

function exForm() {
  const e = EX.edit, sel = new Set(e.courseIds || []);
  const g = {};
  S.courses.filter(c => c.kind === "course").forEach(c => (g[c.subject || "Divers"] = g[c.subject || "Divers"] || []).push(c));
  const subs = Object.keys(g).sort((a, b) => a.localeCompare(b, "fr"));
  return `<div class="panel"><h3 style="margin-top:0">${e.id ? "Modifier l'examen" : "Nouvel examen"}</h3>
    <div class="set-row"><label class="lab" for="exT">Nom</label><input id="exT" value="${escH(e.title || "")}" placeholder="ex. Partiel de CEJM, Examen blanc BTS…" style="flex:1;min-width:0"></div>
    <div class="set-row"><label class="lab" for="exD">Date</label><input type="date" id="exD" value="${escH(e.date || "")}" min="${today()}"></div>
    <p class="lab" style="margin:12px 0 6px">Cours à réviser <span class="small muted">(${sel.size} choisi${sel.size > 1 ? "s" : ""})</span></p>
    <div style="display:grid;gap:10px;max-height:420px;overflow:auto">${subs.map(s => {
      const all = g[s].every(c => sel.has(c.id)), some = g[s].some(c => sel.has(c.id));
      return `<div class="nfi" style="cursor:default;flex-direction:column;gap:6px;background:var(--panel)">
        <label class="row" style="gap:10px"><input type="checkbox" data-exsub="${escH(s)}" ${all ? "checked" : ""} ${!all && some ? 'data-mixed="1"' : ""}><b>${escH(s)}</b> <span class="small muted">toute la matière · ${g[s].length} cours</span></label>
        <div style="display:grid;gap:4px;padding-left:30px">${g[s].map(c => `<label class="row" style="gap:8px"><input type="checkbox" data-exc="${escH(c.id)}" ${sel.has(c.id) ? "checked" : ""}><span>${escH(c.title || "Cours sans titre")} <span class="small muted">· ${c.kit ? "révisions prêtes" : "révisions à préparer"}</span></span></label>`).join("")}</div></div>`;
    }).join("")}</div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" data-ex="cancel">Annuler</button><button class="btn main" data-ex="save">Enregistrer l'examen</button></div></div>`;
}

/* ---------- révision d'un examen ---------- */
function renderExam(id) {
  const el = $("#v-exam"), e = exById(id);
  if (!e) { el.innerHTML = '<div class="wrap"><div class="empty"><h2>Examen introuvable</h2><div class="row"><a class="btn" href="#examens">Retour aux examens</a></div></div></div>'; return; }
  const cs = exCourses(e), st = exStats(e), missing = cs.filter(c => !c.kit);
  let out = `<div class="wrap"><a class="btn ghost" href="#examens">← Examens</a>
    <div class="head"><span class="label">${escH(niceDate(e.date))} · ${exDayLabel(e.date)}</span><h1>${escH(e.title)}</h1>
    <p class="small muted" style="margin:0">${cs.length} cours · ${st.mastered}/${st.cards} cartes maîtrisées${st.quiz != null ? " · quiz moyen " + st.quiz + " %" : ""}${e.best != null ? " · meilleur examen blanc " + e.best + " %" : ""}</p></div>`;
  if (missing.length) out += `<p class="note warn">${missing.length} cours n'ont pas encore leurs révisions : ${missing.map(c => escH(c.title || "cours")).join(", ")}. Elles se préparent automatiquement à partir de 18:00, ou maintenant : <button class="btn" data-ex="kits" data-id="${escH(e.id)}">Préparer maintenant</button></p>`;
  const tabs = [["fc", "Flashcards mélangées"], ["qz", "Examen blanc"], ["fiches", "Toutes les fiches"], ["cours", "Les cours"]];
  out += `<div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" aria-selected="${EX.tab === k}" class="${EX.tab === k ? "on" : ""}" data-extab="${k}">${l}</button>`).join("")}</div>`;
  if (EX.tab === "fc") out += exFcView(e);
  else if (EX.tab === "qz") out += exQuizView(e);
  else if (EX.tab === "fiches") out += exFiches(e);
  else out += `<div class="clist">${cs.map(c => `<a class="card" href="#cours-${escH(c.id)}" style="text-decoration:none;color:inherit"><span class="small muted">${escH(c.subject || "")}</span><strong>${escH(c.title || "Cours sans titre")}</strong><span class="pills">${coursePills(c)}</span></a>`).join("")}</div>`;
  el.innerHTML = out + "</div>";
}

/* flashcards de tous les cours, les moins sues d'abord */
function exFcStart(e) {
  const pool = [];
  exCourses(e).forEach(c => arr(c.kit && c.kit.flashcards).forEach((card, idx) => pool.push({ cid: c.id, idx, box: ((c.cards || {})[idx] || 1) })));
  EX.fc = { id: e.id, order: shuffle(pool).sort((a, b) => a.box - b.box).slice(0, 40), i: 0, ok: 0, flip: false };
}
function exFcView(e) {
  if (!EX.fc || EX.fc.id !== e.id) exFcStart(e);
  const F = EX.fc, total = F.order.length;
  if (!total) return '<div class="empty"><h2>Pas encore de flashcards</h2><p class="muted">Prépare les révisions des cours de cet examen.</p></div>';
  if (F.i >= total) return `<div class="panel" style="text-align:center"><span class="label">Série terminée</span><div class="score">${F.ok}/${total}</div><p>Les cartes ratées reviendront en premier à la prochaine série.</p><div class="row" style="justify-content:center"><button class="btn main" data-ex="fcagain">Nouvelle série</button><button class="btn" data-extab="qz">Passer à l'examen blanc</button></div></div>`;
  const it = F.order[F.i], c = S.courses.find(x => x.id === it.cid), card = c && arr(c.kit && c.kit.flashcards)[it.idx];
  if (!card) { F.i++; return exFcView(e); }
  const box = (c.cards || {})[it.idx] || 1;
  return `<div class="fc"><div class="row between" style="width:100%"><span class="small muted">Carte ${F.i + 1}/${total} · <b>${escH(c.subject || "")}</b> · ${escH(c.title || "")}</span><span class="boxes">${[1, 2, 3].map(b => `<span class="${box >= b ? "on" : ""}">${["À revoir", "En cours", "Maîtrisée"][b - 1]}</span>`).join("")}</span></div>
    <div class="bar"><i style="width:${(F.i / total * 100).toFixed(1)}%"></i></div>
    <button class="flip${F.flip ? " back" : ""}" data-ex="flip" aria-label="Retourner la carte"><span class="label">${F.flip ? "Réponse" : "Question"}</span><div>${fmt(F.flip ? card.r : card.q)}</div>${F.flip ? "" : '<span class="small muted">Réponds dans ta tête, puis touche la carte</span>'}</button>
    <div class="row" ${F.flip ? "" : "hidden"}><button class="btn" data-ex="fc0">À revoir</button><button class="btn main" data-ex="fc1">Je savais</button></div></div>`;
}

/* examen blanc : questions tirées au hasard dans les quiz de tous les cours */
function exQzStart(e) {
  const pool = [];
  exCourses(e).forEach(c => arr(c.kit && c.kit.quiz).forEach((q, idx) => pool.push({ cid: c.id, idx })));
  EX.qz = { id: e.id, order: shuffle(pool).slice(0, EX.n), i: 0, score: 0, pick: null, miss: {}, started: false };
}
function exQuizView(e) {
  if (!EX.qz || EX.qz.id !== e.id) exQzStart(e);
  const Q = EX.qz, total = Q.order.length;
  if (!total) return '<div class="empty"><h2>Pas encore de quiz</h2><p class="muted">Prépare les révisions des cours de cet examen.</p></div>';
  if (!Q.started) return `<div class="panel" style="text-align:center"><span class="label">Examen blanc</span><h2 style="margin:6px 0">Des questions de tous tes cours, mélangées</h2>
    <div class="row" style="justify-content:center;margin:10px 0"><label class="lab" for="exN">Nombre de questions</label><select id="exN">${[10, 20, 30, 50].map(n => `<option ${EX.n === n ? "selected" : ""}>${n}</option>`).join("")}</select></div>
    <button class="btn main" data-ex="qzgo">Commencer</button></div>`;
  if (Q.i >= total) {
    const pct = Math.round(Q.score / total * 100);
    if (e.best == null || pct > e.best) { e.best = pct; exSave(e); }
    const weak = Object.entries(Q.miss).sort((a, b) => b[1] - a[1]).map(([cid, n]) => { const c = S.courses.find(x => x.id === cid); return c ? `<li><a href="#cours-${escH(cid)}">${escH(c.title || "cours")}</a> <span class="small muted">(${escH(c.subject || "")}) · ${n} erreur${n > 1 ? "s" : ""}</span></li>` : ""; }).join("");
    return `<div class="panel" style="text-align:center"><span class="label">Résultat</span><div class="score">${pct} %</div><p>${pct >= 80 ? "Excellent, tu es prêt." : pct >= 50 ? "Bonne base : retravaille les cours ci-dessous." : "Reprends les fiches des cours ci-dessous, puis retente."} Meilleur score : ${e.best} %.</p>
      ${weak ? `<div style="text-align:left"><h3>À retravailler en priorité</h3><ul>${weak}</ul></div>` : ""}
      <div class="row" style="justify-content:center"><button class="btn main" data-ex="qzagain">Nouvel examen blanc</button><button class="btn" data-extab="fc">Flashcards</button></div></div>`;
  }
  const it = Q.order[Q.i], c = S.courses.find(x => x.id === it.cid), q = c && arr(c.kit && c.kit.quiz)[it.idx];
  if (!q) { Q.i++; return exQuizView(e); }
  const good = Number(q.bonne);
  return `<div class="row between"><span class="small muted">Question ${Q.i + 1}/${total} · score ${Q.score} · <b>${escH(c.subject || "")}</b> · ${escH(c.title || "")}</span></div>
    <div class="bar" style="margin-top:8px"><i style="width:${(Q.i / total * 100).toFixed(1)}%"></i></div>
    <h2 style="font:700 21px/1.3 Archivo,sans-serif;margin:16px 0 4px">${fmt(q.question)}</h2>
    <div class="choices">${arr(q.choix).map((ch, i) => { let cls = ""; if (Q.pick != null) { if (i === good) cls = "good"; else if (i === Q.pick) cls = "bad"; } return `<button class="choice ${cls}" data-expick="${i}" ${Q.pick != null ? 'aria-disabled="true"' : ""}><b>${"ABCD"[i]}</b><span>${fmt(ch)}</span></button>`; }).join("")}</div>
    ${Q.pick != null ? `<div class="panel"><p style="margin:0"><b>${Q.pick === good ? "Bonne réponse." : "Pas tout à fait."}</b> ${fmt(q.explication || "")}</p></div><div class="row"><button class="btn main" data-ex="qznext">Question suivante</button></div>` : ""}`;
}

function exFiches(e) {
  const cs = exCourses(e).filter(c => c.kit && arr(c.kit.fiches).length);
  if (!cs.length) return '<div class="empty"><h2>Pas encore de fiches</h2><p class="muted">Prépare les révisions des cours de cet examen.</p></div>';
  return cs.map(c => `<div class="panel"><span class="label">${escH(c.subject || "")}</span><h3>${escH(c.title || "")}</h3>${arr(c.kit.fiches).map(f => `<div style="margin:10px 0"><b>${fmt(f.titre)}</b><ul>${arr(f.essentiel).map(x => `<li>${fmt(x)}</li>`).join("")}</ul>${f.astuce ? `<div class="astuce">${fmt(f.astuce)}</div>` : ""}</div>`).join("")}</div>`).join("");
}

/* préparer tout de suite les révisions qui manquent (une par une, avec l'IA choisie dans Réglages) */
async function exMakeKits(e) {
  if (aiBusy || EX.making) { toast("L'IA est déjà occupée, réessaie dans un moment.", "err"); return; }
  EX.making = true;
  const todo = exCourses(e).filter(c => !c.kit);
  let ok = 0;
  for (let i = 0; i < todo.length; i++) {
    setAuto(`Révisions de l'examen : ${todo[i].title || "cours"} (${i + 1}/${todo.length})`);
    try { if (await generateKit(todo[i], true)) ok++; } catch (err) {}
  }
  setAuto(""); EX.making = false; EX.fc = null; EX.qz = null;
  toast(`${ok}/${todo.length} révisions préparées.`, ok === todo.length ? "ok" : "err");
  rerender();
}

/* ---------- événements ---------- */
document.addEventListener("click", ev => {
  const t = ev.target.closest("[data-ex],[data-extab],[data-expick]");
  if (!t || !t.closest("#v-exam")) return;
  const a = t.dataset.ex, h = location.hash.slice(1), cur = h.startsWith("examen-") ? exById(h.slice(7)) : null;
  if (t.dataset.extab) { EX.tab = t.dataset.extab; renderExams(); return; }
  if (t.dataset.expick != null && cur && EX.qz && EX.qz.pick == null) {
    const it = EX.qz.order[EX.qz.i], c = S.courses.find(x => x.id === it.cid), q = arr(c.kit.quiz)[it.idx];
    EX.qz.pick = +t.dataset.expick;
    if (EX.qz.pick === Number(q.bonne)) { EX.qz.score++; addXp(10); } else EX.qz.miss[it.cid] = (EX.qz.miss[it.cid] || 0) + 1;
    renderExams(); return;
  }
  if (a === "new") { EX.edit = { title: "", date: "", courseIds: [] }; renderExams(); }
  else if (a === "edit") { const e = exById(t.dataset.id); EX.edit = { ...e, courseIds: (e.courseIds || []).slice() }; renderExams(); }
  else if (a === "cancel") { EX.edit = null; renderExams(); }
  else if (a === "save") {
    const E = EX.edit, title = $("#exT").value.trim(), date = $("#exD").value;
    if (!title) { toast("Donne un nom à l'examen.", "err"); return; }
    if (!date) { toast("Choisis la date de l'examen.", "err"); return; }
    if (!E.courseIds.length) { toast("Choisis au moins un cours.", "err"); return; }
    const e = E.id ? Object.assign(exById(E.id), { title, date, courseIds: E.courseIds }) : { id: "e-" + Date.now().toString(36), kind: "exam", title, date, courseIds: E.courseIds, createdAt: today() };
    if (!E.id) EX.list.push(e);
    exSave(e);
    const moved = exApplyDates(e), missing = exCourses(e).filter(c => !c.kit).length;
    EX.edit = null;
    toast(`Examen enregistré : ${e.courseIds.length} cours, planning du soir mis à jour${moved ? " (" + moved + " cours)" : ""}.${missing ? " " + missing + " cours sans révisions : prêtes à partir de 18:00." : ""}`, "ok");
    renderExams();
  }
  else if (a === "del") {
    if (!t.dataset.armed) { t.dataset.armed = "1"; t.textContent = "Confirmer la suppression"; setTimeout(() => { if (t.isConnected) { delete t.dataset.armed; t.textContent = "Supprimer"; } }, 4000); return; }
    EX.list = EX.list.filter(x => x.id !== t.dataset.id); Store.del(t.dataset.id); toast("Examen supprimé. Tes cours ne sont pas touchés.", ""); renderExams();
  }
  else if (a === "kits" && cur) exMakeKits(cur);
  else if (a === "flip") { EX.fc.flip = !EX.fc.flip; renderExams(); }
  else if ((a === "fc0" || a === "fc1") && EX.fc) {
    const it = EX.fc.order[EX.fc.i], c = S.courses.find(x => x.id === it.cid); c.cards = c.cards || {};
    if (a === "fc1") { c.cards[it.idx] = Math.min(3, (c.cards[it.idx] || 1) + 1); EX.fc.ok++; addXp(5); } else c.cards[it.idx] = 1;
    saveCourse(c, true); EX.fc.i++; EX.fc.flip = false; renderExams();
  }
  else if (a === "fcagain") { EX.fc = null; renderExams(); }
  else if (a === "qzgo") { EX.n = +($("#exN") || {}).value || 20; exQzStart(cur); EX.qz.started = true; renderExams(); }
  else if (a === "qznext") { EX.qz.i++; EX.qz.pick = null; renderExams(); }
  else if (a === "qzagain") { EX.qz = null; renderExams(); }
});
document.addEventListener("change", ev => {
  const t = ev.target;
  if (!t.closest || !t.closest("#v-exam") || !EX.edit) return;
  const sel = new Set(EX.edit.courseIds);
  if (t.dataset.exc) { t.checked ? sel.add(t.dataset.exc) : sel.delete(t.dataset.exc); }
  else if (t.dataset.exsub) { S.courses.filter(c => c.kind === "course" && (c.subject || "Divers") === t.dataset.exsub).forEach(c => t.checked ? sel.add(c.id) : sel.delete(c.id)); }
  else return;
  EX.edit.title = $("#exT").value; EX.edit.date = $("#exD").value; EX.edit.courseIds = [...sel];
  renderExams();
});

/* l'onglet Examens n'apparaît que dans l'appli Python (cette page y est insérée) */
(function () { const n = document.getElementById("navExams"); if (n) n.hidden = false; })();
