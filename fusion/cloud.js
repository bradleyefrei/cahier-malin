/* Cahier Malin (version Python) : COMPTE EN LIGNE, pour retrouver ses cours sur le téléphone.
   Inséré dans le bloc du script principal (après mobile/cloud-core.js) : il voit S, Store, dev, R, D…
   Toutes les minutes, si le compte est connecté :
   - les cours modifiés sur l'ordi partent sur le compte (et les cours supprimés y sont effacés) ;
   - les cours modifiés sur le téléphone arrivent ici (le plus récent gagne) et sont rangés dans Mes cours ;
   - les enregistrements faits au téléphone sont téléchargés dans le dossier du cours, transcrits par Whisper,
     puis rédigés par l'IA (fiches et quiz) : le résultat repart sur le téléphone ;
   - les points et la série de jours sont mis en commun.
   Réglages > « Compte en ligne ». Rien ne part tant qu'on n'est pas connecté. */

const CLOUD_DEFAULT = { url: "https://dmhvzdmqruxqmrjqbrnw.supabase.co", key: "sb_publishable_ky2S4M4hh_F1NR-7MNsOsw_TbTzeell" };   // adresse et clé publique du projet Supabase (remplies une fois le projet créé)
const CL = CloudCore({ get: () => ls.get("cmn-cloud"), set: v => ls.set("cmn-cloud", v) });
if (!CL.st.url && CLOUD_DEFAULT.url) { CL.st.url = CLOUD_DEFAULT.url; CL.st.key = CLOUD_DEFAULT.key; CL.save(); }
const CLS = { busy: false, last: 0, err: "", files: {}, msg: "" };

// cours supprimé sur l'ordi (à la main ou fusion de doublons) : effacé aussi du compte
const storeDelLocal = Store.del.bind(Store);
Store.del = function (id) {
  if (CL.loggedIn() && /^c[-_]/.test(String(id))) { CL.st.gone.push({ id, at: Date.now() }); CL.save(); }
  return storeDelLocal(id);
};

function cloudData(c) { const d = JSON.parse(JSON.stringify(c)); delete d.id; return d; }

async function cloudPush() {
  const rows = [];
  for (const g of CL.st.gone) rows.push({ id: g.id, data: {}, deleted: true, updated_at: g.at });
  for (const c of S.courses) {
    if (!c || c.kind !== "course" || !c.id) continue;
    if (typeof editing !== "undefined" && c === editing && viewOf() === "ecrire") continue;   // en cours d'écriture : à la fin
    if ((c.updatedAt || 0) > (CL.st.pushed[c.id] || 0)) rows.push({ id: c.id, data: cloudData(c), updated_at: c.updatedAt || Date.now(), _c: c });
  }
  if (!rows.length) return 0;
  await CL.push(rows);
  for (const r of rows) if (r._c) CL.st.pushed[r.id] = r.updated_at;
  CL.st.gone = [];
  CL.save();
  return rows.length;
}

async function cloudPull() {
  const { rows, mark } = await CL.pull();
  let n = 0;
  for (const row of rows) {
    const ts = Date.parse(row.updated_at) || 0;
    const local = S.courses.find(c => c.id === row.id);
    if (row.deleted) {
      if (local && (local.updatedAt || 0) <= ts + 1000 && !(R.course === local && (R.on || R.finishing))) {
        S.courses = S.courses.filter(c => c !== local);
        storeDelLocal(local.id);
        try { await trashFolder(local); } catch (e) {}
        if (S.current === local.id) S.current = null;
        n++;
      }
      continue;
    }
    const data = Object.assign({}, row.data || {});
    const keepLocal = local && ((local.updatedAt || 0) >= ts - 500 || (R.course === local && (R.on || R.finishing)));
    if (keepLocal) {   // l'ordi a plus récent (ou enregistre ce cours) : il garde sa version, avec les progrès faits au téléphone
      if (cloudMergeProgress(local, data)) { local.updatedAt = Date.now(); Store.put(local.id, local); n++; }
      continue;
    }
    const mine = local && cloudMergeProgress(data, local);   // et inversement : les progrès faits ici restent
    if (local) {
      const folder = local.folder;
      for (const k of Object.keys(local)) if (!(k in data) && k !== "id" && k !== "folder") delete local[k];
      Object.assign(local, data, { id: row.id, folder, updatedAt: mine ? Date.now() : ts });
      Store.put(local.id, local);
      CL.st.pushed[local.id] = ts;   // si mine : plus récent que ts, donc renvoyé juste après
      queueExport(local);
    } else {
      delete data.folder;   // nouveau cours (fait au téléphone) : son dossier est créé ici
      const c = Object.assign(data, { id: row.id, updatedAt: ts });
      if (!c.kind) c.kind = "course";
      S.courses.push(c);
      Store.put(c.id, c);
      CL.st.pushed[c.id] = ts;
      queueExport(c);
    }
    n++;
  }
  CL.pulled(mark);
  if (n) { try { rerender(); } catch (e) {} }
  return n;
}

