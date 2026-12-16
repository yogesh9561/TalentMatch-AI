"""TalentMatch AI Interviewer Briefing Report (PDF, 1-3 A4 pages).

Content comes from the stored screening analysis (resume profile, match result, narrative) plus the Nova-written
interview questions. Nothing is hardcoded about the candidate. Layout flows to as many pages as the content needs;
if it would exceed 3 pages the type is scaled down in steps so nothing is ever cut.
"""
import io
import re
import time
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    BaseDocTemplate, Frame, KeepTogether, PageTemplate, Paragraph, Spacer, Table, TableStyle,
)

from .schemas import CandidateReport, InterviewBriefing, JobProfile

NAVY = colors.HexColor("#0b2447")
BLUE = colors.HexColor("#2f6fb5")
SOFT = colors.HexColor("#eef4fb")
LINE = colors.HexColor("#c9d8ea")
MUTED = colors.HexColor("#5b6b82")
GREEN = colors.HexColor("#1f7a4d")
AMBER = colors.HexColor("#b26a00")

MAX_PAGES = 3
SCALES = (1.0, 0.94, 0.88, 0.82, 0.76, 0.7)
MARGIN = 16 * mm
CONF = "CONFIDENTIAL: For internal hiring use only. Do not share outside the interview panel."


def filename(candidate_name: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9]+", "-", candidate_name).strip("-").lower() or "candidate"
    return f"interviewer-briefing-{slug[:60]}.pdf"


def _styles(s: float) -> dict[str, ParagraphStyle]:
    ss = getSampleStyleSheet()
    base = ParagraphStyle("base", parent=ss["BodyText"], fontName="Helvetica", fontSize=9 * s, leading=12.2 * s,
                          textColor=colors.HexColor("#1b2638"))
    return {
        "base": base,
        "small": ParagraphStyle("small", parent=base, fontSize=8 * s, leading=10.5 * s, textColor=MUTED),
        "bullet": ParagraphStyle("bullet", parent=base, leftIndent=10, bulletIndent=1, spaceAfter=1.2),
        "sbullet": ParagraphStyle("sbullet", parent=base, fontSize=8.4 * s, leading=11 * s, leftIndent=9,
                                  bulletIndent=1, spaceAfter=0.8),
        "h": ParagraphStyle("h", parent=base, fontName="Helvetica-Bold", fontSize=10.5 * s, leading=13 * s,
                            textColor=NAVY, spaceBefore=9 * s, spaceAfter=3 * s),
        "label": ParagraphStyle("label", parent=base, fontName="Helvetica-Bold", fontSize=7.6 * s,
                                leading=10 * s, textColor=BLUE, spaceBefore=3 * s),
        "q": ParagraphStyle("q", parent=base, fontName="Helvetica-Bold", fontSize=9.4 * s, leading=12.6 * s,
                            textColor=NAVY),
        "title": ParagraphStyle("title", parent=base, fontName="Helvetica-Bold", fontSize=19 * s,
                                leading=22 * s, textColor=colors.white),
        "sub": ParagraphStyle("sub", parent=base, fontSize=9 * s, leading=12 * s,
                              textColor=colors.HexColor("#c8d9f0")),
        "right": ParagraphStyle("right", parent=base, alignment=TA_RIGHT, textColor=colors.HexColor("#c8d9f0"),
                                fontSize=8.5 * s, leading=11.5 * s),
        "cell": ParagraphStyle("cell", parent=base, fontSize=8.6 * s, leading=11.2 * s),
        "th": ParagraphStyle("th", parent=base, fontName="Helvetica-Bold", fontSize=8.2 * s, leading=10.5 * s,
                             textColor=colors.white),
    }


def _p(text: str, style) -> Paragraph:
    return Paragraph(escape(str(text)), style)


def _bullets(items: list[str], style, empty: str = "None identified") -> list[Paragraph]:
    return [Paragraph(escape(i), style, bulletText="•") for i in (items or [empty])]


def _heading(text: str, st) -> Table:
    t = Table([[Paragraph(escape(text.upper()), ParagraphStyle("hh", parent=st["h"], spaceBefore=0, spaceAfter=0,
                                                                 fontSize=st["h"].fontSize - 1))]],
              colWidths=[A4[0] - 2 * MARGIN])
    t.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, 0), 1.2, BLUE), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 2), ("TOPPADDING", (0, 0), (-1, -1), 8)]))
    t.keepWithNext = True
    return t


def _kw(h: float) -> Spacer:
    sp = Spacer(1, h)
    sp.keepWithNext = True
    return sp


def _score_color(score: int):
    return GREEN if score >= 65 else (AMBER if score >= 45 else colors.HexColor("#b3261e"))


