/* Cahier Malin × Notion (version Python) : rien ne se perd à la fermeture.
   La page enregistre certains changements avec un petit délai (1 à 2 s). Quand on ferme la fenêtre,
   l'appli appelle cmFlush() : tout ce qui est en attente est écrit tout de suite sur le disque.
   Inséré dans le bloc du script principal (comme auto-notion.js) pour voir S, Store, timers, syncEditing. */
function cmFlush() {
  try { if (typeof syncEditing === "function" && editing) syncEditing(); } catch (e) {}
  for (const k of Object.keys(timers)) clearTimeout(timers[k]);
  const jobs = [];
  try { S.courses.forEach(c => { if (c && c.id) jobs.push(Store.put(c.id, c)); }); } catch (e) {}
  try { jobs.push(Store.put("profile", S.profile)); } catch (e) {}
  return Promise.all(jobs).then(() => "ok", () => "partiel");
}
window.cmFlush = cmFlush;
// filet de sécurité si la page se ferme autrement
window.addEventListener("pagehide", () => { try { cmFlush(); } catch (e) {} });