async function cloudProfile() {
  const p = S.profile, remote = await CL.getProfile().catch(() => null);
  const m = cloudMergeProfile(p, remote);
  if (m.changed) saveProfile();
  const level = settings().level || "";
  if (m.push || !remote || (remote.level || "") !== level)
    await CL.putProfile({ level, settings: { xp: p.xp || 0, streak: p.streak || 0, lastDay: p.lastDay || null } });
}

/* ---------- enregistrements faits au téléphone : téléchargés, transcrits, rédigés ---------- */
async function cloudRecordings() {
  if (!D.full || !dev.root || D.state !== "ready" || R.on || R.finishing) return;
  if (Object.keys(CLS.files).length) return;   // un à la fois
  const rows = (await CL.recordings("uploaded")) || [];
  for (const row of rows) {
    const c = S.courses.find(x => x.id === row.course_id);
    if (!c) continue;   // le cours n'est pas encore arrivé : à la minute suivante
    await CL.patchRecording(row.id, { status: "processing", error: null });
    let dir;
    try { dir = await courseFolder(c); } catch (e) { await CL.patchRecording(row.id, { status: "error", error: "dossier du cours impossible" }); continue; }
    const ext = (String(row.path).match(/\.([a-z0-9]{2,5})$/i) || [, "m4a"])[1];
    const r = await window.pywebview.api.cloud_download(CL.st.url, CL.st.key, await CL.token(), row.path, dir, "enregistrement téléphone." + ext);
    if (!r || r.error) { await CL.patchRecording(row.id, { status: "uploaded", error: (r && r.error) || "téléchargement impossible" }); continue; }
    CLS.files[row.id] = { row, c, path: r.path, done: 0, parts: [] };
    toast("📱 Enregistrement du téléphone reçu (« " + (c.title || c.subject || "cours") + " ») : transcription en cours…", "ok");
    send({ cmd: "transcribe_file", job: row.id, path: r.path, lang: recLang(c), hint: recHint(c) });
    return;
  }
}
// les réponses du moteur pour ces fichiers passent ici, le reste continue comme avant
const onEngBase = onEng;
onEng = function (m) {
  if (m && (m.ev === "file_progress" || m.ev === "file_done")) { cloudFileEvent(m); return; }
  onEngBase(m);
  if (m && m.ev === "hello" && dev.light) send({ cmd: "ai_model", model: LIGHT_AI });
};
async function cloudFileEvent(m) {
  const j = CLS.files[m.job];
  if (!j) return;
  if (m.ev === "file_progress") { j.done = m.done; if (m.text) j.parts.push(m.text); CLS.msg = "Transcription de l'enregistrement du téléphone : " + Math.round(m.done * 100) + " %"; renderCloudLine(); return; }
  delete CLS.files[m.job];
  CLS.msg = "";
  const c = j.c;
  if (m.error) {
    toast("Enregistrement du téléphone non transcrit : " + m.error, "err");
    try { await CL.patchRecording(j.row.id, { status: "error", error: m.error }); } catch (e) {}
    return;
  }
  const text = (m.text || j.parts.join(" ")).trim();
  if (text) {
    c.html = (c.html || "") + '<p data-rec="phone">' + escH(text) + "</p>";
    try { await D.desk.fs.appendFile(j.path.replace(/[\\/][^\\/]+$/, "") + "/transcription.txt", text + "\n", "utf8"); } catch (e) {}
  }
  c.minutes = (c.minutes || 0) + (m.minutes || 0);
  c.audio = true;
  if (c.status !== "ready") c.status = "draft";
  await saveCourse(c);
  try {
    await CL.patchRecording(j.row.id, { status: "done", minutes: m.minutes || null });
    await CL.removeFile(j.row.path);   // l'audio est maintenant sur le PC : on libère la place en ligne
  } catch (e) { console.warn("enregistrement en ligne", e); }
  toast("📱 Enregistrement du téléphone transcrit" + (text ? "" : " (aucune parole entendue)") + " : le cours, ses fiches et son quiz vont être préparés.", text ? "ok" : "err");
  try { rerender(); } catch (e) {}
  if (text) setTimeout(() => { try { autoRun(true); } catch (e) {} }, 1500);
}

