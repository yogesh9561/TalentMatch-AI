import io
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .schemas import CandidateReport, JobState


def ranked(job: JobState, candidate_id: str | None = None) -> list[CandidateReport]:
    done = [c for c in job.candidates if c.status == "done" and c.match]
    if candidate_id:
        done = [c for c in done if c.id == candidate_id]
    return sorted(done, key=lambda c: c.match.match_score, reverse=True)


def to_json(job: JobState, candidate_id: str | None = None) -> str:
    data = job.model_copy(update={"candidates": ranked(job, candidate_id)})
    return data.model_dump_json(indent=2)


def _name(c: CandidateReport) -> str:
    return (c.resume.candidate_name if c.resume else "") or c.filename


def to_text(job: JobState, candidate_id: str | None = None) -> str:
    out = ["CANDIDATE SCREENING REPORT", "=" * 26]
    if job.job_profile:
        out.append(f"Role: {job.job_profile.role_title} ({job.job_profile.seniority})")
    out.append("")
    for i, c in enumerate(ranked(job, candidate_id), 1):
        m, n, r = c.match, c.narrative, c.resume
        out += [
            f"#{i} {_name(c)}  [{c.filename}]",
            f"Match score: {m.match_score}/100 ({m.match_level})",
            f"Recommendation: {n.recommendation}",
            f"Summary: {n.candidate_summary}",
            f"Skills match: {m.skills_match_pct}%  (matched: {', '.join(m.matched_skills) or '-'}; "
            f"missing: {', '.join(m.missing_skills) or '-'})",
            f"Experience match: {m.experience_match_pct}%  {m.experience_assessment}",
            f"Experience: {r.total_years_experience:g} yrs",
            "Strengths:", *[f"  - {s}" for s in m.strengths],
            "Gaps:", *([f"  - {g}" for g in m.gaps] or ["  - None identified"]),
            f"Rationale: {n.recommendation_rationale}",
            "-" * 60,
        ]
    return "\n".join(out)


def _p(text: str, style) -> Paragraph:
    return Paragraph(escape(text), style)


def to_pdf(job: JobState, candidate_id: str | None = None) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm,
                            topMargin=16 * mm, bottomMargin=16 * mm, title="Candidate Screening Report")
    ss = getSampleStyleSheet()
    h1 = ParagraphStyle("h1", parent=ss["Title"], textColor=colors.HexColor("#4c1d95"))
    h2 = ParagraphStyle("h2", parent=ss["Heading2"], textColor=colors.HexColor("#1d4ed8"))
    h3 = ParagraphStyle("h3", parent=ss["Heading4"], spaceBefore=8, spaceAfter=2)
    body = ss["BodyText"]
    small = ParagraphStyle("small", parent=body, fontSize=8.5, leading=11)
    bullet = ParagraphStyle("b", parent=body, leftIndent=10, bulletIndent=0)

    cands = ranked(job, candidate_id)
    story = [Paragraph("Candidate Screening Report", h1)]
    if job.job_profile:
        story.append(_p(f"Role: {job.job_profile.role_title} ({job.job_profile.seniority})", body))
    story.append(Spacer(1, 6))
    if not candidate_id:  # the ranking table only makes sense for the whole shortlist
        story += _ranking(cands, small)

    for i, c in enumerate(cands, 1):
        m, n, r = c.match, c.narrative, c.resume
        story += [
            Paragraph(f"#{i} {escape(_name(c))}" if not candidate_id else escape(_name(c)), h2),
            _p(f"{c.filename}  |  {r.email}  {r.phone}  |  {r.total_years_experience:g} yrs experience", small),
            Spacer(1, 4),
            _p(f"Match score: {m.match_score}/100 ({m.match_level})   Recommendation: {n.recommendation}", body),
            Paragraph("Candidate Summary", h3), _p(n.candidate_summary, body),
            Paragraph(f"Skills Match ({m.skills_match_pct}%)", h3),
            _p("Matched: " + (", ".join(m.matched_skills) or "-"), body),
            _p("Missing: " + (", ".join(m.missing_skills) or "-"), body),
            Paragraph(f"Experience Match ({m.experience_match_pct}%)", h3), _p(m.experience_assessment, body),
            Paragraph("Strengths", h3), *[Paragraph(escape(s), bullet, bulletText="•") for s in m.strengths],
            Paragraph("Gaps", h3),
            *[Paragraph(escape(g), bullet, bulletText="•") for g in (m.gaps or ["None identified"])],
            Paragraph("Overall Recommendation", h3), _p(n.recommendation_rationale, body),
        ]
        if i < len(cands):
            story.append(PageBreak())
    doc.build(story)
    return buf.getvalue()


def _ranking(cands: list[CandidateReport], small) -> list:
    rows = [["#", "Candidate", "Score", "Level", "Skills", "Exp.", "Recommendation"]]
    for i, c in enumerate(cands, 1):
        m = c.match
        rows.append([str(i), _p(_name(c), small), str(m.match_score), m.match_level,
                     f"{m.skills_match_pct}%", f"{m.experience_match_pct}%", _p(c.narrative.recommendation, small)])
    t = Table(rows, repeatRows=1, colWidths=[8 * mm, 52 * mm, 14 * mm, 22 * mm, 16 * mm, 16 * mm, 38 * mm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#6d28d9")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTSIZE", (0, 0), (-1, -1), 8.5),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.lightgrey),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f5f3ff")]),
    ]))
    return [t, PageBreak()]
