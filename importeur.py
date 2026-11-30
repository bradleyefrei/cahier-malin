"""Import de cours écrits ailleurs (OneNote, Word, PDF, texte) dans Cahier Malin × Notion.

- .docx : export Word de OneNote (Fichier > Exporter > Section ou Page > Document Word) ou fichier Word.
  Un saut de page sépare deux pages OneNote : chaque page devient un cours.
- .pdf : un cours par fichier (le texte de toutes les pages).
- .txt / .md : un cours par fichier.
Chaque cours est rendu en HTML simple pour l'éditeur de l'appli : titres, paragraphes, listes, tableaux, gras/italique.
"""
import html
import re
import zipfile
from datetime import date, datetime
from pathlib import Path
from xml.etree import ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
MAX_CHARS = 200_000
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
def read_pdf(path):
    from pypdf import PdfReader
    pages = [p.extract_text() or "" for p in PdfReader(str(path)).pages]
    text = "\n\n".join(pages).strip()
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    title = lines[0][:150] if lines else Path(path).stem
    body = "".join(f"<p>{esc(par.strip()).replace(chr(10), ' ')}</p>" for par in re.split(r"\n\s*\n", text) if par.strip())
    when = datetime.fromtimestamp(Path(path).stat().st_mtime).date().isoformat()
    return [course(title, body, text, when, Path(path).name)] if len(text) >= 20 else []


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


def read_files(paths):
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
            else:
                errors.append(f"{Path(p).name} : format non pris en charge (utilise .docx, .pdf, .txt ou .md)")
        except Exception as e:  # fichier abîmé, protégé par mot de passe…
            errors.append(f"{Path(p).name} : lecture impossible ({e})")
    return found, errors
