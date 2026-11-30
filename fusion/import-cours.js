/* Cahier Malin × Notion (version Python) : importer des cours écrits ailleurs (OneNote, Word, PDF, texte).
   Inséré dans le bloc du script principal au lancement (comme auto-notion.js) : il réutilise S, saveCourse, targets…
   Les cours importés suivent le circuit normal : fiches et quiz à 18:00, envoi dans Notion à 23:00. */
(function () {
  "use strict";
  const dlg = document.createElement("dialog");
  dlg.id = "dImport";
  document.body.appendChild(dlg);
  const IMP = { list: [], sel: {}, errors: [] };

  function subjectsKnown() {
    const names = new Set();
    targets.forEach(t => names.add(t.name));
    S.courses.forEach(c => { if (c.subject) names.add(c.subject); });
    return [...names].sort((a, b) => a.localeCompare(b, "fr"));
  }

  function render() {
    const n = IMP.list.filter((_, i) => IMP.sel[i]).length;
    dlg.innerHTML = `<h3 style="margin-top:0">Importer des cours</h3>
      <p class="small muted" style="margin:0 0 10px">${IMP.list.length} cours trouvé${IMP.list.length > 1 ? "s" : ""}. Décoche ceux que tu ne veux pas.</p>
      ${IMP.errors.length ? `<p class="note warn small">${IMP.errors.map(escH).join("<br>")}</p>` : ""}
      <div class="nfl">${IMP.list.map((c, i) => `<label class="nfi"><input type="checkbox" data-imp="${i}" ${IMP.sel[i] ? "checked" : ""}><span><b>${escH(c.title)}</b><br><span class="small muted">${escH(c.date)} · ${c.words.toLocaleString("fr-FR")} mots · ${escH(c.source)}</span></span></label>`).join("")}</div>
      <div class="set-row" style="margin-top:12px"><label class="lab" for="impSub">Matière</label>
        <input id="impSub" list="impSubs" placeholder="ex. Réseaux, Maths…" value="${escH(IMP.subject || "")}" autocomplete="off">
        <datalist id="impSubs">${subjectsKnown().map(s => `<option value="${escH(s)}">`).join("")}</datalist></div>
      <div style="margin-top:10px;display:grid;gap:6px">
        <label class="chk"><input type="radio" name="impMode" value="keep" ${IMP.mode !== "ai" ? "checked" : ""}> Garder mes cours tels quels (l'IA prépare seulement fiches, flashcards et quiz)</label>
        <label class="chk"><input type="radio" name="impMode" value="ai" ${IMP.mode === "ai" ? "checked" : ""}> L'IA remet aussi mes cours au propre (résumé, à retenir, parties)</label>
      </div>
      <p class="small muted" style="margin:10px 0 0">Les révisions se préparent automatiquement à partir de 18:00 et les cours partent dans Notion à 23:00.</p>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" data-impx="no">Annuler</button><button class="btn main" data-impx="ok" ${n ? "" : "disabled"}>Importer ${n} cours</button></div>`;
  }

  async function pick() {
    let r;
    try { r = await window.pywebview.api.import_pick(); }
    catch (e) { toast("Import impossible : " + ((e && e.message) || e), "err"); return; }
    if (!r) return;  // fenêtre de choix fermée
    IMP.list = r.courses || []; IMP.errors = r.errors || []; IMP.sel = {};
    IMP.list.forEach((_, i) => { IMP.sel[i] = true; });
    if (!IMP.list.length) { toast(IMP.errors[0] || "Aucun cours trouvé dans ces fichiers.", "err"); return; }
    render();
    dlg.showModal();
  }

  function doImport() {
    const subject = (dlg.querySelector("#impSub").value || "").trim();
    if (!subject) { toast("Choisis la matière de ces cours.", "err"); dlg.querySelector("#impSub").focus(); return; }
    const mode = (dlg.querySelector('input[name="impMode"]:checked') || {}).value || "keep";
    const t = targets.find(x => x.name.trim().toLowerCase() === subject.toLowerCase());
    let n = 0;
    IMP.list.forEach((c, i) => {
      if (!IMP.sel[i]) return;
      const course = {
        id: newId(), kind: "course", title: c.title, subject, subjectId: t ? t.id : "new",
        createdAt: c.date || today(), status: mode === "ai" ? "draft" : "ready", html: c.html, raw: c.text,
        updatedAt: Date.now(), imported: { from: c.source, at: today() },
      };
      S.courses.push(course);
      saveCourse(course);
      n++;
    });
    IMP.subject = subject; IMP.mode = mode;
    dlg.close();
    toast(n + " cours importé" + (n > 1 ? "s" : "") + " dans « " + subject + " ». Révisions à 18:00, Notion à 23:00.", "ok");
    rerender();
  }

  dlg.addEventListener("change", e => {
    const t = e.target;
    if (t.dataset.imp !== undefined) { IMP.sel[t.dataset.imp] = t.checked; IMP.subject = dlg.querySelector("#impSub").value; IMP.mode = (dlg.querySelector('input[name="impMode"]:checked') || {}).value; render(); }
  });
  dlg.addEventListener("click", e => {
    const b = e.target.closest("[data-impx]"); if (!b) return;
    if (b.dataset.impx === "ok") doImport(); else dlg.close();
  });
  document.addEventListener("click", e => {
    if (!e.target.closest("[data-import]")) return;
    e.preventDefault();
    pick();
  });
})();
