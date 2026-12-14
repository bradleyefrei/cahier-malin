"""Import de cours écrits ailleurs (OneNote, Word, PDF, texte) dans Cahier Malin × Notion.

- .docx : export Word de OneNote (Fichier > Exporter > Section ou Page > Document Word) ou fichier Word.
  Un saut de page sépare deux pages OneNote : chaque page devient un cours.
- .pdf : un cours par fichier (le texte de toutes les pages).
- .txt / .md : un cours par fichier.
Chaque cours est rendu en HTML simple pour l'éditeur de l'appli : titres, paragraphes, listes, tableaux, gras/italique.
"""
import html
import unicodedata
import re
import zipfile
from datetime import date, datetime
from pathlib import Path
from xml.etree import ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
MAX_CHARS = 200_000
NL = chr(10)
MONTHS = {m: i for i, m in enumerate(["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
                                      "septembre", "octobre", "novembre", "décembre"], 1)}


def esc(s):
    return html.escape(s, quote=False)


def find_date(text, fallback):
    """Cherche une date dans les premières lignes (OneNote met la date de la page sous le titre)."""
    head = text[:400].lower()
    m = re.search(r"\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b", head)
    if m:
        try:
            return date(int(m.group(3)), int(m.group(2)), int(m.group(1))).isoformat()
        except ValueError:
            pass
    m = re.search(r"\b(\d{4})-(\d{2})-(\d{2})\b", head)
    if m:
        try:
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
        except ValueError:
            pass
    m = re.search(r"\b(\d{1,2})(?:er)?\s+(" + "|".join(MONTHS) + r")\s+(\d{4})\b", head)
    if m:
        try:
            return date(int(m.group(3)), MONTHS[m.group(2)], int(m.group(1))).isoformat()
        except ValueError:
            pass
    return fallback


def course(title, html_body, text, when, source):
    text = text.strip()
    return {"title": (title or "Cours importé").strip()[:150], "html": html_body[:MAX_CHARS], "text": text[:MAX_CHARS],
            "date": find_date(text, when), "source": source, "words": len(text.split())}


# ---------------- Word / OneNote ----------------
def _runs(p):
    out = []
    for r in p.iter(W + "r"):
        t = "".join(x.text or "" for x in r.iter() if x.tag in (W + "t", W + "tab"))
        if not t:
            if r.find(W + "br") is not None:
                out.append("<br>")
            continue
        t = esc(t)
        rpr = r.find(W + "rPr")
        if rpr is not None:
            if rpr.find(W + "b") is not None and rpr.find(W + "b").get(W + "val") not in ("0", "false"):
                t = "<b>" + t + "</b>"
            if rpr.find(W + "i") is not None and rpr.find(W + "i").get(W + "val") not in ("0", "false"):
                t = "<i>" + t + "</i>"
        out.append(t)
    return "".join(out)


def _style(p):
    ppr = p.find(W + "pPr")
    if ppr is None:
        return "", False
    st = ppr.find(W + "pStyle")
    return (st.get(W + "val") if st is not None else "") or "", ppr.find(W + "numPr") is not None


def _page_break(p):
    if any(br.get(W + "type") == "page" for br in p.iter(W + "br")):
        return True
    ppr = p.find(W + "pPr")
    return ppr is not None and (ppr.find(W + "pageBreakBefore") is not None or ppr.find(W + "sectPr") is not None)


