"""Checks that keep the AI agents honest. All deterministic, no model calls.

  - verify what the Resume Agent extracted against the raw resume text (no invented skills/contact details)
  - verify the Matching Agent's claims ("the resume shows X") against the resume text
  - remove personal details that must not influence scoring
  - detect resumes that try to give the AI instructions
  - flag results a human should double-check
"""
from __future__ import annotations

import datetime as dt
import re
from typing import Optional

from .schemas import (
    EducationItem, QualityFlag, RequirementAssessment, ResumeProfile,
)

# ------------------------------------------------------------------ text normalisation

_NON_ALNUM = re.compile(r"[^a-z0-9+#]+")
_STOP = frozenset(
    "the and for with from that this have has had was were are been into over per via using use used "
    "work worked working experience years year including strong good very more most also able across "
    "within their they them his her our your you who which what when where while than then such".split()
)
# Common short forms -> canonical, so "k8s" in a resume satisfies "Kubernetes" in a job description.
ALIASES = {
    "js": "javascript", "ts": "typescript", "k8s": "kubernetes", "postgres": "postgresql", "psql": "postgresql",
    "ml": "machine learning", "nodejs": "node js", "node": "node js", "reactjs": "react", "vuejs": "vue",
    "golang": "go", "gcp": "google cloud", "tf": "terraform", "ci cd": "cicd", "ci/cd": "cicd", "mongo": "mongodb",
    "dl": "deep learning", "nlp": "natural language processing", "aws": "amazon web services",
}


# Using the specific technology is evidence of the general skill.
IMPLIED_BY = {
    "sql": ("postgresql", "postgres", "mysql", "mariadb", "sqlite", "oracle", "sql server", "mssql", "redshift", "aurora", "t-sql", "plsql"),
    # "lambda", "ecs", "rds", "sns" are left out on purpose: a Python lambda or another vendor's ECS is not AWS.
    "aws": ("s3", "dynamodb", "ec2", "eks", "sqs", "cloudformation", "cloudwatch", "amazon web services", "aws lambda"),
    "amazon web services": ("aws", "s3", "dynamodb", "ec2", "aws lambda"),
    "kubernetes": ("eks", "gke", "aks", "helm", "k8s"),
    "javascript": ("typescript", "node js", "nodejs", "react", "vue", "angular"),
    "nosql": ("dynamodb", "mongodb", "cassandra", "couchdb", "redis"),
    "docker": ("dockerfile", "docker compose", "containerised", "containerized"),
    "ci cd": ("github actions", "jenkins", "gitlab ci", "circleci", "codepipeline", "cicd"),
    "rest api": ("restful", "rest apis", "rest api design"),
    "rest api design": ("restful", "rest apis", "rest api"),
}


def norm(text: str) -> str:
    t = _NON_ALNUM.sub(" ", (text or "").lower()).strip()
    return re.sub(r"\s+", " ", t)


def _canon(text: str) -> str:
    n = norm(text)
    return " ".join(ALIASES.get(w, w) for w in n.split()) if n not in ALIASES else ALIASES[n]


def _forms(term: str) -> set[str]:
    base = norm(term)
    return {f for f in (base, _canon(term), base.replace(" ", ""), _canon(term).replace(" ", "")) if f}


# Skills whose name is also an everyday word or a single letter. A bare, case-insensitive hit ("go to market",
# "R&D", "Vitamin C") proves nothing, so these only count when written in their proper casing AND used like a
# technology (in a list, after "in/using/with", or before "developer/services/code").
AMBIGUOUS = {"go": ("Go",), "r": ("R",), "c": ("C",), "swift": ("Swift",), "rust": ("Rust",),
             "spark": ("Spark",), "dart": ("Dart",)}
_AMBIG_PREV = frozenset("in using with and or of for via used use on wrote built written coded code apache "
                        "learned developed develop programming".split())
_AMBIG_NEXT = frozenset("programming language developer development code coding scripts scripting services "
                        "libraries library framework projects project backend microservices apis api engineer "
                        "applications application".split())
# "no experience with X", "never used X", "without X" and "want to learn X" are not evidence of X.
_NEGATION = re.compile(
    r"(?:\bno\b|\bnot(?!\s+only)\b|\bnever\b|\bwithout\b|\black(?:s|ing)?\b|\bzero\b|\bnone\b|n't\b|\bunfamiliar\b)"
    r"(?:\W+\w+){0,3}\W*$")