async function cloudSync(manual) {
  if (CLS.busy || !S.loaded || !CL.loggedIn()) return;
  CLS.busy = true; CLS.err = "";
  if (!CL.st.owner && CL.uid()) { CL.st.owner = CL.uid(); CL.st.ownerEmail = CL.st.email; CL.save(); }   // compte de cet ordinateur
  try {
    await cloudPull();
    await cloudPush();
    await cloudProfile();
    await cloudRecordings();
    CLS.last = Date.now();
    if (manual) toast("Synchronisation terminée ✓", "ok");
  } catch (e) {
    CLS.err = e && e.code === "logged_out" ? "Déconnecté : reconnecte-toi dans Réglages." : (e && e.message) || "synchronisation impossible";
    if (manual) toast(CLS.err, "err");
  } finally { CLS.busy = false; renderCloudLine(); }
}
// au démarrage : un enregistrement resté « en cours » (appli fermée pendant la transcription) est repris
async function cloudResume() {
  if (!CL.loggedIn()) return;
  try { for (const r of (await CL.recordings("processing")) || []) await CL.patchRecording(r.id, { status: "uploaded" }); } catch (e) {}
}
setTimeout(() => { cloudResume().then(() => cloudSync()); }, 12000);
setInterval(() => cloudSync(), 60000);
window.cmCloudSync = () => cloudSync(true);
// diagnostic (tests)
window.cmCloud = {
  login: (u, k, e, p) => { CL.st.url = u; CL.st.key = k; return CL.login(e, p).then(() => "ok", err => "ERR " + err.message); },
  sync: () => cloudSync(true).then(() => CLS.err || "ok"),
  info: () => ({ eng: D.state, model: D.model && D.model.state, logged: CL.loggedIn(), err: CLS.err, last: CLS.last, files: Object.keys(CLS.files), msg: CLS.msg,
    pushed: Object.keys(CL.st.pushed).length, courses: S.courses.filter(c => c && c.kind === "course").length }),
  course: part => { const c = S.courses.find(x => x && x.kind === "course" && ((x.title || "") + " " + x.id).includes(part));
    return c && { id: c.id, title: c.title, subject: c.subject, status: c.status, best: c.best, folder: c.folder, html: plainOf(c.html || "").slice(0, 300), minutes: c.minutes, cards: c.cards }; },
};