def read_docx(path):
    with zipfile.ZipFile(path) as z:
        root = ET.fromstring(z.read("word/document.xml"))
    body = root.find(W + "body")
    pages, cur = [], []
    for el in list(body):
        if el.tag == W + "tbl":
            rows = []
            for tr in el.iter(W + "tr"):
                cells = ["".join(_runs(p) for p in tc.iter(W + "p")) for tc in tr.iter(W + "tc")]
                rows.append("<tr>" + "".join(f"<td>{c}</td>" for c in cells) + "</tr>")
                cur.append(("text", " | ".join(re.sub("<[^>]+>", "", c) for c in cells)))
            cur.append(("html", '<table data-head="1"><tbody>' + "".join(rows) + "</tbody></table>"))
            continue
        if el.tag != W + "p":
            continue
        brk = _page_break(el)
        if brk and el.find(W + "pPr") is not None and el.find(W + "pPr").find(W + "pageBreakBefore") is not None and cur:
            pages.append(cur); cur = []
        txt = _runs(el).strip()
        style, is_list = _style(el)
        if txt and txt != "<br>":
            low = style.lower()
            if low in ("title", "titre") or low.startswith(("heading", "titre")):
                lvl = 1 if low in ("title", "titre") else min(3, max(2, int(re.sub(r"\D", "", low) or 2) + 1))
                cur.append(("title" if lvl == 1 else "html", f"<h{lvl}>{txt}</h{lvl}>" if lvl > 1 else txt))
            elif is_list:
                cur.append(("li", txt))
            else:
                cur.append(("p", txt))
        if brk and not (el.find(W + "pPr") is not None and el.find(W + "pPr").find(W + "pageBreakBefore") is not None) and cur:
            pages.append(cur); cur = []
    if cur:
        pages.append(cur)

    when = datetime.fromtimestamp(Path(path).stat().st_mtime).date().isoformat()
    out = []
    for i, items in enumerate(pages, 1):
        title, parts, text, ul = "", [], [], []

        def flush():
            if ul:
                parts.append("<ul>" + "".join(f"<li>{x}</li>" for x in ul) + "</ul>")
                ul.clear()
        for kind, val in items:
            plain = re.sub("<[^>]+>", "", val)
            if kind == "title" and not title:
                title = plain; continue
            if not title and kind == "p" and not parts:
                title = plain; continue  # première ligne = titre de la page OneNote
            if kind == "li":
                ul.append(val); text.append("- " + plain); continue
            flush()
            if kind == "p":
                parts.append(f"<p>{val}</p>"); text.append(plain)
            elif kind == "html":
                parts.append(val); text.append(plain) if not val.startswith("<table") else None
            elif kind == "text":
                text.append(val)
        flush()
        if len(" ".join(text).strip()) < 20:
            continue
        name = title or (Path(path).stem + (f" ({i})" if len(pages) > 1 else ""))
        out.append(course(name, "".join(parts), "\n".join(text), when, Path(path).name))
    return out


# ---------------- PDF, texte ----------------
# Mots de passe, clés d'API, jetons : une page qui en contient n'est jamais importée ni envoyée à l'IA
SECRET_RE = re.compile(r"(sb_secret_|sb_publishable_|sk-[A-Za-z0-9]{16,}|sk_live_|ghp_[A-Za-z0-9]{20,}|ntn_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}"
                       r"|-----BEGIN [A-Z ]*PRIVATE KEY)", re.I)
# « mot de passe : » peut être un vrai mot de passe… ou un cours de sécurité : la page est proposée décochée, avec un avertissement
PASSWORD_RE = re.compile(r"(mot de passe|password)\s*:", re.I)
# lignes d'identifiants (« MDP VMWARE : … », « ID … : … », « login : … ») : retirées du texte importé
CRED_LINE = re.compile(r"^\s*(mdp|pwd|passwd|mot de passe|password|identifiant|login|user(name)?|id)\b[^:\n]{0,30}:\s*\S+", re.I)
# pied de page des PDF de OneNote : « <nom de la section> Page 12 »
FOOTER = re.compile(r"^(.{2,80}?)\s+Page \d+\s*$")
# date de création d'une page OneNote : elle marque le début d'une nouvelle page
NOTE_DATE = re.compile(r"^(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) (\d{1,2}) (\w+) (\d{4}) \d{1,2}:\d{2}$", re.I)
BULLET_END = re.compile(r"\s*[•▪➢◦·]\s*$")