def _story(job: JobProfile, cand: CandidateReport, content: InterviewBriefing, st, today: str, width: float) -> list:
    r, m, n = cand.resume, cand.match, cand.narrative
    name = r.candidate_name or cand.filename
    s = st["base"].fontSize / 9
    story: list = []

    # ---- header band
    band = Table([[[_p("Interviewer Briefing Report", st["title"]),
                    _p(f"{job.role_title} · {job.seniority}", st["sub"])],
                   [_p("TalentMatch AI", st["right"]), _p(f"Report date: {today}", st["right"])]]],
                 colWidths=[width * 0.68, width * 0.32])
    band.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), NAVY), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                              ("LEFTPADDING", (0, 0), (-1, -1), 12), ("RIGHTPADDING", (0, 0), (-1, -1), 12),
                              ("TOPPADDING", (0, 0), (-1, -1), 11), ("BOTTOMPADDING", (0, 0), (-1, -1), 11)]))
    story += [band, Spacer(1, 8)]

    # ---- candidate overview + score
    def kv(k, v):
        return [_p(k, st["small"]), _p(v or "Not provided", st["cell"])]

    edu = "; ".join(f"{e.degree}, {e.institution}" for e in r.education[:2])
    latest = f"{r.work_experience[0].title}, {r.work_experience[0].company}" if r.work_experience else ""
    details = Table([kv("Candidate", name), kv("Email", r.email), kv("Phone", r.phone),
                     kv("Experience", f"{r.total_years_experience:g} years"),
                     kv("Latest role", latest), kv("Education", edu), kv("Resume file", cand.filename)],
                    colWidths=[24 * mm, width * 0.62 - 24 * mm])
    details.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 1.6),
                                 ("BOTTOMPADDING", (0, 0), (-1, -1), 1.6), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    big = ParagraphStyle("big", parent=st["base"], fontName="Helvetica-Bold", fontSize=26 * s, leading=29 * s,
                         textColor=_score_color(m.match_score), alignment=1)
    ctr = ParagraphStyle("ctr", parent=st["small"], alignment=1)
    score = Table([[Paragraph("JD MATCH SCORE", ctr)], [Paragraph(f"{m.match_score}<font size='{11 * s:.1f}'>/100</font>", big)],
                   [Paragraph(f"{escape(m.match_level)} match", ctr)],
                   [Paragraph(f"Skills {m.skills_match_pct}% · Experience {m.experience_match_pct}%", ctr)],
                   [Paragraph(f"<b>{escape(n.recommendation)}</b>", ParagraphStyle("rc", parent=ctr, textColor=NAVY))]],
                  colWidths=[width * 0.34 - 8])
    score.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), SOFT), ("BOX", (0, 0), (-1, -1), 0.6, LINE),
                               ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)]))
    top = Table([[details, score]], colWidths=[width * 0.66, width * 0.34])
    top.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                             ("RIGHTPADDING", (0, 0), (-1, -1), 0)]))
    story += [_heading("Candidate overview", st), _kw(4), top]

    # ---- summary
    story += [_heading("Professional summary", st), _kw(3), _p(n.candidate_summary, st["base"]),
              Spacer(1, 3), _p(n.recommendation_rationale, st["small"])]

    # ---- technical skills
    matched = {x.lower() for x in m.matched_skills}
    other = [x for x in r.skills if x.lower() not in matched]
    skill_rows = [[_p("Matched to role", st["small"]), _p(", ".join(m.matched_skills) or "None", st["cell"])],
                  [_p("Other skills", st["small"]), _p(", ".join(other[:24]) or "None", st["cell"])],
                  [_p("Not evidenced", st["small"]), _p(", ".join(m.missing_skills) or "None", st["cell"])]]
    sk = Table(skill_rows, colWidths=[28 * mm, width - 28 * mm])
    sk.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("ROWBACKGROUNDS", (0, 0), (-1, -1), [SOFT, colors.white]),
                            ("LINEBELOW", (0, 0), (-1, -1), 0.3, LINE), ("TOPPADDING", (0, 0), (-1, -1), 3),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]))
    story += [_heading("Technical skills", st), _kw(4), sk]

    # ---- strengths / gaps side by side
    half = (width - 8) / 2

    def col(title, items, empty, color):
        t = ParagraphStyle("ct", parent=st["label"], textColor=color, spaceBefore=0)
        return [Paragraph(title, t), *_bullets(items, st["sbullet"], empty)]

    sg = Table([[col("KEY STRENGTHS", m.strengths, "None identified", GREEN),
                 col("SKILL GAPS TO PROBE", m.gaps, "No significant gaps found", AMBER)]],
               colWidths=[half + 4, half + 4])
    sg.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                            ("RIGHTPADDING", (0, 0), (0, 0), 8)]))
    story += [_heading("Strengths and skill gaps", st), _kw(4), sg]

    # ---- questions (heading stays with the first question)
    story += [_heading("Customized interview questions", st), _kw(4)]
    for i, q in enumerate(content.questions, 1):
        head = Table([[_p(f"Q{i}", st["th"]), _p(q.question, st["q"]), _p(q.focus, st["small"])]],
                     colWidths=[9 * mm, width - 9 * mm - 34 * mm, 34 * mm])
        head.setStyle(TableStyle([("BACKGROUND", (0, 0), (0, 0), NAVY), ("BACKGROUND", (1, 0), (-1, 0), SOFT),
                                  ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("ALIGN", (0, 0), (0, 0), "CENTER"),
                                  ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
        c3 = (width - 6) / 3
        body = Table([[[Paragraph("EXPECTED ANSWER POINTS", st["label"]), *_bullets(q.expected_points, st["sbullet"], "-")],
                       [Paragraph("EVALUATION CRITERIA", st["label"]), *_bullets(q.evaluation_criteria, st["sbullet"], "-")],
                       [Paragraph("SUGGESTED FOLLOW-UPS", st["label"]), *_bullets(q.follow_ups, st["sbullet"], "-")]]],
                     colWidths=[c3 + 2, c3 + 2, c3 + 2])
        body.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("BOX", (0, 0), (-1, -1), 0.5, LINE),
                                  ("LINEAFTER", (0, 0), (1, 0), 0.4, LINE), ("TOPPADDING", (0, 0), (-1, -1), 2),
                                  ("BOTTOMPADDING", (0, 0), (-1, -1), 5), ("LEFTPADDING", (0, 0), (-1, -1), 6)]))
        story += [KeepTogether([head, body, Spacer(1, 6)])]

    # ---- interviewer feedback
    sp = "&nbsp;" * 5
    rating_p = lambda: Paragraph(sp.join(f"({i})" for i in range(1, 6)), st["cell"])  # noqa: E731
    rows = [[_p("Question", st["th"]), _p("Rating (circle one): 1 = poor, 5 = excellent", st["th"]), _p("Notes", st["th"])]]
    for i in range(1, len(content.questions) + 1):
        rows.append([_p(f"Q{i}", st["cell"]), rating_p(), ""])
    rows.append([_p("Overall", st["cell"]), rating_p(), ""])
    fb = Table(rows, colWidths=[18 * mm, 58 * mm, width - 76 * mm], rowHeights=[None] + [17] * (len(rows) - 1))
    fb.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), NAVY), ("GRID", (0, 0), (-1, -1), 0.4, LINE),
                            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, SOFT])]))
    box = "[&nbsp;&nbsp;&nbsp;]"
    rec = Table([[_p("Final recommendation", st["cell"]),
                  Paragraph(f"{box} Strong hire{sp}{box} Hire{sp}{box} Hold{sp}{box} No hire", st["cell"])],
                 [_p("Interviewer name", st["cell"]), ""], [_p("Signature / date", st["cell"]), ""]],
                colWidths=[36 * mm, width - 36 * mm], rowHeights=[20, 22, 22])
    rec.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.4, LINE), ("BACKGROUND", (0, 0), (0, -1), SOFT),
                             ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]))
    comments = Table([[_p("Overall comments", st["small"])], [""]], colWidths=[width], rowHeights=[None, 38])
    comments.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.4, LINE)]))
    story.append(KeepTogether([_heading("Interviewer feedback", st), _kw(4), fb, Spacer(1, 6), comments,
                               Spacer(1, 6), rec]))
    return story


