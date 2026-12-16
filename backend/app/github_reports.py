"""Per-candidate GitHub Analysis Report (PDF + JSON). Same ReportLab styling as reports.py."""
import io
import json
import time
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .schemas import GithubAnalysisReport

DISCLAIMER = ("Informational only. This GitHub analysis is not part of the job match score or recommendation. "
              "Public GitHub activity reflects only part of a candidate's work.")


def _val(n) -> str:
    return "n/a" if n is None else f"{n:,}"


def to_json(report: GithubAnalysisReport, candidate_name: str = "", job_id: str = "", cand_id: str = "") -> str:
    data = {"candidate": {"name": candidate_name, "job_id": job_id, "candidate_id": cand_id},
            "disclaimer": DISCLAIMER, **json.loads(report.model_dump_json())}
    return json.dumps(data, indent=2)


def to_pdf(report: GithubAnalysisReport, candidate_name: str = "") -> bytes:
    m, n = report.metrics, report.narrative
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm,
                            topMargin=16 * mm, bottomMargin=16 * mm, title="GitHub Analysis Report")
    ss = getSampleStyleSheet()
    h1 = ParagraphStyle("h1", parent=ss["Title"], textColor=colors.HexColor("#4c1d95"))
    h3 = ParagraphStyle("h3", parent=ss["Heading4"], spaceBefore=8, spaceAfter=2, textColor=colors.HexColor("#1d4ed8"))
    body = ss["BodyText"]
    small = ParagraphStyle("small", parent=body, fontSize=8.5, leading=11)
    note = ParagraphStyle("note", parent=small, textColor=colors.HexColor("#64748b"))
    bullet = ParagraphStyle("b", parent=body, leftIndent=10, bulletIndent=0)

    def p(text, style=body):
        return Paragraph(escape(text), style)

    def bullets(items, empty="None"):
        return [Paragraph(escape(s), bullet, bulletText="•") for s in (items or [empty])]

    def table(rows, widths, header=True):
        t = Table(rows, colWidths=widths, repeatRows=1 if header else 0)
        style = [("FONTSIZE", (0, 0), (-1, -1), 8.5), ("GRID", (0, 0), (-1, -1), 0.25, colors.lightgrey),
                 ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                 ("ROWBACKGROUNDS", (0, 1 if header else 0), (-1, -1), [colors.white, colors.HexColor("#f5f3ff")])]
        if header:
            style += [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#6d28d9")),
                      ("TEXTCOLOR", (0, 0), (-1, 0), colors.white)]
        t.setStyle(TableStyle(style))
        return t

    title = f"GitHub Analysis: {candidate_name}" if candidate_name else "GitHub Analysis Report"
    story = [
        Paragraph(escape(title), h1),
        p(f"{m.profile_url}  |  Generated {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime(report.generated_at))}", small),
        p(DISCLAIMER, note), Spacer(1, 6),
        Paragraph("Overview", h3), p(n.overall_summary),
        Spacer(1, 4),
        table([
            ["Public repos", "Original / forks", "Stars", "Followers", "Account since"],
            [str(m.public_repos), f"{m.original_repos} / {m.forked_repos}", _val(m.total_stars), _val(m.followers),
             m.account_created or "-"],
        ], [34 * mm] * 5),
        Paragraph("Technical Strengths", h3), *bullets(n.technical_strengths),
        Paragraph("Programming Languages", h3),
    ]
    if m.languages:
        story.append(table([["Language", "Share"]] + [[l.name, f"{l.pct:g}%"] for l in m.languages],
                           [60 * mm, 30 * mm]))
    else:
        story.append(p("No language data available", note))

    story.append(Paragraph("Project Insights", h3))
    story += bullets(n.project_insights)
    if m.top_repos:
        story += [Spacer(1, 4), table(
            [["Repository", "Language", "Stars", "Forks", "Last push"]]
            + [[p(f"{r.name}: {r.description}" if r.description else r.name, small), r.language or "-",
                str(r.stars), str(r.forks), r.pushed_at or "-"] for r in m.top_repos],
            [78 * mm, 28 * mm, 16 * mm, 16 * mm, 24 * mm])]

    story += [
        Paragraph("Contribution Summary", h3), p(n.contribution_summary), Spacer(1, 4),
        table([
            ["Commits (all time)", "Pull requests", "Merged PRs", "Issues opened"],
            [_val(m.commits_total), _val(m.prs_total), _val(m.prs_merged), _val(m.issues_total)],
            ["Recent events", "Recent pushes", "Recent PRs / issues", "Active days (last ~90 days)"],
            [str(m.recent_events), str(m.recent_pushes), f"{m.recent_prs} / {m.recent_issues}",
             f"{m.recent_active_days} (last: {m.last_active or '-'})"],
        ], [42 * mm] * 4, header=False),
        Paragraph("Areas Requiring Review", h3), *bullets(n.areas_requiring_review, "None identified"),
    ]
    limits = [*n.data_limitations, *m.partial]
    if limits:
        story += [Paragraph("Data Limitations", h3), *bullets(limits)]
    doc.build(story)
    return buf.getvalue()
