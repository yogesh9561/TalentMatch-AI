# Docling in TalentMatch AI

Reference for how TalentMatch AI uses [Docling](https://github.com/docling-project/docling) for PDF text extraction.
Everything below is taken from the code in `backend/app/parsing.py`, `backend/app/config.py`,
`backend/.env.example` and `backend/requirements-docling.txt`. Items I could not confirm from the repo are marked
**(unverified)**.

## Contents

1. [Summary](#1-summary)
2. [Why Docling](#2-why-docling)
3. [Where it sits in the pipeline](#3-where-it-sits-in-the-pipeline)
4. [Configuration](#4-configuration)
5. [Installation and deployment](#5-installation-and-deployment)
6. [Code walkthrough](#6-code-walkthrough)
7. [Decision flow and fallback behavior](#7-decision-flow-and-fallback-behavior)
8. [Export settings explained](#8-export-settings-explained)
9. [Interaction with guardrails and agents](#9-interaction-with-guardrails-and-agents)
10. [Performance and resource notes](#10-performance-and-resource-notes)
11. [Failure modes](#11-failure-modes)
12. [Testing status](#12-testing-status)
13. [Operations and troubleshooting](#13-operations-and-troubleshooting)
14. [Limitations and recommendations](#14-limitations-and-recommendations)
15. [Quick reference](#15-quick-reference)

---

## 1. Summary

| Item | Value |
| --- | --- |
| Purpose | Layout-aware PDF to text conversion (columns, tables, reading order, optional OCR) |
| Applies to | PDF files only. DOCX uses `python-docx`, TXT/MD are decoded directly |
| Pinned version | `docling==2.158.0` (`requirements-docling.txt`) |
| Related packages in the venv | `docling-core 2.110.0`, `docling-parse 7.29.0`, `docling-ibm-models 4.0.5`, `rapidocr` |
| Default state | **Off.** `PDF_PARSER` defaults to `pypdf` |
| Where it runs | Local runs and container hosts. **Not** in the zip-based Lambdas |
| Output format | Markdown string, passed on as the resume (or JD) text |
| Safety net | Any Docling error falls back to `pypdf`. A resume never fails because of Docling |

## 2. Why Docling

`pypdf` reads text in the order objects appear in the PDF stream. For many resumes that is wrong:

- Two-column layouts get interleaved line by line (skills sidebar mixed into work history).
- Tables (skills matrices, education grids) lose their row and column structure.
- Header blocks (name, email, phone) can be dropped or misordered.

Docling analyses each page visually and structurally, then rebuilds reading order and tables. This gives the
Resume Agent cleaner input, which matters because the guardrails check extracted skills and contact details
against the raw text.

| Capability | pypdf | Docling |
| --- | --- | --- |
| Speed | Very fast | Slow (model inference) |
| Install size | Small | Several GB (PyTorch) |
| Reading order across columns | No | Yes |
| Table structure | No | Yes (`do_table_structure=True`) |
| OCR for scanned PDFs | No | Optional (`DOCLING_OCR=true`) |
| Fits a zip Lambda (250 MB) | Yes | No |

## 3. Where it sits in the pipeline

`extract_text()` is the single entry point for turning an uploaded file into text. Docling is one branch inside it.

```
Callers
  services.py  -> job description upload (line ~92) and per-candidate parsing (line ~428)
  chat.py      -> reading a candidate's resume for chat (line ~277)
        |
        v
extract_text(filename, data)                      parsing.py
  1. extension check (.doc rejected, unknown rejected)
  2. empty check
  3. _check_signature (real content must match extension)
  4. by extension:
       .pdf  -> _read_pdf
       .docx -> _read_docx
       .txt/.md -> _decode_text
  5. strip control characters, reject empty text
        |
        v
_read_pdf(data)
  a. open with pypdf
  b. decrypt with empty password, else "password-protected"
  c. page limit (settings.max_pdf_pages, default 30)
  d. Docling branch (if enabled, installed, not encrypted)
  e. otherwise pypdf text
```

Consequences worth knowing:

- Docling also processes **job description PDFs** and PDFs read by **chat**, not only resumes.
- File safety (signature, size, page limit, password) always runs first, so Docling never receives a file that
  pypdf would reject.
- `extract_links()` (GitHub link discovery from PDF annotations) still uses `pypdf`. Docling is not involved.

## 4. Configuration

Defined in `backend/app/config.py`, documented in `backend/.env.example`.

| Setting | Env var | Type / values | Default | Meaning |
| --- | --- | --- | --- | --- |
| `pdf_parser` | `PDF_PARSER` | `pypdf`, `docling`, `auto` | `pypdf` | Parser selection |
| `docling_ocr` | `DOCLING_OCR` | bool | `false` | OCR scanned pages. Downloads extra models on first use |
| `max_pdf_pages` | `MAX_PDF_PAGES` | int | `30` | Shared page limit, checked before Docling runs |

`PDF_PARSER` values in practice:

| Value | Docling installed | Docling not installed |
| --- | --- | --- |
| `pypdf` | Not used | Not used |
| `auto` | Used | pypdf, silently |
| `docling` | Used | pypdf, with a warning log |

With Docling installed, `auto` and `docling` behave identically. The only difference is the warning when it is
missing, so use `docling` when you want a misconfiguration to be visible in logs.

Example `.env`:

```bash
PDF_PARSER=docling
DOCLING_OCR=false
```

## 5. Installation and deployment

### Local

```bash
cd backend
.venv/bin/pip install -r requirements-docling.txt
```

`requirements-docling.txt` adds the PyTorch CPU wheel index (`--extra-index-url https://download.pytorch.org/whl/cpu`)
so you do not pull the CUDA build.

### Lambda

Docling is deliberately excluded from the Lambda bundle. Per the comment in `requirements-docling.txt`, it pulls
in PyTorch (several GB), far above Lambda's 250 MB zip limit. On Lambda, `PDF_PARSER` stays `pypdf`. If Docling
is absent, `docling_available()` returns false and the code uses `pypdf` regardless of the setting.

### Options if you want Docling in AWS

- Run the worker as a container image Lambda (10 GB image limit). **(unverified: cold start and memory cost)**
- Run the API and worker on a container host such as ECS or Fargate.
- Keep Lambda on `pypdf` and use Docling only for local or batch re-parsing.

### First-run model downloads

Building the converter loads layout and table models, and they are fetched on first use. With
`DOCLING_OCR=true`, OCR models are downloaded too. Plan for network access on first run, or pre-warm the model
cache in the image. **(unverified: exact cache path and sizes for 2.158.0)**

## 6. Code walkthrough

All code is in `backend/app/parsing.py`.

### 6.1 Availability check

```python
def docling_available() -> bool:
    return importlib.util.find_spec("docling") is not None
```

Checks that the package can be found without importing it. Importing Docling is expensive, so this keeps the
Lambda path cheap. All Docling imports are inside functions for the same reason.

### 6.2 Converter singleton

```python
_docling_converter = None
_docling_lock = threading.Lock()

def _get_docling_converter():
    with _docling_lock:
        if _docling_converter is None:
            opts = PdfPipelineOptions()
            opts.do_ocr = settings.docling_ocr
            opts.do_table_structure = True
            _docling_converter = DocumentConverter(
                format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=opts)})
        return _docling_converter
```

- One `DocumentConverter` per process, because construction loads the models.
- The lock makes first creation safe when several resumes start at once (`MAX_CONCURRENCY` defaults to 4 in
  local mode).
- Options are read once. Changing `DOCLING_OCR` requires a process restart.
- Only `InputFormat.PDF` is registered. Docling can handle other formats, but this app does not route them to it.

### 6.3 Conversion

```python
def _read_pdf_docling(data: bytes) -> str:
    result = _get_docling_converter().convert(
        DocumentStream(name="resume.pdf", stream=io.BytesIO(data)))
    text = result.document.export_to_markdown(
        included_content_layers={ContentLayer.BODY, ContentLayer.FURNITURE},
        escape_underscores=False, escape_html=False)
    if not text.strip():
        raise ValueError("Docling returned no text")
    return text
```

- Input is an in-memory `DocumentStream`, so nothing is written to disk. The name `resume.pdf` is a fixed
  label used for format detection.
- Output is Markdown (headings, lists, pipe tables), not plain text.
- Empty output raises, which triggers the pypdf fallback.

### 6.4 Selection and fallback inside `_read_pdf`

```python
if settings.pdf_parser != "pypdf" and not reader.is_encrypted and docling_available():
    try:
        return _read_pdf_docling(data)
    except Exception:
        log.warning("Docling failed; falling back to pypdf", exc_info=True)
elif settings.pdf_parser == "docling" and not docling_available():
    log.warning("PDF_PARSER=docling but docling isn't installed; using pypdf")
return "\n".join((page.extract_text() or "") for page in reader.pages)
```

The broad `except Exception` is intentional (marked `noqa: BLE001`): the better parser must never be the reason
a resume fails.

## 7. Decision flow and fallback behavior

```
PDF bytes
  |
  v
signature ok? -- no --> UnsupportedFile "isn't a valid PDF"
  |
  v
encrypted and cannot open with empty password? -- yes --> UnsupportedFile "password-protected"
  |
  v
pages > max_pdf_pages? -- yes --> UnsupportedFile "N pages; the limit is M"
  |
  v
PDF_PARSER != pypdf AND not encrypted AND docling installed?
  |-- no --> pypdf text
  |-- yes --> Docling convert
                |-- text found --> return Markdown
                |-- exception or empty --> log warning, pypdf text
  |
  v
text empty after cleanup? -- yes --> UnsupportedFile "No extractable text (scanned image PDF?)"
```

Notes:

- Encrypted PDFs that open with an empty password are sent to pypdf, which has already decrypted them.
  Docling would not receive the decrypted content.
- Control characters are stripped from Docling output the same as from pypdf output (in `extract_text`).
- The user never sees a Docling-specific error. At worst they see the standard "No extractable text" message.

## 8. Export settings explained

| Argument | Value | Reason (from the code comments) |
| --- | --- | --- |
| `included_content_layers` | `BODY` and `FURNITURE` | Resumes often put the name and contact line in the page header. Docling classifies that as furniture and omits it from the default export. Without this, the candidate name and email can go missing |
| `escape_underscores` | `False` | Keeps emails like `jane_doe@x.com` intact so they can be verified against the text |
| `escape_html` | `False` | Avoids `&amp;` for `&` in text like R&D or AT&T |

Trade-off: including furniture can also include repeated page headers and footers (page numbers, "Confidential").
**(unverified: how often this shows up in real resumes)**

## 9. Interaction with guardrails and agents

Docling output feeds the same downstream path as pypdf output, so the guardrails apply unchanged:

- `ground_skills` and `verify_contact` check Resume Agent output against the raw text. Preserving emails and
  ampersands (section 8) exists to keep these checks reliable.
- `verify_assessments` and `evidence_overlap` check Matching Agent evidence against the resume text.
- `detect_injection` and `sanitize_for_model` run on the text regardless of parser.

Differences to be aware of when Docling is on:

- The text now contains Markdown syntax (`#`, `**`, `|` table separators). Agents handle this well, but evidence
  matching compares words, so pipe characters and header markers are noise at worst. **(unverified: no test
  measures the effect on overlap scores)**
- Table content appears as `| a | b |` rows, similar to how `_read_docx` formats tables (`" | ".join(...)`), so
  PDF and DOCX resumes now look alike to the agents.
- Accuracy numbers in `backend/eval/results/` were not checked here. Re-run the evaluation harness with
  `PDF_PARSER=docling` before relying on it for scoring-sensitive deployments.

## 10. Performance and resource notes

- **Cold start:** the first Docling call in a process builds the converter and loads models. This is the
  slowest call. Later calls reuse it.
- **Per-resume cost:** much higher than pypdf because each page runs layout and table models on CPU.
  **(unverified: no benchmark in the repo; measure with your own resumes)**
- **Memory:** model weights stay resident for the process lifetime.
- **Concurrency:** the lock protects creation only. `convert()` is called without a lock, so with
  `MAX_CONCURRENCY=4` up to four conversions can run at once in one process. Whether the shared converter is
  safe and efficient under that load **(unverified)** is worth testing. If you see errors or slowdowns, lower
  `MAX_CONCURRENCY` when Docling is on.
- **CPU build of PyTorch:** installed via the CPU index. No GPU is used.

## 11. Failure modes

| Situation | What happens | User impact |
| --- | --- | --- |
| Docling not installed, `PDF_PARSER=docling` | Warning log, pypdf used | None |
| Docling not installed, `PDF_PARSER=auto` | pypdf used silently | None |
| Model download fails (offline first run) | Exception, warning with stack trace, pypdf used | None, but quality drops |
| Docling crashes on a malformed PDF | Warning, pypdf used | None |
| Docling returns empty text | `ValueError`, pypdf used | None |
| Scanned PDF, `DOCLING_OCR=false` | Docling gives little or no text, pypdf also empty | "No extractable text (scanned image PDF?)" |
| Scanned PDF, `DOCLING_OCR=true` | OCR runs, text recovered | Slower first run |
| Password-protected PDF | Rejected before Docling | "password-protected" |
| Too many pages | Rejected before Docling | "N pages; the limit is M" |

Important: because failures fall back silently, a broken Docling install looks like a working system. Watch the
`Docling failed; falling back to pypdf` log line (logger name `parsing`).

## 12. Testing status

- `backend/tests/test_parsing_security.py` covers file validation, DOCX, text encodings, zip bombs, passwords,
  page limits and empty PDFs. These run against the default parser, `pypdf`.
- There are **no tests that exercise the Docling branch** (searched `backend/tests` and `backend/eval` for
  `docling` and `pdf_parser`).

Suggested tests to add:

1. `PDF_PARSER=docling` with Docling monkeypatched to raise, then assert the pypdf text is returned and a warning
   is logged.
2. `PDF_PARSER=docling` with `docling_available` patched to false, then assert pypdf and the warning.
3. `PDF_PARSER=auto` with an encrypted-but-openable PDF, then assert the Docling path is skipped.
4. A two-column sample PDF (marked as needing Docling installed), then assert reading order.
5. Empty Docling output, then assert fallback.

## 13. Operations and troubleshooting

### Enable and confirm

```bash
cd backend
.venv/bin/pip install -r requirements-docling.txt
echo "PDF_PARSER=docling" >> .env
.venv/bin/uvicorn app.main:app --reload --port 8000
```

Confirm it is active by uploading a two-column resume and checking the extracted text order, or by checking that
no `falling back to pypdf` warning appears.

### Quick check from a shell

```bash
cd backend
PDF_PARSER=docling .venv/bin/python -c "
from app.parsing import extract_text, docling_available
print('docling installed:', docling_available())
print(extract_text('cv.pdf', open('sample.pdf','rb').read())[:800])
"
```

### Common problems

| Symptom | Likely cause | Action |
| --- | --- | --- |
| Log: `PDF_PARSER=docling but docling isn't installed` | Package missing in the active venv | Install `requirements-docling.txt` into the venv you run |
| Log: `Docling failed; falling back to pypdf` | Model download or runtime error | Read the stack trace in the log. Check network and disk |
| Very slow first upload | Converter and models loading | Expected. Pre-warm with a startup call |
| Missing candidate name in text | Not applicable now (furniture is included). If it still happens, check the PDF | Test the file directly |
| Garbled or duplicated headers | Furniture layer included | Consider filtering repeated lines |
| Scanned PDFs rejected | OCR disabled | Set `DOCLING_OCR=true` and restart |
| Lambda deploy size error | Docling added to Lambda requirements | Keep it out of `requirements-lambda.txt` |

## 14. Limitations and recommendations

Limitations:

- Not available on the current zip Lambda deployment, so production on Lambda uses pypdf.
- PDF only. DOCX and TXT never reach Docling.
- Converter options (OCR flag) are fixed per process.
- Fallbacks are silent to the user, and no metric records which parser ran.
- Docling code path has no automated tests.
- Hyperlink extraction does not use Docling.

Recommendations, in priority order:

1. Add the tests in section 12.
2. Log or emit a metric for which parser produced the text (for example a `PdfParser` dimension in the
   `TalentMatch` EMF namespace) so fallbacks are visible.
3. Run `eval.run_eval` once with each parser and compare ranking and band accuracy before changing the default.
4. Test concurrent conversions with `MAX_CONCURRENCY` at 4 and decide whether to serialize `convert()`.
5. If you want Docling in AWS, evaluate a container-image worker rather than growing the zip bundle.
6. Pre-warm the converter at process start in container deployments to avoid a slow first request.

## 15. Quick reference

```text
Files:      backend/app/parsing.py          (_get_docling_converter, _read_pdf_docling, _read_pdf)
            backend/app/config.py           (pdf_parser, docling_ocr, max_pdf_pages)
            backend/.env.example            (PDF_PARSER, DOCLING_OCR)
            backend/requirements-docling.txt (docling==2.158.0, CPU PyTorch index)
Install:    .venv/bin/pip install -r requirements-docling.txt
Enable:     PDF_PARSER=docling   (or auto)
OCR:        DOCLING_OCR=true     (scanned PDFs, extra downloads)
Fallback:   any exception or empty text -> pypdf, logged as "Docling failed; falling back to pypdf"
Not for:    Lambda zip bundle, DOCX, TXT, link extraction
```