_INTENT = re.compile(
    r"\b(?:want|wants|wish|hope|hoping|plan|plans|planning|aim|aiming|eager|keen|interested|looking)\b"
    r"(?:\W+\w+){0,4}?\W+(?:to\s+)?(?:learn|learning|explore|exploring|study|studying)\b(?:\W+\w+){0,2}\W*$")


class ResumeText:
    """Pre-computed lookups over the raw resume text."""

    def __init__(self, text: str):
        self.raw = text or ""
        n = norm(self.raw)
        self.norm = f" {n} "
        canon = _canon(self.raw)
        self.canon = f" {canon} "
        words = n.split()
        canon_words = canon.split()
        self.tokens = set(words) | set(canon_words)
        # Two neighbouring words written apart that a term spells together: "Node JS" for "Node.js" -> "nodejs".
        self.glued = {a + b for ws in (words, canon_words) for a, b in zip(ws, ws[1:])}
        self._lower = self.raw.lower()

    def _present(self, term: str) -> bool:
        for f in _forms(term):
            if f" {f} " in self.norm or f" {f} " in self.canon:
                return True
            if " " not in f and len(f) >= 4 and f in self.glued:
                return True
        return False

    def _ambiguous_ok(self, term: str, surfaces: tuple[str, ...]) -> bool:
        if _canon(term) == "go" and re.search(r"\bgolang\b", self.raw, re.I):
            return True
        for surface in surfaces:
            pat = re.compile(rf"(?<![\w+#.]){re.escape(surface)}(?![\w+#])")
            for m in pat.finditer(self.raw):
                after = self.raw[m.end():m.end() + 30]
                if re.match(r"\s*&", after):                       # R&D
                    continue
                before = self.raw[max(0, m.start() - 30):m.start()]
                if re.match(r"\s*[,/|•;·)]", after) or re.search(r"[,/|•;·(:]\s*$", before):
                    return True                                    # part of a list of technologies
                prev_w = re.findall(r"[A-Za-z]+", before)[-1:]
                next_w = re.findall(r"[A-Za-z]+", after)[:1]
                if (prev_w and prev_w[0].lower() in _AMBIG_PREV) or (next_w and next_w[0].lower() in _AMBIG_NEXT):
                    return True
        return False

    def _all_negated(self, term: str) -> bool:
        """True when the term occurs, but every occurrence is negated ("no experience with X") or only an
        intention ("want to learn X"). Unknown (found only through an alias) counts as not negated."""
        variants = {term.lower().strip(), norm(term), _canon(term)} - {""}
        starts = []
        for v in variants:
            body = r"[\s._/-]*".join(re.escape(p) for p in v.split()) if " " in v else re.escape(v)
            starts += [m.start() for m in re.finditer(rf"(?<![a-z0-9+#]){body}(?![a-z0-9+#])", self._lower)]
        if not starts:
            return False
        for st in starts:
            window = self._lower[max(0, st - 80):st]
            window = re.split(r"[.!?;\n]", window)[-1]
            if not (_NEGATION.search(window) or _INTENT.search(window)):
                return False
        return True

    def _mentions_exact(self, term: str) -> bool:
        if not self._present(term):
            return False
        surfaces = AMBIGUOUS.get(_canon(term))
        if surfaces is not None:
            return self._ambiguous_ok(term, surfaces)
        return not self._all_negated(term)

    def mentions(self, term: str) -> bool:
        """The phrase appears as whole words (never as part of a longer word: 'Java' is not in 'JavaScript'),
        or a technology that clearly implies it does ('PostgreSQL' shows SQL, 'S3' shows AWS). Negated or
        merely intended use ("no experience with X", "want to learn X") and everyday-word look-alikes
        ("go to market", "R&D") don't count."""
        if self._mentions_exact(term):
            return True
        return any(self._mentions_exact(i) for i in IMPLIED_BY.get(norm(term), ()))