def pdf_page_html(text):
    """Texte d'une page PDF de OneNote -> HTML simple (les puces de OneNote arrivent en fin de ligne)."""
    parts, ul, para = [], [], []

    def flush_para():
        if para:
            parts.append("<p>" + esc(" ".join(para)) + "</p>"); para.clear()

    def flush_ul():
        if ul:
            parts.append("<ul>" + "".join(f"<li>{esc(x)}</li>" for x in ul) + "</ul>"); ul.clear()
    for raw in text.splitlines():
        s = raw.strip()
        if not s or s in "•▪➢◦·":
            flush_para(); continue
        if BULLET_END.search(s) or re.match(r"^[•▪➢◦·-]\s+", s):
            flush_para()
            ul.append(re.sub(r"^[•▪➢◦·-]\s+", "", BULLET_END.sub("", s)))
            continue
        flush_ul()
        para.append(s)
        if re.search(r"[.:?!]$", s):
            flush_para()
    flush_para(); flush_ul()
    return "".join(parts)


def read_pdf(path):
    """Un PDF exporté de OneNote : chaque page du PDF est un morceau, que l'IA rangera par matière et par thème."""
    from pypdf import PdfReader
    when = datetime.fromtimestamp(Path(path).stat().st_mtime).date().isoformat()
    out = []
    prev = {"section": None, "date": None}
    for i, page in enumerate(PdfReader(str(path)).pages, 1):
        text = (page.extract_text() or "").strip()
        if len(text) < 80:
            continue  # miniature de fichier joint, page presque vide
        if SECRET_RE.search(text):
            out.append({"secret": True, "source": f"{Path(path).name} p.{i}", "page": i})
            continue
        lines = text.splitlines()
        section, note_date, removed, keep = "", None, 0, []
        for ln in lines:
            s = ln.strip()
            m = FOOTER.match(s)
            if m and not section:
                section = m.group(1).strip(); continue
            d = NOTE_DATE.match(s)
            if d:
                mo = MONTHS.get(d.group(3).lower())
                if mo:
                    try:
                        note_date = date(int(d.group(4)), mo, int(d.group(2))).isoformat()
                    except ValueError:
                        pass
                continue
            if CRED_LINE.match(s):
                removed += 1; continue
            keep.append(ln)
        clean = "\n".join(keep).strip()
        if len(clean) < 80:
            continue
        first = next((l.strip() for l in keep if l.strip()), "")
        c = course(BULLET_END.sub("", first)[:150], pdf_page_html(clean), clean, note_date or when, f"{Path(path).name} p.{i}")
        c.update(page=i, section=section, newNote=bool(note_date))
        if note_date:
            c["date"] = note_date
        elif section and section == prev["section"] and prev["date"]:
            c["date"] = prev["date"]  # suite de la même page OneNote : même date
        prev.update(section=section, date=c["date"])
        if removed:
            c["note"] = f"{removed} ligne{'s' if removed > 1 else ''} d'identifiants retirée{'s' if removed > 1 else ''} (MDP, ID, login…)."
        if PASSWORD_RE.search(clean):
            c["warn"] = "Cette page contient « mot de passe : » ou « password : ». Vérifie qu'il n'y a pas un vrai mot de passe avant de la cocher."
        out.append(c)
    return out


def read_pptx(path):
    """Un PowerPoint : le texte de chaque diapo (titre puis puces)."""
    A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
    parts, texts = [], []
    with zipfile.ZipFile(path) as z:
        slides = [n for n in z.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n)]
        for i, n in enumerate(sorted(slides, key=lambda n: int(re.findall(r"\d+", n)[-1])), 1):
            paras = []
            for para in ET.fromstring(z.read(n)).iter(A + "p"):
                t = "".join(r.text or "" for r in para.iter(A + "t")).strip()
                if t:
                    paras.append(t)
            if not paras:
                continue
            parts.append(f"<h3>Diapo {i} : {esc(paras[0])}</h3>"
                         + ("<ul>" + "".join(f"<li>{esc(x)}</li>" for x in paras[1:]) + "</ul>" if paras[1:] else ""))
            texts.append("\n".join(paras))
    text = "\n\n".join(texts)
    when = datetime.fromtimestamp(Path(path).stat().st_mtime).date().isoformat()
    return [course(Path(path).stem, "".join(parts), text, when, Path(path).name)] if len(text.strip()) >= 20 else []


