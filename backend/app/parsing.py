import importlib.util
import io
import logging
import re
import threading
import zipfile
from collections import Counter
from pathlib import Path
from typing import Iterable, Optional

from docx import Document
from pypdf import PdfReader

from .config import settings

log = logging.getLogger("parsing")


class UnsupportedFile(Exception):
    pass


MAX_UNZIPPED_BYTES = 60 * 1024 * 1024  # a .docx that expands beyond this is treated as a zip bomb
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def _check_signature(ext: str, data: bytes) -> None:
    """The file's real content must match its extension (an .exe renamed to .pdf is rejected)."""
    if ext == ".pdf" and b"%PDF-" not in data[:1024]:
        raise UnsupportedFile("This file isn't a valid PDF")
    if ext == ".docx":
        if not data.startswith(b"PK"):
            raise UnsupportedFile("This file isn't a valid .docx document")
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                if sum(i.file_size for i in z.infolist()) > MAX_UNZIPPED_BYTES:
                    raise UnsupportedFile("This document expands to an unsafe size and was rejected")
                if "word/document.xml" not in z.namelist():
                    raise UnsupportedFile("This file isn't a valid .docx document")
        except zipfile.BadZipFile:
            raise UnsupportedFile("This file is damaged or isn't a valid .docx document") from None
    if ext in (".txt", ".md") and b"\x00" in data[:4096] and not data.startswith((b"\xff\xfe", b"\xfe\xff")):
        raise UnsupportedFile("This file looks binary, not text")


def _decode_text(data: bytes) -> str:
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="ignore")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="ignore")  # common for text saved by older Windows tools


_docling_converter = None
_docling_lock = threading.Lock()


def docling_available() -> bool:
    return importlib.util.find_spec("docling") is not None


def _get_docling_converter():
    """One converter per process: building it loads the layout models, which is slow."""
    global _docling_converter
    with _docling_lock:
        if _docling_converter is None:
            from docling.datamodel.base_models import InputFormat
            from docling.datamodel.pipeline_options import PdfPipelineOptions
            from docling.document_converter import DocumentConverter, PdfFormatOption

            opts = PdfPipelineOptions()
            opts.do_ocr = settings.docling_ocr
            opts.do_table_structure = True
            _docling_converter = DocumentConverter(
                format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=opts)})
        return _docling_converter


def _read_pdf_docling(data: bytes) -> str:
    """Layout-aware extraction (reading order across columns, tables). Raises if Docling can't produce text."""
    from docling.datamodel.base_models import DocumentStream
    from docling_core.types.doc import ContentLayer

    result = _get_docling_converter().convert(DocumentStream(name="resume.pdf", stream=io.BytesIO(data)))
    # Resumes often put the name and contact line in the page header; Docling files that under "furniture" and
    # leaves it out of the default export, so include it. Escaping is off so emails and "&" verify as-is.
    text = result.document.export_to_markdown(
        included_content_layers={ContentLayer.BODY, ContentLayer.FURNITURE},
        escape_underscores=False, escape_html=False)  # no "&amp;" for "&" (R&D, AT&T)
    if not text.strip():
        raise ValueError("Docling returned no text")
    return text


def _read_pdf(data: bytes) -> str:
    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        try:
            if not reader.decrypt(""):
                raise UnsupportedFile("This PDF is password-protected")
        except UnsupportedFile:
            raise
        except Exception:  # noqa: BLE001
            raise UnsupportedFile("This PDF is password-protected") from None
    if len(reader.pages) > settings.max_pdf_pages:
        raise UnsupportedFile(f"This PDF has {len(reader.pages)} pages; the limit is {settings.max_pdf_pages}")

    # Page limit and password checks above are shared, so Docling never sees a file pypdf would reject.
    # Encrypted-but-openable PDFs go to pypdf, which has already decrypted them.
    if settings.pdf_parser != "pypdf" and not reader.is_encrypted and docling_available():
        try:
            return _read_pdf_docling(data)
        except Exception:  # noqa: BLE001 - never fail a resume because the better parser did
            log.warning("Docling failed; falling back to pypdf", exc_info=True)
    elif settings.pdf_parser == "docling" and not docling_available():
        log.warning("PDF_PARSER=docling but docling isn't installed; using pypdf")
    return "\n".join((page.extract_text() or "") for page in reader.pages)


