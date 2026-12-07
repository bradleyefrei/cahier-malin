/* Cahier Malin × Notion (version Python) : envoi automatique vers Notion chaque soir à 23:00.
   Chargé après le script de la page : il réutilise ses fonctions (sendCourse, kitToMd, targets, S…).
   - Chaque cours rédigé et pas encore dans Notion est envoyé dans la page de sa matière (sous-page, avec les révisions).
   - Si les révisions d'un cours déjà envoyé ont été faites ensuite, elles sont ajoutées à sa page Notion.
   - Si l'ordinateur était éteint à 23:00, l'envoi se fait à la prochaine ouverture de l'appli. */
(function () {
  "use strict";
  const HOUR = 23;
  const KEY = "cmn-notion-auto";
  let running = false;

  const todayStr = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const last = () => { try { return localStorage.getItem(KEY) || ""; } catch (e) { return ""; } };
  const setLast = v => { try { localStorage.setItem(KEY, v); } catch (e) {} };
  const pageId = url => { const m = String(url || "").match(/([0-9a-f]{32})(?:[?#]|$)/i); return m ? m[1] : null; };

  function pending() {
    if (typeof S === "undefined" || !S.loaded) return { send: [], kits: [], extra: [] };
    const ready = S.courses.filter(c => c && c.kind === "course" && c.status === "ready");
    return {
      send: ready.filter(c => !(c.notion && c.notion.url)),
      // seulement les cours envoyés AVANT d'avoir leurs révisions (kit === false), jamais en double
      kits: ready.filter(c => c.notion && c.notion.url && c.kit && c.notion.kit === false && pageId(c.notion.url)),
      // notes importées (OneNote…) fusionnées dans un cours déjà dans Notion : à ajouter à sa page
      extra: S.courses.filter(c => c && c.kind === "course" && c.notionAppend && c.notion && pageId(c.notion.url)),
    };
  }

  async function run(reason) {
    const manual = reason === "manuel";
    if (running) { if (manual) toast("Un envoi vers Notion est déjà en cours.", ""); return; }
    if (typeof aiBusy !== "undefined" && aiBusy && !manual) return;
    const p = pending();
    if (!p.send.length && !p.kits.length && !p.extra.length) {
      setLast(todayStr());
      if (manual) toast("Tout est déjà dans Notion." + draftNote(), "ok");
      return;
    }
    running = true;
    let ok = 0, fail = 0, firstErr = "";
    const mcp = await mcpP;
    for (const c of p.send) {
      try {
        // même matière déjà créée dans Notion (par un autre cours) : on l'utilise au lieu d'en créer une deuxième
        if (!c.subjectId || c.subjectId === "new") {
          const t = targets.find(x => x.name.trim().toLowerCase() === String(c.subject || "").trim().toLowerCase());
          if (t) c.subjectId = t.id;
        }
        setAuto("Envoi vers Notion : " + (c.title || "cours"));
        await sendCourse(c, { sub: c.subjectId && c.subjectId !== "new", kit: !!c.kit });
        if (c.notion) { c.notion.kit = !!c.kit; saveCourse(c); }
        ok++;
      } catch (e) { fail++; firstErr = firstErr || notionErr(e); }
    }
    for (const c of p.kits) {
      try {
        setAuto("Ajout des révisions dans Notion : " + (c.title || "cours"));
        await mcp.callTool("Notion", "notion-update-page", { page_id: pageId(c.notion.url), command: "insert_content", position: { type: "end" }, allow_async: false, content: kitToMd(c.kit) });
        c.notion.kit = true; saveCourse(c); ok++;
      } catch (e) { fail++; firstErr = firstErr || notionErr(e); }
    }
    for (const c of p.extra) {
      try {
        setAuto("Ajout des notes importées dans Notion : " + (c.title || "cours"));
        const tmp = document.createElement("div"); tmp.innerHTML = sanitize(c.notionAppend);
        await mcp.callTool("Notion", "notion-update-page", { page_id: pageId(c.notion.url), command: "insert_content", position: { type: "end" }, allow_async: false, content: blocks(tmp) });
        delete c.notionAppend; saveCourse(c); ok++;
      } catch (e) { fail++; firstErr = firstErr || notionErr(e); }
    }
    setAuto("");
    running = false;
    if (!fail) setLast(todayStr());
    const msg = ok ? ok + " envoi" + (ok > 1 ? "s" : "") + " vers Notion terminé" + (ok > 1 ? "s" : "") + "." : "";
    if (msg) { toast(msg + (fail ? " " + fail + " en échec : " + firstErr : "") + (manual ? draftNote() : ""), fail ? "err" : "ok"); notify(msg); }
    else if (fail) toast("Envoi vers Notion impossible : " + firstErr, "err");
    try { rerender(); } catch (e) {}
  }

  function tick() {
    if (typeof S === "undefined" || !S.loaded) return;
    const now = new Date(), p = pending();
    if (!p.send.length && !p.kits.length && !p.extra.length) return;
    const lateCourse = p.send.some(c => (c.createdAt || "") < todayStr());  // un cours d'un jour précédent pas encore envoyé
    if ((now.getHours() >= HOUR && last() !== todayStr()) || lateCourse) run("auto");
  }

  /* cours pas encore rédigés : ils partiront quand l'IA les aura remis au propre */
  function draftNote() {
    const n = (typeof S !== "undefined" && S.loaded) ? S.courses.filter(c => c && c.kind === "course" && c.status !== "ready" && !(c.notion && c.notion.url)).length : 0;
    return n ? ` ${n} cours pas encore rédigé${n > 1 ? "s" : ""} partira${n > 1 ? "ont" : ""} une fois rédigé${n > 1 ? "s" : ""}.` : "";
  }
  /* résumé affiché à côté du bouton « Tout envoyer à Notion » dans Réglages */
  window.cahierNotionPending = () => {
    const p = pending(), n = p.send.length + p.kits.length + p.extra.length;
    return n ? `${p.send.length} cours à envoyer${p.kits.length + p.extra.length ? ", " + (p.kits.length + p.extra.length) + " mise" + (p.kits.length + p.extra.length > 1 ? "s" : "") + " à jour" : ""}.` : "Tout est déjà dans Notion.";
  };
  window.cahierNotionSendNow = () => run("manuel");

  /* « Tout envoyer à Notion » : on vide la page racine (tout part dans la corbeille de Notion),
     puis on renvoie tous les cours rédigés, avec leurs révisions, au propre. */
  async function replaceAll() {
    if (running) { toast("Un envoi vers Notion est déjà en cours.", ""); return; }
    const root = typeof notionRoot === "function" ? notionRoot() : null;
    if (!root) { toast("Choisis d'abord ta page Notion dans Réglages › Mon Notion.", "err"); return; }
    running = true;
    try {
      setAuto("Notion : suppression de l'ancien contenu…");
      const mcp = await mcpP;
      await mcp.callTool("Notion", "cm-clear-page", { page_id: root });
      S.courses.filter(c => c && c.kind === "course").forEach(c => {
        delete c.notion; delete c.notionAppend; c.subjectId = "new"; saveCourse(c);
      });
      targets.splice(0); saveTargets();
    } catch (e) {
      setAuto(""); running = false;
      toast("Impossible de vider Notion : " + notionErr(e), "err");
      return;
    }
    running = false;
    await run("manuel");
  }
  window.cahierNotionReplaceAll = replaceAll;

  let armed = null;
  const LABEL = "📤 Tout envoyer à Notion";
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-notionall]");
    if (!b) return;
    e.preventDefault();
    if (armed !== b) {
      // premier clic : on demande confirmation (5 secondes)
      armed = b; b.textContent = "⚠️ Clique encore : tout ce qui est dans Notion sera remplacé";
      setTimeout(() => { if (armed === b) { armed = null; b.textContent = LABEL; } }, 5000);
      return;
    }
    armed = null;
    b.disabled = true; b.textContent = "Remplacement en cours…";
    replaceAll().finally(() => { b.disabled = false; b.textContent = LABEL; const i = document.getElementById("notionAllInfo"); if (i) i.textContent = window.cahierNotionPending(); });
  });
  setInterval(tick, 60000);
  setTimeout(() => { if ((window.__CM || {}).sendNow) run("demande"); else tick(); }, 20000);
})();
