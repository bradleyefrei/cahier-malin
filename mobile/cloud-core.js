/* Cahier Malin : liaison avec le compte en ligne (Supabase), SANS bibliothèque à télécharger.
   Même fichier pour l'appli téléphone (mobile/) et l'appli ordinateur (injecté dans la page par cahier_malin_notion.py).
   - Chaque personne a son compte : la base ne laisse lire et écrire que ses propres cours (Row Level Security).
   - Un cours = une ligne (tout le cours en JSON). Le plus récent gagne ; « deleted » efface partout.
   - Les appareils demandent « ce qui a changé depuis » avec l'heure du SERVEUR (synced_at). */
function CloudCore(box) {
  // box = { get(): objet sauvegardé, set(objet) } : là où l'appareil garde l'adresse, la session et l'état
  const st = Object.assign({ url: "", key: "", email: "", sess: null, lastPull: "", pushed: {}, gone: [] }, (box && box.get()) || {});
  const save = () => { try { box && box.set(st); } catch (e) {} };
  const base = () => String(st.url || "").replace(/\/+$/, "");

  async function auth(body, grant) {
    const r = await fetch(base() + "/auth/v1/token?grant_type=" + grant, {
      method: "POST", headers: { apikey: st.key, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const m = j.error_description || j.msg || j.message || ("erreur " + r.status);
      const e = new Error(/invalid login/i.test(m) ? "E-mail ou mot de passe incorrect." : m);
      e.status = r.status;
      throw e;
    }
    st.sess = { at: j.access_token, rt: j.refresh_token, exp: Date.now() + (j.expires_in || 3600) * 1000, uid: j.user && j.user.id };
    save();
  }
  async function token(force) {
    if (!st.sess) { const e = new Error("Pas connecté."); e.code = "logged_out"; throw e; }
    if (force || Date.now() > st.sess.exp - 120000) {
      try { await auth({ refresh_token: st.sess.rt }, "refresh_token"); }
      catch (e) {
        if (e.status >= 400 && e.status < 500) { st.sess = null; save(); e.code = "logged_out"; e.message = "Session expirée : reconnecte-toi."; }
        throw e;
      }
    }
    return st.sess.at;
  }
  async function api(path, opt, retried) {
    opt = opt || {};
    const t = await token();
    const r = await fetch(base() + path, Object.assign({}, opt, {
      headers: Object.assign({ apikey: st.key, Authorization: "Bearer " + t, "Content-Type": "application/json" }, opt.headers || {}),
    }));
    if (r.status === 401 && !retried) { await token(true); return api(path, opt, true); }
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      const e = new Error(j.message || j.error || ("erreur " + r.status));
      e.status = r.status;
      throw e;
    }
    const txt = await r.text();
    return txt ? JSON.parse(txt) : null;
  }
  const q = s => encodeURIComponent(s);

  return {
    st, save,
    configured: () => !!(st.url && st.key),
    loggedIn: () => !!(st.url && st.key && st.sess),
    uid: () => st.sess && st.sess.uid,
    token,
    async login(email, password) {
      st.email = String(email || "").trim();
      await auth({ email: st.email, password }, "password");
      st.lastPull = ""; st.pushed = {}; st.gone = []; save();
    },
    logout() { st.sess = null; st.lastPull = ""; st.pushed = {}; st.gone = []; save(); },
    // lien reçu par e-mail (invitation ou mot de passe oublié) : #access_token=…&refresh_token=…&type=invite|recovery
    // renvoie { type } (connecté), { error } (lien expiré…) ou null (pas un lien de connexion)
    async fromLink(hash) {
      const p = new URLSearchParams(String(hash || "").replace(/^#/, ""));
      if (p.get("error") || p.get("error_description")) {
        const d = p.get("error_description") || p.get("error");
        return { error: /expired|invalid/i.test(d + p.get("error_code")) ? "Ce lien a expiré ou a déjà servi. Touche « Mot de passe oublié ? » pour en recevoir un nouveau." : d.replace(/\+/g, " ") };
      }
      if (!p.get("access_token")) return null;
      const at = p.get("access_token");
      const r = await fetch(base() + "/auth/v1/user", { headers: { apikey: st.key, Authorization: "Bearer " + at } });
      const u = await r.json().catch(() => ({}));
      if (!r.ok || !u.id) return { error: "Ce lien ne marche plus. Touche « Mot de passe oublié ? » pour en recevoir un nouveau." };
      if (st.sess && st.sess.uid !== u.id) { st.lastPull = ""; st.pushed = {}; st.gone = []; }   // autre compte que celui d'avant
      st.sess = { at, rt: p.get("refresh_token"), exp: Date.now() + (+p.get("expires_in") || 3600) * 1000, uid: u.id };
      st.email = u.email || st.email;
      save();
      return { type: p.get("type") || "magiclink" };
    },
    async setPassword(password) {
      await api("/auth/v1/user", { method: "PUT", body: JSON.stringify({ password }) });
    },
    async recover(email) {
      const r = await fetch(base() + "/auth/v1/recover", {
        method: "POST", headers: { apikey: st.key, "Content-Type": "application/json" }, body: JSON.stringify({ email }),
      });
      if (!r.ok) throw new Error("Envoi impossible (" + r.status + ").");
    },
    // ---- cours ----
    async push(rows) {
      // rows : [{ id, data, deleted, updated_at (ms) }]
      for (let i = 0; i < rows.length; i += 20) {
        const part = rows.slice(i, i + 20).map(r => ({
          user_id: st.sess.uid, id: r.id, data: r.data || {}, deleted: !!r.deleted, updated_at: new Date(r.updated_at || Date.now()).toISOString(),
        }));
        await api("/rest/v1/courses?on_conflict=user_id,id", {
          method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(part),
        });
      }
    },
    async pull() {
      // tout ce qui a changé depuis la dernière fois ; l'appelant applique puis appelle done(mark)
      const out = [];
      let since = st.lastPull || "1970-01-01T00:00:00Z";
      for (;;) {
        const rows = await api("/rest/v1/courses?select=id,data,deleted,updated_at,synced_at&synced_at=gt." + q(since) + "&order=synced_at.asc&limit=200");
        out.push(...rows);
        if (rows.length < 200) break;
        since = rows[rows.length - 1].synced_at;
      }
      return { rows: out, mark: out.length ? out[out.length - 1].synced_at : st.lastPull };
    },
    pulled(mark) { if (mark) { st.lastPull = mark; save(); } },
    // ---- profil (points, série de jours, niveau) ----
    async getProfile() { const r = await api("/rest/v1/profiles?select=*&id=eq." + q(st.sess.uid)); return r && r[0] || null; },
    async putProfile(p) {
      await api("/rest/v1/profiles?on_conflict=id", {
        method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify([Object.assign({ id: st.sess.uid, updated_at: new Date().toISOString() }, p)]),
      });
    },
    // ---- enregistrements faits au téléphone ----
    async recordings(status) {
      return api("/rest/v1/recordings?select=*&order=created_at.asc" + (status ? "&status=eq." + q(status) : "&limit=50"));
    },
    async addRecording(row) {
      const r = await api("/rest/v1/recordings", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify([Object.assign({ user_id: st.sess.uid }, row)]) });
      return r && r[0];
    },
    async patchRecording(id, patch) {
      await api("/rest/v1/recordings?id=eq." + q(id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) });
    },
    async upload(path, blob, onProgress) {
      const t = await token();
      return new Promise((res, rej) => {
        const x = new XMLHttpRequest();
        x.open("POST", base() + "/storage/v1/object/enregistrements/" + path.split("/").map(encodeURIComponent).join("/"));
        x.setRequestHeader("apikey", st.key);
        x.setRequestHeader("Authorization", "Bearer " + t);
        x.setRequestHeader("x-upsert", "true");
        x.setRequestHeader("Content-Type", blob.type || "application/octet-stream");
        x.upload.onprogress = e => { if (onProgress && e.lengthComputable) onProgress(e.loaded / e.total); };
        x.onload = () => x.status < 300 ? res() : rej(new Error("Envoi refusé (" + x.status + ") : " + (x.responseText || "").slice(0, 200)));
        x.onerror = () => rej(new Error("Pas de connexion internet."));
        x.send(blob);
      });
    },
    async removeFile(path) {
      await api("/storage/v1/object/enregistrements", { method: "DELETE", body: JSON.stringify({ prefixes: [path] }) });
    },
  };
}

/* Fusion du profil entre appareils : on garde le plus de points et la série de jours la plus récente. */
function cloudMergeProfile(local, remote) {
  const s = (remote && remote.settings) || {};
  const out = { changed: false, push: false };
  if ((s.xp || 0) > (local.xp || 0)) { local.xp = s.xp; out.changed = true; }
  if (s.lastDay && (!local.lastDay || s.lastDay > local.lastDay)) { local.lastDay = s.lastDay; local.streak = s.streak || 0; out.changed = true; }
  if ((local.xp || 0) > (s.xp || 0) || (local.lastDay && local.lastDay !== s.lastDay)) out.push = true;
  return out;
}

/* Progrès faits sur un appareil (meilleur score, cartes sues, dernière révision) : jamais perdus,
   même quand l'autre appareil a une version plus récente du cours. Ajoute à `into` ce que `from` a de mieux ;
   renvoie true si `into` a changé. */
function cloudMergeProgress(into, from) {
  if (!into || !from) return false;
  let ch = false;
  if (from.best != null && (into.best == null || from.best > into.best)) { into.best = from.best; ch = true; }
  if (from.lastRevised && (!into.lastRevised || from.lastRevised > into.lastRevised)) { into.lastRevised = from.lastRevised; ch = true; }
  if (from.cards && typeof from.cards === "object") {
    into.cards = into.cards || {};
    for (const k of Object.keys(from.cards)) if ((from.cards[k] || 0) > (into.cards[k] || 0)) { into.cards[k] = from.cards[k]; ch = true; }
  }
  return ch;
}