def _read_docx(data: bytes) -> str:
    doc = Document(io.BytesIO(data))
    parts = [p.text for p in doc.paragraphs]
    for table in doc.tables:
        for row in table.rows:
            parts.append(" | ".join(cell.text for cell in row.cells))
    return "\n".join(parts)


def extract_text(filename: str, data: bytes) -> str:
    """Extract plain text from PDF, DOCX or TXT bytes. Raises UnsupportedFile with a user-facing reason."""
    ext = Path(filename).suffix.lower()
    if ext == ".doc":
        raise UnsupportedFile("Legacy .doc is not supported; please save as .docx or PDF")
    if ext not in (".pdf", ".docx", ".txt", ".md"):
        raise UnsupportedFile(f"Unsupported file type: {ext or 'unknown'}")
    if not data:
        raise UnsupportedFile("The file is empty")
    _check_signature(ext, data)
    try:
        text = _read_pdf(data) if ext == ".pdf" else _read_docx(data) if ext == ".docx" else _decode_text(data)
    except UnsupportedFile:
        raise
    except Exception:  # noqa: BLE001
        log.warning("Couldn't parse %s", filename, exc_info=True)
        raise UnsupportedFile("The file is damaged and couldn't be read") from None

    text = _CONTROL.sub(" ", text).strip()
    if not text:
        raise UnsupportedFile("No extractable text (scanned image PDF?)")
    return text


# ------------------------------------------------------------------ GitHub profile links

# "github.com/<owner>[/<repo>]" not preceded by a host character (rejects gist.github.com, mygithub.com).
_GITHUB_RE = re.compile(
    # Capture the whole segment (length is validated by _USERNAME_RE) so over-long names aren't truncated.
    r"(?<![\w.-])(?:https?://)?(?:www\.)?github\.com/([A-Za-z0-9-]+)(?:/([A-Za-z0-9._-]{1,100}))?",
    re.IGNORECASE,
)
# GitHub usernames: alphanumerics and single hyphens, no leading/trailing hyphen.
_USERNAME_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$")
# First path segments that are GitHub pages, not users.
_RESERVED = {
    "about", "account", "apps", "blog", "collections", "contact", "customer-stories", "enterprise", "events",
    "explore", "features", "issues", "join", "login", "marketplace", "new", "notifications", "orgs",
    "organizations", "pricing", "pulls", "readme", "search", "security", "settings", "site", "sponsors",
    "team", "topics", "trending", "users", "codespaces", "copilot", "resources", "solutions", "signup",
}


def extract_links(filename: str, data: bytes) -> list[str]:
    """Hyperlink targets embedded in a PDF/DOCX (link text often hides the URL). Best effort."""
    ext = Path(filename).suffix.lower()
    links: list[str] = []
    try:
        if ext == ".pdf":
            for page in PdfReader(io.BytesIO(data)).pages:
                for annot in page.get("/Annots") or []:
                    action = annot.get_object().get("/A")
                    uri = action.get_object().get("/URI") if action else None
                    if uri:
                        links.append(str(uri))
        elif ext == ".docx":
            for rel in Document(io.BytesIO(data)).part.rels.values():
                if rel.reltype.endswith("/hyperlink") and rel.is_external:
                    links.append(rel.target_ref)
    except Exception:  # noqa: BLE001 - links are optional; never fail screening over them
        log.warning("Couldn't read hyperlinks from %s", filename, exc_info=True)
    return links


def find_github_username(text: str, links: Iterable[str] = ()) -> Optional[str]:
    """The candidate's GitHub username, or None.

    Profile links (github.com/<user>) win over repository links; embedded hyperlinks win over
    plain text; among repository links the most frequent owner wins.
    """
    profiles: list[str] = []
    owners: list[str] = []
    for source in (*links, text or ""):
        for m in _GITHUB_RE.finditer(source):
            user, repo = m.group(1), m.group(2)
            if user.lower() in _RESERVED or not _USERNAME_RE.match(user):
                continue
            (owners if repo else profiles).append(user)
    if profiles:
        return profiles[0]
    if owners:
        counts = Counter(o.lower() for o in owners)
        top = counts.most_common(1)[0][0]
        return next(o for o in owners if o.lower() == top)
    return None


def github_profile_url(username: str) -> str:
    return f"https://github.com/{username}"


def is_valid_github_username(username: str) -> bool:
    return bool(_USERNAME_RE.match(username or "")) and username.lower() not in _RESERVED
