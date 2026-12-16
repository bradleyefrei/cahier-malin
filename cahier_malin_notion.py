"""Cahier Malin, en application Python, hors de claude.ai.

Ouvre la page fusionnée (fusion/index.html) dans une fenêtre pywebview et lui
fournit ce que claude.ai lui donnait (voir fusion/claude-shim.js) :
- stockage des cours en fichiers JSON dans %LOCALAPPDATA%\\Cahier Malin\\fusion-db ;
- accès au disque et lancement du moteur Python (Whisper + Ollama) ;
- enregistrement de fichiers et notifications Windows.
L'IA est Ollama (gratuite, sur le PC). Pas de Notion : tout reste sur l'ordinateur.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path

import webview

import importeur

BASE = Path(__file__).resolve().parent
PAGE_SRC = BASE / "fusion" / "index.html"
PAGE_RUN = BASE / "fusion" / "_app.html"   # copie de la page avec le remplaçant de claude.ai
DATA = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Cahier Malin"
DB_DIR = DATA / "fusion-db"
LOG = DATA / "journal-fusion.txt"
PORT = 47822
PYTHON = BASE / ".venv" / "Scripts" / "python.exe"

DB_DIR.mkdir(parents=True, exist_ok=True)


def log(msg):
    try:
        with LOG.open("a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + msg + "\n")
    except OSError:
        pass


def build_page():
    """Insère la configuration et claude-shim.js juste après <head>, avant tous les scripts de la page."""
    html = PAGE_SRC.read_text(encoding="utf-8")
    cfg = {"py": f'"{PYTHON}"' if PYTHON.exists() else "py -3.13"}
    inject = ("<script>window.__CM=" + json.dumps(cfg).replace("<", "\\u003c") + "</script>"
              '<script src="claude-shim.js"></script>')
    html = re.sub(r"<head[^>]*>", lambda m: m.group(0) + inject, html, count=1, flags=re.I)
    # scripts ajoutés (import, examens, sauvegarde, doublons, cours retrouvés sur le disque) : placés DANS
    # le bloc { … } du script principal, pour voir ses variables (S, D, dev…) qui n'existent qu'à l'intérieur
    # + compte en ligne (téléphone <-> ordi) : cloud-core.js est le même fichier que celui de l'appli téléphone
    auto = "\n".join((BASE / f).read_text(encoding="utf-8") for f in (
        "fusion/import-cours.js", "fusion/exams.js", "fusion/persist.js", "fusion/dedupe.js", "fusion/dossiers.js", "fusion/jours.js",
        "mobile/cloud-core.js", "fusion/cloud.js"))
    start = html.find("<script>\n{")
    end = html.find("\n}\n</script>", start)
    if start >= 0 and end > start:
        html = html[:end] + "\n" + auto + html[end:]
    else:
        log("Scripts ajoutés non installés : structure de la page inattendue")
    PAGE_RUN.write_text(html, encoding="utf-8")


def _p(path):
    return Path(str(path).replace("/", os.sep)).expanduser()


class Proc:
    def __init__(self, cmd, cwd):
        self.p = subprocess.Popen(cmd, shell=True, cwd=cwd or None, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.out, self.err, self.lock = [], [], threading.Lock()
        threading.Thread(target=self._pump, args=(self.p.stdout, self.out), daemon=True).start()
        threading.Thread(target=self._pump, args=(self.p.stderr, self.err), daemon=True).start()

    def _pump(self, stream, sink):
        for raw in iter(stream.readline, b""):
            with self.lock:
                sink.append(raw.decode("utf-8", "replace"))

    def read(self):
        with self.lock:
            out, err = "".join(self.out), "".join(self.err)
            self.out.clear(); self.err.clear()
        code = self.p.poll()
        # attendre que les dernières lignes soient lues avant d'annoncer la fin
        done = code is not None and not out and not err
        return {"out": out, "err": err, "exited": done, "code": code}


class Api:
    """Fonctions appelées par claude-shim.js (window.pywebview.api)."""

    def __init__(self):
        self._procs = {}
        self._n = 0
        self._window = None

    # ----- stockage des cours -----
    @staticmethod
    def _doc(doc_id):
        if not re.fullmatch(r"[A-Za-z0-9_\-.~:@+]{1,200}", doc_id or ""):
            raise ValueError("identifiant invalide")
        return DB_DIR / (doc_id + ".json")

    def db_list(self, path):
        rows = []
        for f in sorted(DB_DIR.glob("*.json")):
            try:
                rows.append({"id": f.stem, "data": json.loads(f.read_text(encoding="utf-8"))})
            except (OSError, ValueError):
                log("Fichier illisible : " + f.name)
        return rows

    def db_get(self, path, doc_id):
        try:
            return json.loads(self._doc(doc_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def db_set(self, path, doc_id, body):
        f = self._doc(doc_id)
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, f)
        return True

    def db_del(self, path, doc_id):
        try:
            self._doc(doc_id).unlink()
        except FileNotFoundError:
            pass
        return True

    # ----- fichiers -----
    def home(self):
        return str(Path.home())

    def fs_exists(self, p):
        return _p(p).exists()

    def fs_mkdir(self, p):
        _p(p).mkdir(parents=True, exist_ok=True)
        return True

    def fs_read(self, p):
        return _p(p).read_text(encoding="utf-8")

    def fs_write(self, p, data):
        f = _p(p)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(data, encoding="utf-8")
        return True

    def fs_append(self, p, data):
        f = _p(p)
        f.parent.mkdir(parents=True, exist_ok=True)
        with f.open("a", encoding="utf-8") as h:
            h.write(data)
        return True

    def fs_readdir(self, p):
        return [{"name": e.name, "isFile": e.is_file(), "isDirectory": e.is_dir()} for e in _p(p).iterdir()]

    def fs_rename(self, a, b):
        shutil.move(str(_p(a)), str(_p(b)))
        return True

    def fs_rmdir(self, p):
        _p(p).rmdir()  # dossiers vides seulement
        return True

    def open_path(self, p):
        os.startfile(str(_p(p)))
        return True

    # ----- processus (moteur Whisper + Ollama) -----
    def proc_spawn(self, cmd, cwd=None):
        self._n += 1
        self._procs[self._n] = Proc(cmd, str(_p(cwd)) if cwd else None)
        return self._n

    def proc_write(self, pid, text):
        pr = self._procs.get(pid)
        if pr and pr.p.poll() is None:
            pr.p.stdin.write(text.encode("utf-8"))
            pr.p.stdin.flush()
        return True

    def proc_read(self, pid):
        pr = self._procs.get(pid)
        if not pr:
            return {"out": "", "err": "", "exited": True, "code": -1}
        r = pr.read()
        if r["exited"]:
            self._procs.pop(pid, None)
        return r

    def proc_kill(self, pid):
        pr = self._procs.pop(pid, None)
        if pr and pr.p.poll() is None:
            pr.p.kill()
        return True

    def stop_all(self):
        for pr in list(self._procs.values()):
            try:
                pr.p.stdin.close()
                # le moteur finit d'abord de ranger l'audio en cours (fenêtre déjà cachée) ; 10 min au plus
                pr.p.wait(timeout=600)
            except Exception:
                pr.p.kill()

    # ----- cours déjà rangés dans « Mes cours » sur l'ordinateur -----
    def scan_course_folders(self, root, known):
        """Dossiers de Mes cours inconnus de l'appli. Ceux des cours déjà fusionnés (copies « merged-… ») sont à part."""
        try:
            merged = []
            for p in DB_DIR.glob("merged-*.json"):
                try:
                    f = json.loads(p.read_text(encoding="utf-8")).get("folder")
                except (OSError, ValueError):
                    continue
                if f:
                    merged.append(f)
            return importeur.scan_folders(root, known, merged, describe_image)
        except Exception:
            log("Lecture de Mes cours : " + traceback.format_exc())
            return {"found": [], "merged": []}

    def web_lookup(self, terms, subject=""):
        """Résumés Wikipédia (en français) des notions du cours, pour vérifier et compléter fiches et quiz.
        Gratuit, sans compte ; seuls les mots-clés du cours sont envoyés."""
        import urllib.error
        import urllib.parse
        import urllib.request
        out = []
        ctx = str(subject or "").strip()  # mot de contexte (« informatique », « droit »…) : évite « LFI » -> La France insoumise
        for i, term in enumerate(list(terms or [])[:6]):
            if i:
                time.sleep(1.0)  # Wikipédia limite le nombre de demandes : une par seconde
            q = urllib.parse.urlencode({"action": "query", "format": "json", "generator": "search", "gsrsearch": (str(term)[:80] + " " + ctx).strip(),
                                        "gsrlimit": 1, "prop": "extracts", "exintro": 1, "explaintext": 1, "exchars": 1200, "redirects": 1})
            try:
                req = urllib.request.Request("https://fr.wikipedia.org/w/api.php?" + q, headers={"User-Agent": "CahierMalin/1.0 (application de revision)"})
                for attempt in range(2):
                    try:
                        with urllib.request.urlopen(req, timeout=8) as r:
                            pages = (json.loads(r.read().decode("utf-8")).get("query") or {}).get("pages") or {}
                        break
                    except urllib.error.HTTPError as e:
                        if e.code != 429 or attempt:
                            raise
                        time.sleep(6)  # trop de demandes : on patiente puis on réessaie une fois
                for p in pages.values():
                    ext = (p.get("extract") or "").strip()
                    if len(ext) > 80 and "peut désigner" not in ext[:200]:  # pas les pages d'homonymie
                        out.append({"term": term, "title": p.get("title", ""), "extract": ext})
            except Exception:
                log("Recherche internet (" + str(term) + ") : " + traceback.format_exc().splitlines()[-1])
        return out

    def cloud_download(self, base, key, token, path, dest_dir, name):
        """Enregistrement fait au téléphone (stockage Supabase privé) -> dossier du cours sur le PC."""
        import urllib.parse
        import urllib.request
        try:
            dest = Path(dest_dir)
            dest.mkdir(parents=True, exist_ok=True)
            out = dest / name
            n = 2
            while out.exists():
                out = dest / f"{Path(name).stem} {n}{Path(name).suffix}"
                n += 1
            url = base.rstrip("/") + "/storage/v1/object/authenticated/enregistrements/" + urllib.parse.quote(path)
            req = urllib.request.Request(url, headers={"apikey": key, "Authorization": "Bearer " + token})
            tmp = out.with_suffix(out.suffix + ".part")
            with urllib.request.urlopen(req, timeout=600) as r, tmp.open("wb") as f:
                shutil.copyfileobj(r, f, 1 << 20)
            tmp.replace(out)
            return {"path": str(out)}
        except Exception as e:
            log("Téléchargement de l'enregistrement du téléphone : " + traceback.format_exc())
            return {"error": str(e)}

    def course_docs(self, root, items):
        """Documents (PDF, Word, PowerPoint, texte) posés dans le dossier d'un cours, nouveaux ou modifiés."""
        try:
            return importeur.scan_docs(root, items, describe_image)
        except Exception:
            log("Documents des cours : " + traceback.format_exc())
            return {}

    def absorb_folder(self, root, src, dst):
        """Cours réunis par jour : l'audio et les documents du dossier src vont dans dst. Renvoie {ancien nom: nouveau nom}."""
        root = Path(root)
        a, b, names = root / src, root / dst, {}
        if not a.is_dir() or importeur._key(src) == importeur._key(dst):
            return names
        b.mkdir(parents=True, exist_ok=True)
        for f in sorted(a.iterdir()):
            if not f.is_file() or f.name.lower() in importeur.OWN_FILES or f.name.startswith(("~$", ".")):
                continue
            to, n = b / f.name, 2
            while to.exists():
                to = b / f"{f.stem} {n}{f.suffix}"
                n += 1
            shutil.move(str(f), str(to))
            names[f.name] = to.name
        return names

    def empty_trash_if_due(self, root):
        """Vide Mes cours\\_Corbeille le 30 de chaque mois (le dernier jour en février), pour libérer de la place.
        Appli fermée ce jour-là : c'est fait à la prochaine ouverture. La première fois, rien n'est vidé :
        on attend le prochain 30."""
        try:
            from datetime import date
            # d'abord (à chaque vérification, toutes les heures) : ce qui sert encore retourne dans son cours
            rescued = rescue_trash(root)
            res = {"n": 0, "mb": 0, "rescued": rescued}
            due, last = trash_due(date.today()), None
            state = DATA / "corbeille.json"
            try:
                last = json.loads(state.read_text(encoding="utf-8")).get("last")
            except (OSError, ValueError):
                state.write_text(json.dumps({"last": due}), encoding="utf-8")
                return res
            if last and last >= due:
                return res
            n, size = empty_trash(Path(root) / "_Corbeille")
            state.write_text(json.dumps({"last": due}), encoding="utf-8")
            log(f"Corbeille vidée ({due}) : {n} élément(s), {size / 1e6:.1f} Mo")
            res.update(n=n, mb=round(size / 1e6, 1))
            return res
        except Exception:
            log("Corbeille : " + traceback.format_exc())
            return None

    # ----- importer des cours (OneNote, Word, PDF, texte) -----
    def import_pick(self):
        r = self._window.create_file_dialog(webview.FileDialog.OPEN, allow_multiple=True,
                                            file_types=("Cours et photos (*.docx;*.pdf;*.pptx;*.txt;*.md;*.jpg;*.jpeg;*.png;*.heic)", "Tous les fichiers (*.*)"))
        if not r:
            return None
        paths = [r] if isinstance(r, str) else list(r)
        found, errors = importeur.read_files(paths, describe_image)
        return {"courses": found, "errors": errors}

    # ----- enregistrer un fichier, notification -----
    def save_file(self, filename, content):
        ext = Path(filename).suffix.lstrip(".") or "txt"
        r = self._window.create_file_dialog(webview.FileDialog.SAVE, save_filename=filename,
                                            file_types=(f"Fichier {ext} (*.{ext})", "Tous les fichiers (*.*)"))
        if not r:
            return None
        path = r if isinstance(r, str) else r[0]
        Path(path).write_text(content, encoding="utf-8")
        return path

    def notify(self, body):
        """Notification Windows (bulle), sans module supplémentaire."""
        try:
            ps = ("[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;"
                  "$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent(1);"
                  "$x.GetElementsByTagName('text').Item(0).AppendChild($x.CreateTextNode($env:CM_MSG)) > $null;"
                  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Cahier Malin').Show([Windows.UI.Notifications.ToastNotification]::new($x))")
            subprocess.Popen(["powershell", "-NoProfile", "-Command", ps], env=dict(os.environ, CM_MSG=str(body)[:300]),
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except Exception:
            log("Notification impossible : " + traceback.format_exc())
        return True


# ---------------- Ollama : allumé le soir et quand on s'en sert, éteint le reste du temps ----------------
OLLAMA_URL = "http://127.0.0.1:11434"
EVENING = (17 * 60 + 45, 23 * 60 + 30)  # de 17:45 (avant la rédaction de 18:00) à 23:30
IDLE_MINUTES = 10                       # éteint après 10 minutes sans aucun modèle chargé


def _ollama_get(path):
    import urllib.request
    try:
        with urllib.request.urlopen(OLLAMA_URL + path, timeout=3) as r:
            return json.load(r)
    except Exception:
        return None


def _ollama_exe():
    exe = shutil.which("ollama")
    if exe:
        return exe
    p = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama.exe"
    return str(p) if p.exists() else None


def ollama_start():
    exe = _ollama_exe()
    if exe and _ollama_get("/api/version") is None:
        subprocess.Popen([exe, "serve"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        log("Ollama allumé pour la soirée")


IMAGE_PROMPT = ("Tu aides un élève de BTS SIO à réviser. Décris en français le contenu de cette image (photo du tableau, schéma, "
                "capture d'écran, polycopié, page de cahier…) : ce qu'elle représente, ses éléments et les liens entre eux, et recopie "
                "le texte important qu'on y lit. Si c'est un schéma, explique ce qu'il montre. Réponds en quelques phrases ou puces, "
                "sans inventer ce qu'on ne voit pas.")


def trash_due(today):
    """Dernier jour de vidage passé (ou aujourd'hui) : le 30 du mois, le dernier jour de février."""
    import calendar
    y, m = today.year, today.month
    for _ in range(2):
        day = calendar.monthrange(y, m)[1] if m == 2 else 30
        if today.year > y or today.month > m or today.day >= day:
            return f"{y:04d}-{m:02d}-{day:02d}"
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    return f"{y:04d}-{m:02d}-30"


AUDIO_EXT = {".ogg", ".opus", ".wav", ".m4a", ".mp3", ".webm", ".aac"}


def _trash_targets():
    """Nom de dossier -> dossiers (relatifs à Mes cours) des cours encore dans l'appli. Un cours fusionné avec un autre
    (copie « merged-… ») renvoie vers le dossier du cours qui l'a absorbé."""
    by_id, merged, ids = {}, [], {}
    for p in DB_DIR.glob("*.json"):
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if d.get("kind") == "course" and d.get("folder"):
            by_id[p.stem] = d["folder"]
        elif d.get("kind") == "merged-backup" and d.get("folder"):
            merged.append((d["folder"], d.get("mergedInto")))
        if d.get("kind") == "merged-backup" and d.get("mergedInto"):
            ids[p.stem[len("merged-"):]] = d["mergedInto"]
    names, titles = {}, {}
    for f in by_id.values():
        names.setdefault(Path(f).name.lower(), []).append(f)
        titles.setdefault(_title_key(Path(f).name), []).append(f)
    for f, into in merged:
        for _ in range(20):  # cours réuni dans un cours lui-même réuni ensuite : on suit jusqu'au dernier
            if into in by_id or into not in ids:
                break
            into = ids[into]
        if into in by_id:
            names.setdefault(Path(f).name.lower(), []).append(by_id[into])
    return names, titles


def _title_key(name):
    """Titre du dossier sans la date ni les suffixes ajoutés par l'appli (« (8dv5) », « mxesqmkt »)."""
    n = re.sub(r" [0-9a-z]{7,}$", "", name)
    n = re.sub(r"^\d{4}-\d{2}-\d{2}\s*-\s*", "", n)
    n = re.sub(r"\s*\([0-9a-z]{4}\)$", "", n)
    return re.sub(r"\W+", " ", n.lower()).strip()


def rescue_trash(root):
    """Avant de vider : ce qui sert encore est remis à sa place, le reste peut partir.
    - dossier d'un cours toujours dans l'appli mais disparu de Mes cours : remis en entier ;
    - doublon ou ancien nom d'un cours existant : son audio et ses documents (PDF, Word, photos…) absents du
      dossier actuel y sont déplacés (ex. l'enregistrement resté dans l'ancien dossier après un renommage) ;
    - cours supprimé dans l'appli : rien n'est gardé.
    Renvoie la liste de ce qui a été récupéré."""
    root = Path(root)
    trash = root / "_Corbeille"
    if not trash.is_dir():
        return []
    (names, titles), out = _trash_targets(), []
    for p in sorted(trash.iterdir()):
        if not p.is_dir():
            continue
        key = re.sub(r" [0-9a-z]{7,}$", "", p.name).lower()  # suffixe ajouté quand le nom existait déjà
        targets, exact = set(names.get(key) or []), True
        if not targets:
            # même cours rangé sous une autre date (« 2026-09-08 - Contrôle Continu » -> « Maths/2026-11-27 - Contrôle Continu ») :
            # même titre, et même matière si cours.md la donne ; on ne reprend alors que l'audio et les documents
            head = (importeur._read(p / "cours.md") or "").splitlines()[1:2]
            subj = re.match(r"^\*(.+?) · ", head[0].strip()) if head else None
            exact = False
            targets = {f for f in titles.get(_title_key(p.name)) or []
                       if (root / f).is_dir() and (not subj or f.split("/")[0].lower() == subj.group(1).strip().lower())}
        if len(targets) != 1:
            continue
        rel = targets.pop()
        dest = root / rel
        try:
            if not dest.exists():
                if not exact:
                    continue
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(p), str(dest))
                out.append(f"{rel} (dossier entier)")
                continue
            have = {(f.suffix.lower(), f.stat().st_size) for f in dest.iterdir() if f.is_file()}
            for f in sorted(p.rglob("*")):
                ext = f.suffix.lower()
                if not f.is_file() or f.name.lower() in importeur.OWN_FILES or f.name.startswith(("~$", ".")):
                    continue
                if ext not in AUDIO_EXT and ext not in importeur.DOC_EXT:
                    continue
                if (ext, f.stat().st_size) in have:
                    continue  # déjà dans le dossier du cours
                to = dest / f.name
                n = 2
                while to.exists():
                    to = dest / f"{f.stem} {n}{f.suffix}"
                    n += 1
                shutil.move(str(f), str(to))
                have.add((ext, to.stat().st_size))
                out.append(f"{rel}/{to.name}")
        except OSError:
            log("Corbeille, récupération de " + p.name + " : " + traceback.format_exc().splitlines()[-1])
    if out:
        log("Récupéré de la corbeille : " + " ; ".join(out))
    return out


def empty_trash(folder):
    """Supprime pour de bon tout ce qui est dans le dossier corbeille. Renvoie (éléments, octets)."""
    n, size = 0, 0
    if not folder.is_dir():
        return n, size
    for p in list(folder.iterdir()):
        try:
            files = [f for f in p.rglob("*") if f.is_file()] if p.is_dir() else [p]
            b = sum(f.stat().st_size for f in files)
            shutil.rmtree(p) if p.is_dir() else p.unlink()
            n, size = n + 1, size + b
        except OSError:
            log("Corbeille, impossible de supprimer " + p.name + " : " + traceback.format_exc().splitlines()[-1])
    return n, size


def describe_image(path):
    """Ce que montre une image (schéma, dessin, tableau…), décrit par l'IA locale gemma3, qui sait regarder les images.
    Gratuit et sur le PC ; renvoie "" si l'IA n'est pas disponible (on garde alors seulement le texte lu sur l'image)."""
    import base64
    import urllib.request
    try:
        data = Path(path).read_bytes()
        if len(data) > 20_000_000:
            return ""
        ollama_start()
        for _ in range(30):
            if _ollama_get("/api/version") is not None:
                break
            time.sleep(1)
        body = {"model": "gemma3:4b", "stream": False, "keep_alive": "5m",
                "messages": [{"role": "user", "content": IMAGE_PROMPT, "images": [base64.b64encode(data).decode("ascii")]}],
                "options": {"temperature": 0.2, "num_predict": 700, "num_ctx": 4096}}
        req = urllib.request.Request(OLLAMA_URL + "/api/chat", data=json.dumps(body).encode("utf-8"),
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=900) as r:
            return ((json.load(r).get("message") or {}).get("content") or "").strip()
    except Exception:
        log("Description d'image (" + Path(path).name + ") : " + traceback.format_exc().splitlines()[-1])
        return ""


def ollama_stop():
    for name in ("ollama app.exe", "ollama.exe"):
        subprocess.run(["taskkill", "/IM", name, "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    log("Ollama éteint (inutilisé)")


def ollama_manager():
    """Toutes les minutes : le soir, Ollama est prêt ; en journée, il s'éteint dès qu'il ne sert plus.
    Dans la journée, l'appli le rallume toute seule si tu lances une rédaction à la main (moteur.py)."""
    idle = 0
    while True:
        try:
            now = time.localtime()
            m = now.tm_hour * 60 + now.tm_min
            if EVENING[0] <= m < EVENING[1]:
                idle = 0
                ollama_start()
            else:
                ps = _ollama_get("/api/ps")
                if ps is None:
                    idle = 0                              # déjà éteint
                elif ps.get("models"):
                    idle = 0                              # une rédaction est en cours ou vient de finir
                else:
                    idle += 1
                    if idle >= IDLE_MINUTES:
                        time.sleep(20)                    # double vérification, au cas où une rédaction démarre
                        ps = _ollama_get("/api/ps")
                        if ps is not None and not ps.get("models"):
                            ollama_stop()
                        idle = 0
        except Exception:
            log("Gestion d'Ollama : " + traceback.format_exc())
        time.sleep(60)


LOCK_PORT = 47823  # une seule appli ouverte à la fois : la 2e ouverture réaffiche la 1re


def already_running():
    """Si l'appli tourne déjà, on lui demande de réafficher sa fenêtre, et cette 2e copie s'arrête."""
    import socket
    try:
        with socket.create_connection(("127.0.0.1", LOCK_PORT), timeout=1.5) as s:
            s.sendall(b"show\n")
            return True
    except OSError:
        return False


def listen_for_show(window):
    import socket
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.bind(("127.0.0.1", LOCK_PORT))
    srv.listen(4)

    def loop():
        while True:
            try:
                conn, _ = srv.accept()
                with conn:
                    if conn.recv(16).strip() == b"show":
                        window.restore()
                        window.show()
                        window.on_top = True   # passe devant les autres fenêtres…
                        window.on_top = False  # …sans rester toujours au-dessus
            except Exception:
                log("Réaffichage impossible : " + traceback.format_exc())
    threading.Thread(target=loop, daemon=True).start()


def main():
    if already_running():
        return
    build_page()
    api = Api()
    window = webview.create_window("Cahier Malin", url=str(PAGE_RUN), js_api=api, width=1280, height=900,
                                   min_size=(480, 600), minimized="--demarrage" in sys.argv)
    api._window = window
    try:
        listen_for_show(window)
    except OSError:  # port pris : une autre copie démarre en même temps
        log("Une autre copie de l'appli est déjà ouverte.")
        return

    closing = {"ready": False, "started": False}

    def finish_and_close():
        # écrit tout de suite ce qui était en attente d'enregistrement (4 s au plus), puis ferme vraiment
        try:
            window.hide()
        except Exception:
            pass
        t = threading.Thread(target=lambda: window.evaluate_js("window.cmFlush && window.cmFlush()"), daemon=True)
        t.start()
        t.join(4)
        time.sleep(1.2)
        try:
            api.stop_all()
        except Exception:
            log("Arrêt du moteur : " + traceback.format_exc())
        closing["ready"] = True
        window.destroy()

    def on_closing():
        # Ce code tourne dans la fenêtre elle-même : y attendre la page la bloquait (« ne répond pas »).
        # On refuse donc cette 1re fermeture et on termine à côté, puis la fenêtre se ferme pour de bon.
        if closing["ready"]:
            return True
        if not closing["started"]:
            closing["started"] = True
            threading.Thread(target=finish_and_close, daemon=True).start()
        return False
    window.events.closing += on_closing
    threading.Thread(target=ollama_manager, daemon=True).start()
    webview.start(http_server=True, http_port=PORT, private_mode=False, storage_path=str(DATA / "fenetre-fusion"),
                  debug="--debug" in sys.argv)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        log("Erreur au démarrage : " + traceback.format_exc())
        raise