def _build(job: JobProfile, cand: CandidateReport, content: InterviewBriefing, scale: float, name: str, today: str, total: int):
    buf = io.BytesIO()
    width = A4[0] - 2 * MARGIN

    def decorate(canvas, doc):
        canvas.saveState()
        canvas.setStrokeColor(LINE)
        canvas.line(MARGIN, 13 * mm, A4[0] - MARGIN, 13 * mm)
        canvas.setFont("Helvetica", 7.2)
        canvas.setFillColor(MUTED)
        canvas.drawString(MARGIN, 8.5 * mm, CONF)
        canvas.drawRightString(A4[0] - MARGIN, 8.5 * mm, f"Page {doc.page} of {total or doc.page}")
        canvas.setFillColor(NAVY)
        canvas.setFont("Helvetica-Bold", 7.2)
        canvas.drawString(MARGIN, 4.5 * mm, f"TalentMatch AI  |  {name}  |  {today}")
        canvas.restoreState()

    doc = BaseDocTemplate(buf, pagesize=A4, leftMargin=MARGIN, rightMargin=MARGIN, topMargin=MARGIN,
                          bottomMargin=18 * mm, title=f"Interviewer Briefing - {name}", author="TalentMatch AI")
    doc.addPageTemplates([PageTemplate(id="p", frames=[Frame(MARGIN, 18 * mm, width, A4[1] - MARGIN - 18 * mm,
                                                             leftPadding=0, rightPadding=0, topPadding=0,
                                                             bottomPadding=0)], onPage=decorate)])
    doc.build(_story(job, cand, content, _styles(scale), today, width))
    return buf.getvalue(), doc.page


def to_pdf(job: JobProfile, cand: CandidateReport, content: InterviewBriefing) -> bytes:
    """Builds the PDF. Shrinks type in steps (never truncates) until it fits in at most 3 pages."""
    name = cand.resume.candidate_name or cand.filename
    today = time.strftime("%d %B %Y")
    scale, pages = SCALES[-1], 0
    for scale in SCALES:
        _, pages = _build(job, cand, content, scale, name, today, 0)
        if pages <= MAX_PAGES:
            break
    # "Page X of N" needs the total, which is only known after layout: rebuild once with it.
    data, _ = _build(job, cand, content, scale, name, today, pages)
    return data