/* ---------- Réglages : compte en ligne, niveau, ordinateur peu puissant ---------- */
const LIGHT_AI = "gemma3:1b";
function cloudPanel() {
  const st = settings();
  let h = `<div class="panel" id="cloudPanel"><span class="label">Téléphone et compte en ligne</span><h3>Retrouver tes cours sur ton téléphone</h3>`;
  if (!CL.configured() || !CL.loggedIn()) {
    if (!CLOUD_DEFAULT.url) h += `<div class="set-row"><label class="lab" for="clUrl">Adresse du projet</label><input type="text" id="clUrl" value="${escH(CL.st.url)}" placeholder="https://….supabase.co" spellcheck="false"></div>
      <div class="set-row"><label class="lab" for="clKey">Clé publique (anon)</label><input type="text" id="clKey" value="${escH(CL.st.key)}" spellcheck="false"></div>`;
    h += `<div class="set-row"><label class="lab" for="clMail">E-mail</label><input type="email" id="clMail" value="${escH(CL.st.email)}" autocomplete="username"></div>
      <div class="set-row"><label class="lab" for="clPass">Mot de passe</label><input type="password" id="clPass" autocomplete="current-password"><button class="btn main" data-cloud="login">Se connecter</button></div>
      <p class="small muted">Un compte par personne : tes cours ne sont visibles que par toi. Connecte-toi avec le même compte sur ton téléphone. Mot de passe oublié ? <button class="btn ghost" data-cloud="recover">Recevoir un lien par e-mail</button></p>`;
  } else {
    const wait = S.courses.filter(c => c && c.kind === "course" && (c.updatedAt || 0) > (CL.st.pushed[c.id] || 0)).length;
    h += `<div class="stat">${dotOf(!CLS.err)}Connecté : ${escH(CL.st.email)}</div><p class="small" id="cloudLine">${escH(cloudLineText(wait))}</p>
      <div class="row"><button class="btn" data-cloud="sync" ${CLS.busy ? "disabled" : ""}>Synchroniser maintenant</button><button class="btn ghost" data-cloud="logout">Se déconnecter</button></div>
      <p class="small muted">Les cours, fiches, quiz et progrès suivent entre l'ordi et le téléphone (vérifié chaque minute). Un cours enregistré au téléphone arrive ici : il est transcrit et rédigé par ce PC, puis renvoyé au téléphone.</p>`;
  }
  h += `<div class="set-row" style="margin-top:12px"><label class="lab" for="clLevel">Niveau et filière</label><input type="text" id="clLevel" value="${escH(st.level || "")}" placeholder="BTS SIO, Licence 2 droit, L1 psycho…"><button class="btn" data-cloud="level">Enregistrer</button></div>
    <p class="small muted" style="margin:0">L'IA écrit les cours, fiches et quiz pour ce niveau ; Whisper s'en sert pour mieux reconnaître le vocabulaire.</p>
    <label class="chk" style="margin-top:10px"><input type="checkbox" id="clLight" ${dev.light ? "checked" : ""}> Ordinateur peu puissant : transcription « base » et IA ${LIGHT_AI} (environ 1,5 Go au lieu de 4, fiches un peu moins fines)</label></div>`;
  return h;
}
function cloudLineText(wait) {
  if (CLS.err) return "⚠️ " + CLS.err;
  if (CLS.msg) return CLS.msg;
  if (CLS.busy) return "Synchronisation…";
  const t = CLS.last ? "Dernière synchronisation à " + new Date(CLS.last).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "Première synchronisation dans un instant…";
  return t + (wait ? " · " + wait + " cours à envoyer" : " · tout est à jour");
}
function renderCloudLine() { const el = document.getElementById("cloudLine"); if (el) el.textContent = cloudLineText(0); }
const renderSettingsBase = renderSettings;
renderSettings = function () {
  renderSettingsBase();
  const wrap = document.querySelector("#v-set .wrap");
  if (wrap) { const head = wrap.querySelector(".head"); (head || wrap.firstChild).insertAdjacentHTML(head ? "afterend" : "beforebegin", cloudPanel()); }
};
document.getElementById("v-set").addEventListener("click", async e => {
  const b = e.target.closest("[data-cloud]");
  if (!b) return;
  const a = b.dataset.cloud, val = id => (document.getElementById(id) || {}).value || "";
  try {
    if (a === "login") {
      if (!CLOUD_DEFAULT.url) { CL.st.url = val("clUrl").trim(); CL.st.key = val("clKey").trim(); }
      if (!CL.configured()) { toast("Entre l'adresse du projet et sa clé publique.", "err"); return; }
      b.disabled = true;
      await CL.login(val("clMail"), val("clPass"));
      // un ordinateur = un compte : ses cours ne partent jamais dans le compte de quelqu'un d'autre
      if (CL.st.owner && CL.st.owner !== CL.uid()) {
        CL.logout();
        throw new Error("Cet ordinateur est relié au compte " + (CL.st.ownerEmail || "de quelqu'un d'autre") + " : ses cours ne peuvent pas partir dans un autre compte.");
      }
      CL.st.owner = CL.uid(); CL.st.ownerEmail = CL.st.email; CL.save();
      toast("Connecté ✓ Tes cours partent sur ton compte.", "ok");
      renderSettings();
      cloudSync(true);
    } else if (a === "logout") {
      CL.logout(); renderSettings(); toast("Déconnecté. Tes cours restent sur cet ordinateur.", "ok");
    } else if (a === "sync") {
      await cloudSync(true); renderSettings();
    } else if (a === "recover") {
      if (!CLOUD_DEFAULT.url) { CL.st.url = val("clUrl").trim(); CL.st.key = val("clKey").trim(); }
      await CL.recover(val("clMail")); toast("Lien envoyé : regarde tes e-mails.", "ok");
    } else if (a === "level") {
      S.profile.settings = Object.assign({}, S.profile.settings || {}, { level: val("clLevel").trim() });
      saveProfile(); toast("Niveau enregistré : " + LVL(), "ok");
    }
  } catch (err) { toast((err && err.message) || "Erreur", "err"); b.disabled = false; }
});
document.getElementById("v-set").addEventListener("change", e => {
  if (e.target.id !== "clLight") return;
  dev.light = e.target.checked;
  if (dev.light) { dev.model = "base"; send({ cmd: "ai_model", model: LIGHT_AI }); toast("Mode léger : télécharge le modèle " + LIGHT_AI + " dans « IA de rédaction » s'il manque.", "ok"); }
  else { dev.model = "small"; send({ cmd: "ai_model", model: "gemma3:4b" }); }
  saveDev();
  send({ cmd: "preload", model: dev.model, lang: dev.lang });
  renderSettings();
});
