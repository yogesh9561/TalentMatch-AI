"""Interviewer Report as a self-contained HTML page (A4 print layout; the browser's Print / Save as PDF).

Built for the person running the interview: who the candidate is at a glance (role, experience, education,
career timeline, projects, skills), what the screening found (requirement check with resume evidence,
strengths, areas to probe) and the Nova-written questions with a feedback form. Every value comes from the
stored screening analysis; all of it is HTML-escaped. The page contains one inline script (the Print button),
allowed by its hash in the page's Content-Security-Policy.
"""
import base64
import hashlib
import time
from html import escape

from .schemas import CandidateReport, InterviewBriefing, JobProfile

_PRINT_JS = "document.getElementById('print').addEventListener('click',function(){window.print()});"
_JS_HASH = base64.b64encode(hashlib.sha256(_PRINT_JS.encode()).digest()).decode()
CSP = f"default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-{_JS_HASH}'; img-src data:"

_STATUS = {"met": ("Met", "ok"), "partial": ("Partial", "mid"), "not_met": ("Not shown", "no")}

CSS = """
@page { size: A4; margin: 14mm 14mm 16mm;
  @bottom-left { content: "CONFIDENTIAL \\2022  For internal hiring use only"; font: 7.5pt Helvetica, Arial, sans-serif; color: #5b6b82; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt Helvetica, Arial, sans-serif; color: #5b6b82; } }
:root { --navy:#0b2447; --blue:#2f6fb5; --soft:#eef4fb; --line:#d3e0ef; --muted:#5b6b82; --ink:#1b2638;
  --ok:#1f7a4d; --okbg:#e7f5ee; --mid:#9a5b00; --midbg:#fdf3e1; --no:#a8322a; --nobg:#fbeceb; }
* { box-sizing: border-box; }
html { background: #e9eef5; }
body { margin: 0; font: 10pt/1.45 "Segoe UI", Helvetica, Arial, sans-serif; color: var(--ink);
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.toolbar { position: sticky; top: 0; z-index: 2; display: flex; justify-content: flex-end; gap: 8px;
  padding: 10px 16px; background: rgba(233,238,245,.92); backdrop-filter: blur(6px); }
.toolbar span { margin-right: auto; color: var(--muted); font-size: 9pt; align-self: center; }
.toolbar button { font: 600 10pt inherit; font-family: inherit; color: #fff; background: var(--navy); border: 0;
  border-radius: 8px; padding: 8px 16px; cursor: pointer; }
.toolbar button:focus-visible { outline: 3px solid var(--blue); outline-offset: 2px; }
.page { max-width: 210mm; margin: 8px auto 40px; background: #fff; padding: 14mm; box-shadow: 0 4px 24px rgba(11,36,71,.12); }
header.band { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; background: var(--navy);
  color: #fff; border-radius: 10px; padding: 16px 20px; }
.band .eyebrow { font-size: 8pt; letter-spacing: .12em; text-transform: uppercase; color: #9fbde3; }
.band h1 { margin: 2px 0 2px; font-size: 20pt; line-height: 1.15; }
.band .role { color: #c8d9f0; }
.band .meta { text-align: right; font-size: 8.5pt; color: #c8d9f0; white-space: nowrap; }
.band .meta b { display: block; color: #fff; font-size: 10pt; }
h2 { margin: 18px 0 8px; padding-bottom: 4px; border-bottom: 1.5px solid var(--blue); color: var(--navy);
  font-size: 10.5pt; letter-spacing: .06em; text-transform: uppercase; break-after: avoid; }
.glance { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 12px; }
.fact { background: var(--soft); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; break-inside: avoid; }
.fact .k { font-size: 7.5pt; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); }
.fact .v { font-weight: 600; color: var(--navy); overflow-wrap: anywhere; }
.fact .v.score { font-size: 16pt; line-height: 1.1; }
.fact .v.score small { font-size: 9pt; color: var(--muted); font-weight: 500; }
.intro { border-left: 3px solid var(--blue); padding: 2px 0 2px 12px; margin: 0; }
.intro + .intro { margin-top: 6px; color: var(--muted); }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
ol.timeline { list-style: none; margin: 0; padding: 0 0 0 14px; border-left: 2px solid var(--line); }
.timeline > li { position: relative; margin: 0 0 8px; break-inside: avoid; }
.timeline > li::before { content: ""; position: absolute; left: -20px; top: 5px; width: 10px; height: 10px;
  border-radius: 50%; background: var(--blue); border: 2px solid #fff; }
.timeline .t { font-weight: 600; color: var(--navy); }
.timeline .d { color: var(--muted); font-size: 8.5pt; }
.timeline ul { margin: 2px 0 0; padding-left: 16px; font-size: 9pt; }
ul.plain { margin: 0; padding-left: 16px; } ul.plain li { margin-bottom: 3px; }
.sub { font-size: 8pt; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; margin: 8px 0 4px; color: var(--blue); }
.chips { display: flex; flex-wrap: wrap; gap: 4px; }
.chip { font-size: 8.5pt; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line); background: #fff; }
.chip.ok { background: var(--okbg); border-color: #bfe3cf; color: var(--ok); }
.chip.no { background: var(--midbg); border-color: #f1d9ad; color: var(--mid); }
table { width: 100%; border-collapse: collapse; font-size: 9pt; }
th { background: var(--navy); color: #fff; text-align: left; font-weight: 600; padding: 6px 8px; }
td { border-bottom: 1px solid var(--line); padding: 4px 8px; vertical-align: top; }
tr { break-inside: avoid; }
tbody tr:nth-child(even) td { background: #f7faff; }
.pill { display: inline-block; font-size: 8pt; font-weight: 700; padding: 1px 8px; border-radius: 999px; white-space: nowrap; }
.pill.ok { background: var(--okbg); color: var(--ok); } .pill.mid { background: var(--midbg); color: var(--mid); }
.pill.no { background: var(--nobg); color: var(--no); }
.kind { color: var(--muted); font-size: 8pt; white-space: nowrap; }
.ev { color: var(--muted); font-style: italic; }
.box { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; break-inside: avoid; }
.box.good { border-top: 3px solid var(--ok); } .box.warn { border-top: 3px solid var(--mid); }
.box h3 { margin: 0 0 6px; font-size: 9pt; letter-spacing: .06em; text-transform: uppercase; }
.box.good h3 { color: var(--ok); } .box.warn h3 { color: var(--mid); }
.q { border: 1px solid var(--line); border-radius: 8px; margin-bottom: 10px; overflow: hidden; break-inside: avoid; }
.q header { display: flex; gap: 10px; align-items: flex-start; background: var(--soft); padding: 8px 10px; }
.q .n { flex: none; background: var(--navy); color: #fff; font-weight: 700; border-radius: 6px; padding: 2px 8px; }
.q .text { flex: 1; font-weight: 600; color: var(--navy); }
.q .focus { flex: none; font-size: 8pt; color: var(--blue); border: 1px solid var(--line); background: #fff;
  border-radius: 999px; padding: 1px 8px; }
.q .grid { display: grid; grid-template-columns: repeat(3, 1fr); }
.q .grid > div { padding: 6px 10px 8px; border-right: 1px solid var(--line); font-size: 9pt; }
.q .grid > div:last-child { border-right: 0; }
.q .grid ul { margin: 0; padding-left: 15px; }
.q .rate { border-top: 1px dashed var(--line); padding: 6px 10px; font-size: 8.5pt; color: var(--muted); }
.feedback td { height: 26px; }
.feedback td.r { white-space: nowrap; color: var(--muted); }
.lines { height: 54px; border: 1px solid var(--line); border-radius: 8px; }
.decision { display: flex; flex-wrap: wrap; gap: 18px; margin: 8px 0; }
.decision span::before { content: ""; display: inline-block; width: 11px; height: 11px; border: 1.5px solid var(--navy);
  border-radius: 3px; margin-right: 6px; vertical-align: -1px; }
.sign { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 18px; font-size: 8.5pt; color: var(--muted); }
.sign div { border-top: 1px solid var(--ink); padding-top: 3px; }
.empty { color: var(--muted); }
footer.note { margin-top: 18px; font-size: 7.5pt; color: var(--muted); border-top: 1px solid var(--line); padding-top: 6px; }
.feedback-section { break-before: auto; break-inside: avoid; }
@media print {
  html { background: #fff; } .toolbar { display: none; }
  .page { margin: 0; padding: 0; box-shadow: none; max-width: none; }
}
@media (max-width: 640px) { .glance, .cols, .q .grid { grid-template-columns: 1fr; } .page { padding: 16px; } }
"""