IMAGE_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".gif", ".tif", ".tiff", ".heic", ".webp"}


def read_image(path, describe=None):
    """Une image (photo de tableau, schéma, capture, cahier) : texte lu par la reconnaissance de texte de Windows,
    et, si describe est donné, ce que montre l'image décrit par l'IA locale (gratuite, sur le PC)."""
    import subprocess
    r = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(Path(__file__).with_name("ocr.ps1")), str(path)],
                       capture_output=True, timeout=120, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    text = r.stdout.decode("utf-8", "replace").strip()
    if r.returncode != 0 and not text:  # Windows n'a pas pu ouvrir l'image : inutile de la montrer à l'IA
        raise ValueError("photo illisible : fichier abîmé ou format d'image non pris en charge")
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    desc = (describe(path) or "").strip() if describe else ""
    html_body = ""
    if desc:
        html_body += "<p><b>Ce que montre l'image :</b></p>" + md_to_html(desc)
    if lines:
        html_body += "<p><b>Texte lu sur l'image :</b></p>" + "".join(f"<p>{esc(l)}</p>" for l in lines)
    parts = (["Ce que montre l'image : " + desc] if desc else []) + (["Texte lu sur l'image :"] + lines if lines else [])
    full = NL.join(parts).strip()
    when = datetime.fromtimestamp(Path(path).stat().st_mtime).date().isoformat()
    return [course(Path(path).stem, html_body, full, when, Path(path).name)] if len(full) >= 20 else []


def read_text(path):
    raw = Path(path).read_bytes()
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = raw.decode(enc); break
        except UnicodeDecodeError:
            continue
    parts, ul, title = [], [], ""
    for line in text.splitlines():
        s = line.strip()
        m = re.match(r"^(#{1,6})\s+(.*)", s)
        if re.match(r"^[-*•]\s+", s):
            ul.append(esc(re.sub(r"^[-*•]\s+", "", s))); continue
        if ul:
            parts.append("<ul>" + "".join(f"<li>{x}</li>" for x in ul) + "</ul>"); ul = []
        if not s:
            continue
        if m and not title and len(m.group(1)) == 1:
            title = m.group(2); continue
        parts.append(f"<h{min(3, len(m.group(1)) + 1)}>{esc(m.group(2))}</h{min(3, len(m.group(1)) + 1)}>" if m else f"<p>{esc(s)}</p>")
    if ul:
        parts.append("<ul>" + "".join(f"<li>{x}</li>" for x in ul) + "</ul>")
    when = datetime.fromtimestamp(Path(path).stat().st_mtime).date().isoformat()
    return [course(title or Path(path).stem, "".join(parts), text, when, Path(path).name)] if len(text.strip()) >= 20 else []


def read_files(paths, describe=None):
    """Lit les fichiers choisis. Renvoie (cours trouvés, erreurs)."""
    found, errors = [], []
    for p in paths:
        ext = Path(p).suffix.lower()
        try:
            if ext == ".docx":
                found += read_docx(p)
            elif ext == ".pdf":
                found += read_pdf(p)
            elif ext in (".txt", ".md"):
                found += read_text(p)
            elif ext == ".pptx":
                found += read_pptx(p)
            elif ext in IMAGE_EXT:
                found += read_image(p, describe)
            else:
                errors.append(f"{Path(p).name} : format non pris en charge (utilise .docx, .pdf, .pptx, .txt, .md ou une photo)")
        except Exception as e:  # fichier abîmé, protégé par mot de passe…
            errors.append(f"{Path(p).name} : lecture impossible ({e})")
    secrets = [c for c in found if c.get("secret")]
    if secrets:
        errors.append("Pages écartées car elles contiennent des clés ou des jetons secrets : "
                      + ", ".join(c["source"] for c in secrets) + ". Elles ne sont ni importées ni lues par l'IA.")
    return [c for c in found if not c.get("secret")], errors


