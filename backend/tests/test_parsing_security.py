"""Hostile and broken input: everything must end in a clear UnsupportedFile, never a crash or a hang."""
import io
import zipfile

import pytest
from docx import Document
from pypdf import PdfWriter
from reportlab.pdfgen import canvas

from app import parsing
from app.config import settings
from app.parsing import UnsupportedFile, extract_text


def make_pdf(pages=1, text="Senior Python engineer with AWS experience") -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf)
    for i in range(pages):
        c.drawString(72, 720, f"{text} page {i + 1}")
        c.showPage()
    c.save()
    return buf.getvalue()


def make_docx(text="Senior Python engineer") -> bytes:
    d = Document()
    d.add_paragraph(text)
    t = d.add_table(rows=1, cols=2)
    t.rows[0].cells[0].text, t.rows[0].cells[1].text = "Skill", "Python"
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


# ---------------------------------------------------------------- valid files

def test_pdf_text_extracted():
    assert "Senior Python engineer" in extract_text("cv.pdf", make_pdf())


def test_docx_text_and_tables_extracted():
    out = extract_text("cv.docx", make_docx())
    assert "Senior Python engineer" in out and "Skill | Python" in out


def test_extension_case_is_ignored():
    assert extract_text("CV.PDF", make_pdf())


# ---------------------------------------------------------------- text encodings

@pytest.mark.parametrize("raw,expected", [
    ("Café résumé Python".encode("utf-8"), "Café résumé"),
    ("\ufeffPython dev".encode("utf-8"), "Python dev"),           # BOM
    ("Python dev".encode("utf-16"), "Python dev"),                 # UTF-16 with BOM
    ("Café résumé".encode("cp1252"), "Caf"),                       # legacy Windows text still readable
])
def test_text_encodings(raw, expected):
    assert expected in extract_text("cv.txt", raw)


def test_control_characters_are_stripped():
    out = extract_text("cv.txt", b"Python\x07\x1b\x0c dev")
    assert "\x07" not in out and "\x1b" not in out and "Python" in out and "dev" in out


def test_binary_masquerading_as_text_rejected():
    with pytest.raises(UnsupportedFile, match="binary"):
        extract_text("cv.txt", b"\x00\x01\x02" * 100)


# ---------------------------------------------------------------- empty / wrong type

@pytest.mark.parametrize("name,data,msg", [
    ("cv.txt", b"", "empty"),
    ("cv.txt", b"   \n\t ", "No extractable text"),
    ("cv.doc", b"anything", "Legacy .doc"),
    ("cv.exe", b"MZ", "Unsupported file type"),
    ("cv", b"text", "Unsupported file type"),
    ("cv.png", b"\x89PNG", "Unsupported file type"),
])
def test_unsupported_or_empty(name, data, msg):
    with pytest.raises(UnsupportedFile, match=msg):
        extract_text(name, data)


# ---------------------------------------------------------------- disguised / damaged files

def test_executable_renamed_to_pdf_rejected():
    with pytest.raises(UnsupportedFile, match="valid PDF"):
        extract_text("cv.pdf", b"MZ\x90\x00" + b"\x00" * 200)


def test_text_renamed_to_docx_rejected():
    with pytest.raises(UnsupportedFile, match="valid .docx"):
        extract_text("cv.docx", b"just some plain text pretending to be a document")


def test_truncated_pdf_reports_damage_not_a_stack_trace():
    with pytest.raises(UnsupportedFile):
        extract_text("cv.pdf", make_pdf()[:60])


def test_damaged_docx_zip_rejected():
    with pytest.raises(UnsupportedFile):
        extract_text("cv.docx", b"PK\x03\x04" + b"garbage" * 20)


def test_zip_without_document_xml_rejected():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("hello.txt", "hi")
    with pytest.raises(UnsupportedFile, match="valid .docx"):
        extract_text("cv.docx", buf.getvalue())


def test_zip_bomb_rejected(monkeypatch):
    monkeypatch.setattr(parsing, "MAX_UNZIPPED_BYTES", 10_000)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("word/document.xml", "0" * 1_000_000)  # tiny on disk, huge when expanded
    assert len(buf.getvalue()) < 5_000
    with pytest.raises(UnsupportedFile, match="unsafe size"):
        extract_text("cv.docx", buf.getvalue())


# ---------------------------------------------------------------- PDF limits

def test_password_protected_pdf_rejected():
    w = PdfWriter()
    w.add_blank_page(200, 200)
    w.encrypt("secret")
    buf = io.BytesIO()
    w.write(buf)
    with pytest.raises(UnsupportedFile, match="password"):
        extract_text("cv.pdf", buf.getvalue())


def test_too_many_pages_rejected(monkeypatch):
    monkeypatch.setattr(settings, "max_pdf_pages", 2)
    assert extract_text("cv.pdf", make_pdf(2))
    with pytest.raises(UnsupportedFile, match="3 pages; the limit is 2"):
        extract_text("cv.pdf", make_pdf(3))


def test_image_only_pdf_reports_no_text():
    w = PdfWriter()
    w.add_blank_page(200, 200)
    buf = io.BytesIO()
    w.write(buf)
    with pytest.raises(UnsupportedFile, match="No extractable text"):
        extract_text("scan.pdf", buf.getvalue())


# ---------------------------------------------------------------- link extraction is best effort

def test_extract_links_never_raises_on_garbage():
    assert parsing.extract_links("cv.pdf", b"not a pdf") == []
    assert parsing.extract_links("cv.docx", b"not a docx") == []
    assert parsing.extract_links("cv.txt", b"x") == []