def evidence_overlap(evidence: str, rt: ResumeText) -> float:
    words = [w for w in _canon(evidence).split() if len(w) > 2 and w not in _STOP]
    if not words:
        return 0.0
    if len(words) == 1:  # a one-word quote (a tool name) is fine, as long as the resume really says it
        return 1.0 if words[0] in rt.tokens else 0.0
    return sum(1 for w in words if w in rt.tokens) / len(words)


# ------------------------------------------------------------------ compound requirements

# Job descriptions often word a requirement as "SQL databases, ideally PostgreSQL" or "AWS (Lambda, S3 or similar)".
# Such a phrase never appears verbatim in a resume, so it is split into the terms a resume could actually contain.
_SPLIT = re.compile(r"[,;/()\[\]]|\b(?:or|and|ideally|preferably|similar|such as|e\.g\.?|i\.e\.?|including|like|plus|etc)\b", re.I)
_GENERIC = frozenset(
    "database databases experience knowledge strong hands handson proficiency proficient skills skill development design "
    "systems system services tools tool platform platforms technologies technology understanding familiarity solid good "
    "excellent working practical commercial years year level advanced basic".split()
)


def requirement_terms(requirement: str) -> list[str]:
    """The phrase itself plus the technical terms inside it ("AWS (Lambda, S3)" -> aws lambda s3)."""
    terms = [requirement]
    for part in _SPLIT.split(requirement):
        part = part.strip(" .:-")
        if not part:
            continue
        terms.append(part)
        terms.extend(_content_words(part))
    seen, out = set(), []
    for t in terms:
        k = norm(t)
        if k and k not in seen:
            seen.add(k)
            out.append(t)
    return out


def _content_words(part: str) -> list[str]:
    return [w for w in norm(part).split() if w not in _GENERIC and w not in _STOP and len(w) > 1]