def _e(v) -> str:
    return escape(str(v or ""), quote=True)


def _li(items: list[str], empty: str = "None identified") -> str:
    if not items:
        return f'<p class="empty">{_e(empty)}</p>'
    return '<ul class="plain">' + "".join(f"<li>{_e(i)}</li>" for i in items) + "</ul>"


def _chips(items: list[str], cls: str = "", empty: str = "None") -> str:
    if not items:
        return f'<span class="empty">{_e(empty)}</span>'
    return '<div class="chips">' + "".join(f'<span class="chip {cls}">{_e(i)}</span>' for i in items) + "</div>"


def _short(text: str, limit: int = 70) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= limit else text[: limit - 1].rsplit(" ", 1)[0] + "…"


def _fact(k: str, v: str, raw: bool = False) -> str:
    return f'<div class="fact"><div class="k">{_e(k)}</div><div class="v">{v if raw else _e(v or "Not stated")}</div></div>'


def to_html(job: JobProfile, cand: CandidateReport, content: InterviewBriefing) -> str:
    r, m, n = cand.resume, cand.match, cand.narrative
    name = r.candidate_name or cand.filename
    today = time.strftime("%d %B %Y")
    latest = r.work_experience[0] if r.work_experience else None
    edu = r.education[0] if r.education else None
    contact = " · ".join(x for x in (r.email, r.phone) if x)

    glance = "".join([
        _fact("Current / latest role", f"{latest.title}, {latest.company}" if latest else ""),
        _fact("Total experience", f"{r.total_years_experience:g} years"
              + (f" (role asks {job.min_years_experience:g}+)" if job.min_years_experience else "")),
        f'<div class="fact"><div class="k">JD match score</div><div class="v score">{m.match_score}<small> / 100</small></div></div>',
        _fact("Highest education", _short(edu.degree) + (f" ({edu.year})" if edu.year else "") if edu else ""),
        _fact("Certifications", f"{len(r.certifications)} listed" if r.certifications else "None listed"),
        _fact("Contact", contact),
    ])

    timeline = "".join(
        f'<li><div class="t">{_e(w.title)} · {_e(w.company)}</div><div class="d">{_e(w.duration)}</div>'
        + ("<ul>" + "".join(f"<li>{_e(h)}</li>" for h in w.highlights[:2]) + "</ul>" if w.highlights else "")
        + "</li>"
        for w in r.work_experience[:5]
    ) or '<li class="empty">No work history in the resume</li>'

    education = "".join(
        f"<li><b>{_e(e.degree)}</b>, {_e(e.institution)}{' · ' + _e(e.year) if e.year else ''}</li>" for e in r.education
    )
    background = (
        '<div class="sub">Education</div>' + (f'<ul class="plain">{education}</ul>' if education else '<p class="empty">None listed</p>')
        + '<div class="sub">Certifications</div>' + _li(r.certifications, "None listed")
        + '<div class="sub">Projects</div>' + _li(r.projects[:4], "None listed")
    )

    matched = {s.lower() for s in m.matched_skills}
    missing = {s.lower() for s in m.missing_skills}
    other = [s for s in r.skills if s.lower() not in matched and s.lower() not in missing]
    skills = (
        '<div class="sub">Matches the role</div>' + _chips(m.matched_skills, "ok")
        + '<div class="sub">Not shown in the resume</div>' + _chips(m.missing_skills, "no", "None, covers every required skill")
        + '<div class="sub">Other skills</div>' + _chips(other[:30])
    )

    # Required skills are already shown as chips: the table lists the checkable statements (must-haves),
    # or everything when the JD has no must-haves.
    must = [a for a in m.requirements if a.kind == "must_have"]
    checks, check_title = (must, "Must-have check") if must else (m.requirements, "Requirement check")
    req_rows = "".join(
        f"<tr><td>{_e(a.requirement)}</td>"
        f'<td><span class="pill {_STATUS[a.status][1]}">{_STATUS[a.status][0]}</span></td>'
        f'<td class="ev">{_e(a.evidence) or "—"}</td></tr>'
        for a in checks
    )
    requirements = (
        f'<h2>{check_title}</h2><table><thead><tr><th style="width:34%">Requirement</th><th style="width:12%">Status</th>'
        f"<th>Evidence from the resume</th></tr></thead><tbody>{req_rows}</tbody></table>"
        if req_rows else ""
    )

    questions = "".join(
        f'<article class="q"><header><span class="n">Q{i}</span><span class="text">{_e(q.question)}</span>'
        f'<span class="focus">{_e(q.focus)}</span></header><div class="grid">'
        f'<div><div class="sub">Expected answer points</div>{_li(q.expected_points, "-")}</div>'
        f'<div><div class="sub">Evaluation criteria</div>{_li(q.evaluation_criteria, "-")}</div>'
        f'<div><div class="sub">Suggested follow-ups</div>{_li(q.follow_ups, "-")}</div></div>'
        f'<div class="rate">Rating: ① ② ③ ④ ⑤ &nbsp;&nbsp; Notes: ______________________________________________</div></article>'
        for i, q in enumerate(content.questions, 1)
    )

    fb_rows = "".join(
        f'<tr><td>Q{i} · {_e(q.focus)}</td><td class="r">1 &nbsp; 2 &nbsp; 3 &nbsp; 4 &nbsp; 5</td><td></td></tr>'
        for i, q in enumerate(content.questions, 1)
    )
    feedback = (
        '<section class="feedback-section"><h2>Interviewer feedback</h2>'
        '<table class="feedback"><thead><tr><th style="width:38%">Area</th><th style="width:22%">Rating (1 = poor, 5 = excellent)</th>'
        f'<th>Notes</th></tr></thead><tbody>{fb_rows}'
        '<tr><td>Communication</td><td class="r">1 &nbsp; 2 &nbsp; 3 &nbsp; 4 &nbsp; 5</td><td></td></tr>'
        '<tr><td><b>Overall</b></td><td class="r">1 &nbsp; 2 &nbsp; 3 &nbsp; 4 &nbsp; 5</td><td></td></tr></tbody></table>'
        '<div class="sub">Final recommendation</div><div class="decision"><span>Strong hire</span><span>Hire</span>'
        '<span>Hold</span><span>No hire</span></div><div class="sub">Comments</div><div class="lines"></div>'
        '<div class="sign"><div>Interviewer name</div><div>Signature and date</div></div></section>'
    )

    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Interviewer Report – {_e(name)}</title><style>{CSS}</style></head>