# ---------- cours déjà rangés sur l'ordinateur : Mes cours\<Matière>\<date - titre>\ ----------
def _inline(s):
    s = esc(s)
    s = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", s)
    s = re.sub(r"(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])", r"<i>\1</i>", s)
    s = re.sub(r"`([^`]+)`", r"<code>\1</code>", s)
    return s


def md_to_html(md):
    """Markdown simple (celui que l'appli écrit dans cours.md) vers le HTML de l'éditeur."""
    out, stack, para, code = [], [], [], None

    def close_lists(level=0):
        while len(stack) > level:
            out.append("</li></%s>" % stack.pop())

    def flush():
        if para:
            out.append("<p>" + "<br>".join(_inline(x) for x in para) + "</p>")
            para.clear()

    for line in md.splitlines():
        if code is not None:
            if line.strip().startswith("```"):
                out.append("<pre>" + esc("\n".join(code)) + "</pre>"); code = None
            else:
                code.append(line)
            continue
        if line.strip().startswith("```"):
            flush(); close_lists(); code = []; continue
        m = re.match(r"^(\s*)([-*•]|\d+[.)])\s+(.*)", line)
        if m:
            flush()
            level = len(m.group(1).replace("\t", "  ")) // 2 + 1
            tag = "ol" if m.group(2)[0].isdigit() else "ul"
            if level > len(stack):
                while len(stack) < level:
                    out.append("<%s><li>" % tag); stack.append(tag)
            else:
                close_lists(level)
                out.append("</li><li>")
            out.append(_inline(m.group(3)))
            continue
        s = line.strip()
        if not s:
            flush(); close_lists(); continue
        h = re.match(r"^(#{1,6})\s+(.*)", s)
        if h:
            flush(); close_lists()
            n = min(3, max(2, len(h.group(1))))
            out.append(f"<h{n}>{_inline(h.group(2))}</h{n}>"); continue
        if s.startswith(">"):
            flush(); close_lists(); out.append("<blockquote>" + _inline(s.lstrip("> ")) + "</blockquote>"); continue
        if re.fullmatch(r"\|?\s*:?-{3,}.*", s):
            continue  # ligne de séparation d'un tableau
        if stack:
            close_lists()
        para.append(s.strip("|").replace("|", " · ") if s.startswith("|") else s)
    flush(); close_lists()
    if code:
        out.append("<pre>" + esc("\n".join(code)) + "</pre>")
    return "".join(out)