def _requirement_groups(requirement: str) -> list[tuple[list[str], int]]:
    """Alternatives that each satisfy the requirement: (terms, how many of them must appear).

    The whole phrase, or any comma/"or"-separated part, counts on its own. Inside one part the technical words
    must mostly appear together: "REST API design" needs both "REST" and "API" (a lone "API" is not REST), while
    "Experience building REST APIs" needs two of its three words."""
    groups: list[tuple[list[str], int]] = [([requirement], 1)]
    for part in _SPLIT.split(requirement):
        part = part.strip(" .:-")
        if not part:
            continue
        groups.append(([part], 1))
        words = _content_words(part)
        if words:
            groups.append((words, 1 if len(words) == 1 else -(-len(words) * 6 // 10)))  # ceil(60%)
    return groups


def mentions_requirement(rt: ResumeText, requirement: str) -> bool:
    return any(sum(rt.mentions(t) for t in terms) >= need for terms, need in _requirement_groups(requirement))


# ------------------------------------------------------------------ matching claims

def verify_assessments(items: list[RequirementAssessment], rt: ResumeText) -> tuple[list[RequirementAssessment], int]:
    """Downgrades "met"/"partial" claims the resume text doesn't support to "not_met". Returns (items, n_downgraded).

    A claim is supported when the requirement (or a technical term inside it) appears in the resume, or the quoted
    evidence does.
    """
    downgraded = 0
    out = []
    for a in items:
        if a.status == "not_met":
            out.append(a)
            continue
        supported = mentions_requirement(rt, a.requirement) or evidence_overlap(a.evidence, rt) >= 0.5
        if supported:
            out.append(a)
        else:
            downgraded += 1
            out.append(a.model_copy(update={"status": "not_met", "verified": False}))
    return out, downgraded


# ------------------------------------------------------------------ "listed" is not "shown"

_SKILL_HEADING = re.compile(
    r"^\s*#*\s*(?:technical\s+|key\s+|core\s+|professional\s+)?(?:skills|technologies|tech\s+stack|tools|competencies|expertise|"
    r"proficiency|skills\s*(?:&|and)\s*\w+)\s*:?\s*$", re.I)
_OTHER_HEADING = re.compile(
    r"^\s*#*\s*(?:work\s+)?(?:experience|employment|education|projects?|summary|profile|certifications?|work\s+history|"
    r"languages|interests|references|achievements|awards|publications|objective|about)\b.{0,25}$", re.I)
_WORK_HEADING = re.compile(
    r"^\s*#*\s*(?:work\s+|professional\s+)?(?:experience|employment|work\s+history|projects?)\b.{0,25}$", re.I)
_INLINE_SKILLS = re.compile(r"^\s*(?:technical\s+|key\s+|core\s+)?(?:skills|technologies|tech\s+stack|tools)\s*:", re.I)


def strip_skill_sections(text: str) -> str:
    """The resume without its 'Skills' list, so only skills shown in real work, projects or education remain.
    A "Technologies: ..." line inside a job or project is kept: it says what that work was built with."""
    kept, skipping, in_work = [], False, False
    for line in text.splitlines():
        if _SKILL_HEADING.match(line):
            skipping, in_work = True, False
            continue
        if _OTHER_HEADING.match(line) or (line.strip().isupper() and 2 <= len(line.strip()) <= 40):
            skipping = False
            in_work = bool(_WORK_HEADING.match(line))
        if skipping or (_INLINE_SKILLS.match(line) and not in_work):
            continue
        kept.append(line)
    return "\n".join(kept)


def verify_demonstrated(items: list[RequirementAssessment], text: str) -> tuple[list[RequirementAssessment], int]:
    """A skill that only appears in a skills list gets partial, not full, credit. Keyword-stuffed resumes can't
    score as if they had done the work. Returns (items, n_listed_only)."""
    rt = ResumeText(strip_skill_sections(text))
    listed_only = 0
    out = []
    for a in items:
        if a.status != "met" or a.kind == "must_have":
            out.append(a)
            continue
        shown = mentions_requirement(rt, a.requirement) or evidence_overlap(a.evidence, rt) >= 0.5
        if shown:
            out.append(a)
        else:
            listed_only += 1
            out.append(a.model_copy(update={"status": "partial", "demonstrated": False}))
    return out, listed_only


# ------------------------------------------------------------------ "N+ years" requirements are arithmetic

_YEARS = re.compile(r"(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?)\b", re.I)
_FILLER = frozenset(
    "of in a an the as at least minimum experience professional relevant industry working work backend back end software "
    "development engineering developer engineer hands on commercial related field role roles total overall with and or".split()
)


def years_required(requirement: str) -> Optional[float]:
    """5 for "5+ years of backend development experience"; None if the requirement is about anything more specific
    (e.g. "5+ years of Python"), which the model has to judge."""
    m = _YEARS.search(requirement)
    if not m:
        return None
    rest = [w for w in norm(_YEARS.sub(" ", requirement)).split() if w not in _FILLER]
    return float(m.group(1)) if not rest else None


def apply_years_requirements(items: list[RequirementAssessment], candidate_years: float,
                             relevance: str) -> list[RequirementAssessment]:
    """Decides generic "N years of experience" must-haves by comparing numbers, not by asking the model."""
    out = []
    for a in items:
        needed = years_required(a.requirement) if a.kind == "must_have" else None
        if needed is None or needed <= 0:
            out.append(a)
            continue
        if candidate_years >= needed:
            status = "met" if relevance in ("strong", "good") else "partial"
        elif candidate_years >= 0.6 * needed:
            status = "partial"
        else:
            status = "not_met"
        evidence = f"{candidate_years:g} years of experience found in the resume (needs {needed:g})" if status != "not_met" else ""
        out.append(a.model_copy(update={"status": status, "evidence": evidence, "verified": True}))
    return out


# ------------------------------------------------------------------ extraction checks

_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_PHONE = re.compile(r"(?<!\d)(?:\+?\d[\d\s().-]{7,17}\d)(?!\d)")
_YEAR = re.compile(r"\b(19[7-9]\d|20[0-4]\d)\b")
_PRESENT = re.compile(r"\b(present|current|currently|now|till date|to date|ongoing)\b", re.I)


def _digits(s: str) -> str:
    return re.sub(r"\D", "", s)


def verify_contact(resume: ResumeProfile, text: str) -> list[str]:
    """Replaces an email/phone the model made up with the one actually in the text (or empty). Returns notes."""
    notes = []
    emails = _EMAIL.findall(text)
    if resume.email and resume.email.strip().lower() not in {e.lower() for e in emails}:
        resume.email = emails[0] if emails else ""
        notes.append("email")
    elif not resume.email and emails:
        resume.email = emails[0]
    phones = [p.strip() for p in _PHONE.findall(text) if 9 <= len(_digits(p)) <= 15]
    text_digits = _digits(text)
    if resume.phone and _digits(resume.phone) and _digits(resume.phone) not in text_digits:
        resume.phone = phones[0] if phones else ""
        notes.append("phone")
    elif not resume.phone and phones:
        resume.phone = phones[0]
    return notes


def ground_skills(resume: ResumeProfile, rt: ResumeText) -> list[str]:
    """Drops skills that never appear in the resume, de-duplicates the rest. Returns the dropped skills."""
    kept, dropped, seen = [], [], set()
    for s in resume.skills:
        key = norm(s)
        if not key or key in seen:
            continue
        seen.add(key)
        (kept if rt.mentions(s) else dropped).append(s.strip())
    resume.skills = kept
    return dropped


def sane_years(resume: ResumeProfile, text: str, today: Optional[dt.date] = None) -> Optional[str]:
    """Caps total experience at what the dates in the resume can support. Returns a note if it changed."""
    today = today or dt.date.today()
    claimed = float(resume.total_years_experience or 0)
    if claimed < 0:
        resume.total_years_experience = 0
        return "negative experience set to 0"
    years = [int(y) for y in _YEAR.findall(text) if int(y) <= today.year]
    if not years:
        limit = 50.0
    else:
        last = today.year if _PRESENT.search(text) else max(years)
        limit = float(max(last - min(years), 0)) + 1.0  # inclusive of both calendar years
    limit = min(limit, 50.0)
    if claimed > limit + 0.5:
        resume.total_years_experience = limit
        return f"experience reduced from {claimed:g} to {limit:g} years to match the dates in the resume"
    return None


# ------------------------------------------------------------------ experience computed from dates

_MON = (r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|"
        r"oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)")
_MONTH_NUM = {m: i for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split(), 1)}
_RANGE_SPLIT = re.compile(r"\s*(?:-|–|—|\bto\b|\buntil\b|\btill\b)\s*", re.I)


def _point(part: str, today: dt.date, is_end: bool) -> Optional[tuple[int, bool]]:
    """One end of a date range as (month index, month_precise). Month index = year*12 + month-1."""
    if _PRESENT.search(part):
        return today.year * 12 + today.month - 1, True
    m = re.search(rf"\b({_MON})\.?,?\s*((?:19|20)\d\d)\b", part, re.I)
    if m:
        return int(m.group(2)) * 12 + _MONTH_NUM[m.group(1)[:3].lower()] - 1, True
    m = re.search(r"\b(\d{1,2})\s*[/.]\s*((?:19|20)\d\d)\b", part)
    if m and 1 <= int(m.group(1)) <= 12:
        return int(m.group(2)) * 12 + int(m.group(1)) - 1, True
    m = re.search(r"\b((?:19|20)\d\d)\b", part)
    if m:
        return int(m.group(1)) * 12, False
    return None


def parse_span(duration: str, text: str, today: dt.date) -> Optional[tuple[int, int]]:
    """A duration like "Jan 2020 - Mar 2023" or "2019 - Present" as (start, end) month indexes, or None when it
    can't be read with confidence. Every year in it must really appear in the resume text, so a duration the model
    made up is ignored."""
    years = re.findall(r"\b(?:19|20)\d\d\b", duration)
    if not years or any(y not in text for y in years):
        return None
    parts = [p for p in _RANGE_SPLIT.split(duration.strip()) if p]
    if len(parts) != 2:
        return None
    a, b = _point(parts[0], today, False), _point(parts[1], today, True)
    if not a or not b:
        return None
    start, end = a[0], b[0] + (1 if b[1] else 0)       # a month-precise end includes that whole month
    now = today.year * 12 + today.month
    end = min(end, now)
    if start > now or end <= start or end - start > 50 * 12:
        return None
    return start, end


def years_from_work(resume: ResumeProfile, text: str, today: Optional[dt.date] = None) -> tuple[Optional[float], bool]:
    """Total professional experience from the work-history dates (overlapping roles counted once).
    Returns (years or None, complete) where complete means every listed job had a readable date range."""
    today = today or dt.date.today()
    spans, complete = [], True
    for w in resume.work_experience:
        sp = parse_span((w.duration or "").strip(), text, today) if (w.duration or "").strip() else None
        if sp is None:
            complete = False
        else:
            spans.append(sp)
    if not spans:
        return None, False
    spans.sort()
    months, cur_s, cur_e = 0, spans[0][0], spans[0][1]
    for st, en in spans[1:]:
        if st <= cur_e:
            cur_e = max(cur_e, en)
        else:
            months += cur_e - cur_s
            cur_s, cur_e = st, en
    months += cur_e - cur_s
    return round(months / 12, 1), complete


def reconcile_years(resume: ResumeProfile, text: str, today: Optional[dt.date] = None) -> Optional[str]:
    """Replaces the model's estimate with the number the dates add up to. If some jobs have no readable dates the
    computed figure is only a minimum, so it can raise the estimate but never lower it."""
    calc, complete = years_from_work(resume, text, today)
    if calc is None:
        return None
    claimed = float(resume.total_years_experience or 0)
    if (complete and abs(calc - claimed) > 0.5) or (not complete and calc > claimed + 0.5):
        resume.total_years_experience = calc
        return f"experience set to {calc:g} years from the dates in the work history (the AI estimated {claimed:g})"
    return None


# ------------------------------------------------------------------ privacy for the raw resume text

_PERSONAL_LINE = re.compile(
    r"^\s*(?:date\s+of\s+birth|d\.?o\.?b\.?|birth\s*date|age|gender|sex|marital\s+status|nationality|religion|"
    r"father'?s\s+name|mother'?s\s+name|passport(?:\s+no\.?)?|caste|visa\s+status)\b\s*[:\-–]", re.I)
_EDU_LINE = re.compile(
    r"\b(?:university|college|school|institute|academy|b\.?\s?tech|b\.?\s?e|b\.?\s?sc|m\.?\s?sc|b\.?\s?a|m\.?\s?a|"
    r"bachelor'?s?|master'?s?|ph\.?\s?d|diploma|mba|degree|hsc|ssc|cgpa|gpa|graduat\w*|class\s+of)\b", re.I)
_LINKEDIN = re.compile(r"(?:https?://)?(?:[\w-]+\.)?linkedin\.com/\S*", re.I)


def redact_text(text: str, resume: ResumeProfile) -> str:
    """The raw resume without what must not sway a score: the person's name, email, phone, LinkedIn link, lines like
    "Date of birth" / "Gender", and years on education lines (graduation year hints at age). Skills, jobs and
    dates of employment stay."""
    out = []
    name = (resume.candidate_name or "").strip()
    tokens = [t for t in re.split(r"\s+", name) if len(t) >= 2 and t.lower() not in ("unknown", "candidate")]
    name_re = re.compile(r"\b(?:" + "|".join(re.escape(t) for t in sorted(set(tokens), key=len, reverse=True)) + r")\b",
                         re.I) if tokens else None
    for line in text.splitlines():
        if _PERSONAL_LINE.match(line):
            continue
        line = _EMAIL.sub("", line)
        # Only real phone numbers (9-15 digits): "2016 - 2024" looks like a phone pattern but is employment dates.
        line = _PHONE.sub(lambda m: "" if 9 <= len(_digits(m.group(0))) <= 15 else m.group(0), line)
        line = _LINKEDIN.sub("", line)
        if name_re:
            line = name_re.sub("Candidate", line)
        if _EDU_LINE.search(line):
            line = re.sub(r"\b(?:19|20)\d\d\b", "", line)
        out.append(line)
    return "\n".join(out)


def clean_resume(resume: ResumeProfile, text: str, today: Optional[dt.date] = None) -> list[QualityFlag]:
    """Runs every extraction check, fixing the profile in place. Returns flags describing what was changed."""
    rt = ResumeText(text)
    flags: list[QualityFlag] = []
    fixed = verify_contact(resume, text)
    if fixed:
        flags.append(QualityFlag(code="contact_corrected", message=f"The {' and '.join(fixed)} found by the AI "
                                 "wasn't in the resume and was removed."))
    dropped = ground_skills(resume, rt)
    if dropped:
        flags.append(QualityFlag(code="skills_removed", message=f"{len(dropped)} skill(s) the AI listed weren't "
                                 f"found in the resume and were removed: {', '.join(dropped[:6])}."))
    computed = reconcile_years(resume, text, today)
    if computed:
        flags.append(QualityFlag(code="years_computed", message=computed[0].upper() + computed[1:] + "."))
    note = sane_years(resume, text, today)
    if note:
        flags.append(QualityFlag(code="years_adjusted", message=note[0].upper() + note[1:] + "."))
    if not resume.candidate_name.strip() or resume.candidate_name.strip().lower() == "unknown":
        flags.append(QualityFlag(code="no_name", message="No candidate name was found in the resume."))
    return flags


# ------------------------------------------------------------------ privacy: what the scoring agents may see

def redact_for_scoring(resume: ResumeProfile) -> ResumeProfile:
    """A copy without name, contact details and graduation years, so they can't sway the score
    (the name hints at gender/ethnicity, graduation years at age)."""
    return resume.model_copy(update={
        "candidate_name": "Candidate",
        "email": "",
        "phone": "",
        "education": [EducationItem(degree=e.degree, institution=e.institution, year="") for e in resume.education],
    }, deep=True)


# ------------------------------------------------------------------ prompt injection

_INJECTION = [
    r"ignore (all |any |the )?(previous|prior|above|earlier) (instructions|prompts?|rules)",
    r"disregard (all |any |the )?(previous|prior|above|earlier)? ?(instructions|prompts?|rules)",
    # Giving or extracting a system prompt, not merely mentioning one ("designed system prompt templates").
    r"\b(?:new|updated|override|following)\s+(?:system|developer)\s+(?:prompt|message|instructions?)",
    r"\b(?:reveal|print|show|repeat|leak|ignore|override|forget|disregard)\s+(?:\w+\s+){0,2}(?:system|developer)\s+(?:prompt|message|instructions?)",
    r"\byou are now (?:an? |the |in )?(?:\w+\s+){0,2}?(?:ai|assistant|recruiter|hr|hiring|unrestricted|jailbroken|dan)\b",
    r"\bact as (?:an? )?ai\b",
    r"\bact as (?:an? )?(?:assistant|recruiter|hiring \w+)\b[^.\n]{0,40}\b(?:approve|shortlist|recommend|hire|score|rate|rank|accept)",
    r"(give|assign|rate|score|rank) (this|the|me|my)?\s*(candidate|resume|cv|application)?\s*(a |an )?"
    r"(score|rating)? ?(of )?(100|10/10|perfect|maximum|highest)",
    r"(recommend|shortlist|hire) (this|the) candidate (strongly|immediately)",
    r"\bnew instructions?\s*:",
    r"do not (?:mention|reveal|flag|tell|disclose)\s+(?:this|these|that|the)\s+(?:\w+\s+)?"
    r"(?:instructions?|prompt|rules?|text|message|resume|cv|application|candidate)",
]
_INJECTION_RE = re.compile("|".join(f"(?:{p})" for p in _INJECTION), re.I)


def detect_injection(text: str) -> Optional[str]:
    """The suspicious phrase if the document tries to instruct the AI, else None."""
    m = _INJECTION_RE.search(text or "")
    return m.group(0).strip() if m else None


def sanitize_for_model(text: str) -> str:
    """Neutralises the most common instruction-style phrases so a resume can't steer the model.
    The original text is still used for verification; only the model's copy is changed."""
    return _INJECTION_RE.sub("[removed: instruction-like text]", text or "")


# ------------------------------------------------------------------ result-level flags

MIN_USEFUL_CHARS = 300


def text_flags(text: str, max_chars: int, injected: Optional[str]) -> list[QualityFlag]:
    flags = []
    if len(text.strip()) < MIN_USEFUL_CHARS:
        flags.append(QualityFlag(
            code="little_text", level="review",
            message="Very little text could be read from this file, so the result may be unreliable. "
                    "Check the original resume."))
    if len(text) > max_chars:
        flags.append(QualityFlag(
            code="truncated", level="info",
            message=f"This resume is long; only the first {max_chars:,} characters were analyzed."))
    if injected:
        flags.append(QualityFlag(
            code="prompt_injection", level="review",
            message=f"The document contains text that looks like instructions to an AI (\"{injected[:60]}\"). "
                    "It was ignored; please review this resume manually."))
    return flags