<body>
<div class="toolbar"><span>Interviewer Report · {_e(name)}</span><button id="print" type="button">Print / Save as PDF</button></div>
<main class="page">
<header class="band"><div><div class="eyebrow">TalentMatch AI · Interviewer Report</div><h1>{_e(name)}</h1>
<div class="role">Interview for {_e(job.role_title)}{' · ' + _e(job.seniority) if job.seniority and job.seniority != 'Not specified' else ''}</div></div>
<div class="meta"><b>Confidential</b>Report date: {today}<br>Resume: {_e(cand.filename)}</div></header>

<section class="glance" aria-label="Candidate at a glance">{glance}</section>

<h2>Who is the candidate</h2>
<p class="intro">{_e(n.candidate_summary)}</p>
{f'<p class="intro"><b>From the resume:</b> {_e(r.summary)}</p>' if r.summary and r.summary.strip() != n.candidate_summary.strip() else ''}

<div class="cols">
<section><h2>Career timeline</h2><ol class="timeline">{timeline}</ol></section>
<section><h2>Background</h2>{background}</section>
</div>

<h2>Skills</h2>{skills}

{requirements}

<h2>Strengths and areas to probe</h2>
<div class="cols"><div class="box good"><h3>Strengths</h3>{_li(m.strengths)}</div>
<div class="box warn"><h3>Areas to probe</h3>{_li(m.gaps, "No significant gaps found")}
<p class="ev" style="margin:6px 0 0">{_e(m.experience_assessment)}</p></div></div>

<h2>Interview questions</h2>
{questions}

{feedback}

<footer class="note">Generated by TalentMatch AI from the resume screening analysis (Amazon Bedrock Nova) on {today}.
AI findings are a starting point: verify them in the interview. Judge only job-related evidence.
CONFIDENTIAL: for internal hiring use only; do not share outside the interview panel.</footer>
</main>
<script>{_PRINT_JS}</script>
</body></html>"""