def parse_kit(md):
    """Relit « fiches et quiz.md » (écrit par l'appli) pour retrouver les fiches sans repasser par l'IA."""
    kit = {"fiches": [], "flashcards": [], "quiz": [], "mnemos": [], "feynman": [], "carte_mentale": {}}
    sec, cur = None, None
    for line in md.splitlines():
        s = line.rstrip()
        m = re.match(r"^## Fiche \d+\s*:\s*(.*)", s)
        if m:
            sec, cur = "fiche", {"titre": m.group(1).strip(), "essentiel": [], "astuce": ""}
            kit["fiches"].append(cur); continue
        m = re.match(r"^## Carte mentale\s*:\s*(.*)", s)
        if m:
            sec = "carte"; kit["carte_mentale"] = {"centre": m.group(1).strip(), "branches": []}; continue
        if s.startswith("## "):
            t = s[3:].lower()
            sec = ("flash" if "flashcard" in t else "quiz" if t.startswith("quiz") else "mnemo" if "mnémo" in t
                   else "feynman" if "feynman" in t else None)
            continue
        if not s.strip() or s.startswith("# "):
            continue
        if sec == "fiche":
            a = re.match(r"^\*Astuce\s*:\s*(.*)\*$", s.strip())
            if a:
                cur["astuce"] = a.group(1)
            elif s.startswith("- "):
                cur["essentiel"].append(s[2:].strip())
        elif sec == "flash":
            f = re.match(r"^- \*\*(.+?)\*\*\s*→\s*(.*)", s)
            if f:
                kit["flashcards"].append({"q": f.group(1).strip(), "r": f.group(2).strip()})
        elif sec == "quiz":
            q = re.match(r"^\d+\.\s+(.*)", s)
            ch = re.match(r"^\s+- [A-D]\.\s?(.*)", s)
            ex = re.match(r"^\s+\*(.*)\*$", s)
            if q:
                kit["quiz"].append({"question": q.group(1).strip(), "choix": [], "bonne": 0, "explication": ""})
            elif ch and kit["quiz"]:
                txt = ch.group(1).rstrip()
                if txt.endswith("✔"):
                    kit["quiz"][-1]["bonne"] = len(kit["quiz"][-1]["choix"]); txt = txt[:-1].rstrip()
                kit["quiz"][-1]["choix"].append(txt.strip())
            elif ex and kit["quiz"]:
                kit["quiz"][-1]["explication"] = ex.group(1).strip()
        elif sec == "mnemo" and s.startswith("- "):
            p, _, a = s[2:].partition(" : ")
            kit["mnemos"].append({"pour": p.strip(), "astuce": a.strip()})
        elif sec == "feynman" and s.startswith("- "):
            kit["feynman"].append(s[2:].strip())
        elif sec == "carte" and s.startswith("- "):
            b = re.match(r"^- \*\*(.+?)\*\*\s*:\s*(.*)", s)
            if b:
                kit["carte_mentale"]["branches"].append({"titre": b.group(1), "feuilles": [x.strip() for x in b.group(2).split(",") if x.strip()]})
    if not kit["carte_mentale"]:
        del kit["carte_mentale"]
    return kit if (kit["fiches"] or kit["flashcards"] or kit["quiz"]) else None


def _read(p):
    try:
        return p.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError):
        return ""


def _key(rel):
    """Windows ne distingue pas majuscules et minuscules : « Culture Générale » = « Culture générale »."""
    return unicodedata.normalize("NFC", str(rel)).replace("\\", "/").strip("/").casefold()


# ---------------- documents posés dans le dossier d'un cours ----------------
OWN_FILES = {"cours.md", "fiches et quiz.md", "texte d'origine.txt", "transcription.txt", "desktop.ini", "thumbs.db"}
DOC_EXT = {".pdf", ".docx", ".pptx", ".txt", ".md"} | IMAGE_EXT
MEDIA_EXT = {".ogg", ".opus", ".wav", ".mp3", ".m4a", ".webm", ".flac", ".aac", ".mp4", ".mkv", ".avi", ".mov", ".lnk",
             ".tmp", ".crdownload", ".part"}


def _doc_files(d):
    """Fichiers du dossier d'un cours qui ne sont pas ceux écrits par l'appli (cours.md, audio…)."""
    for f in sorted(d.iterdir()):
        n = f.name.lower()
        if (not f.is_file() or n in OWN_FILES or n.startswith(("~$", ".")) or n.startswith("enregistrement")
                or f.suffix.lower() in MEDIA_EXT):
            continue
        st = f.stat()
        yield f, f"{st.st_size}-{int(st.st_mtime)}"


def read_doc(f, describe=None):
    """Un document en un seul morceau : {html, text} ou {error}."""
    if f.suffix.lower() not in DOC_EXT:
        return {"error": "format non lu par l'appli (elle lit les PDF, Word, PowerPoint, fichiers texte et photos)"}
    found, errors = read_files([str(f)], describe)
    text = "\n\n".join(c["text"] for c in found).strip()
    if len(text) < 40:
        why = errors[0].split(" : ", 1)[-1] if errors else ("aucun texte lisible sur la photo (écriture trop petite, floue ou à la main ?)"
                                                             if f.suffix.lower() in IMAGE_EXT else "aucun texte lisible (document scanné ?)")
        return {"error": why}
    return {"html": "".join(c["html"] for c in found)[:MAX_CHARS], "text": text[:MAX_CHARS]}


def scan_docs(root, items, describe=None):
    """Pour chaque cours {id, folder, seen:{nom: signature}} : documents nouveaux ou modifiés, et noms encore présents."""
    out = {}
    for it in items or []:
        d = Path(root) / (it.get("folder") or "")
        if not it.get("folder") or not d.is_dir():
            continue
        seen, new, present = it.get("seen") or {}, [], []
        for f, sig in _doc_files(d):
            present.append(f.name)
            if seen.get(f.name) == sig:
                continue
            new.append({"name": f.name, "sig": sig, **read_doc(f, describe)})
        out[it["id"]] = {"new": new, "present": present}
    return out


def scan_folders(root, known, skip=(), describe=None):
    """Dossiers de cours sur le disque que l'appli ne connaît pas encore (known = dossiers déjà dans l'appli,
    skip = dossiers de cours déjà fusionnés avec un autre : renvoyés à part, pour la corbeille)."""
    root, found, merged = Path(root), [], []
    known, skip = {_key(k) for k in known or []}, {_key(k) for k in skip or []}
    if not root.is_dir():
        return {"found": found, "merged": merged}
    for sub in sorted(root.iterdir()):
        if not sub.is_dir() or sub.name.startswith(("_", ".")):
            continue
        for d in sorted(sub.iterdir()):
            rel = f"{sub.name}/{d.name}"
            if not d.is_dir() or _key(rel) in known:
                continue
            if _key(rel) in skip:
                merged.append(rel); continue
            md = _read(d / "cours.md")
            raw = _read(d / "texte d'origine.txt") or _read(d / "transcription.txt")
            docs = {}
            if len((md or raw).strip()) < 40:
                # dossier créé à la main avec seulement des documents : ils deviennent le cours
                parts = []
                for f, sig in _doc_files(d):
                    r = read_doc(f, describe)
                    if r.get("text"):
                        parts.append(r); docs[f.name] = sig
                if not parts:
                    continue
                raw = "\n\n".join(r["text"] for r in parts)[:MAX_CHARS]
                md = ""
                found.append({"folder": rel, "subject": sub.name, "date": "", "title": "", "html": "".join(r["html"] for r in parts)[:MAX_CHARS],
                              "raw": raw, "kit": None, "docs": docs})
                m = re.match(r"^(\d{4}-\d{2}-\d{2})\s*-\s*(.*?)(?:\s*\([0-9a-z]{4}\))?$", d.name)
                found[-1].update(date=m.group(1) if m else datetime.fromtimestamp(d.stat().st_mtime).date().isoformat(),
                                 title=(m.group(2) if m else d.name).strip(" •"))
                continue
            m = re.match(r"^(\d{4}-\d{2}-\d{2})\s*-\s*(.*?)(?:\s*\([0-9a-z]{4}\))?$", d.name)
            date, title = (m.group(1), m.group(2)) if m else ("", d.name)
            lines = md.splitlines()
            if lines and lines[0].startswith("# "):
                title = lines[0][2:].strip() or title
                lines = lines[1:]
                if lines and re.match(r"^\*.*·.*\*$", lines[0].strip()):
                    lines = lines[1:]
            body = "\n".join(lines).strip()
            kit = parse_kit(_read(d / "fiches et quiz.md"))
            found.append({"folder": rel, "subject": sub.name, "date": date, "title": title.strip(" •"),
                          "html": md_to_html(body) if body else "<p>" + esc(raw[:2000]) + "</p>",
                          "raw": raw[:MAX_CHARS], "kit": kit})
    return {"found": found, "merged": merged}
