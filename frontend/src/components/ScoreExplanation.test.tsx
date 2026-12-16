import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Match, QualityFlag, RequirementAssessment } from "../types";
import ScoreExplanation, { QualityFlags } from "./ScoreExplanation";

const flag = (code: string, level: QualityFlag["level"], message = `${code} message`): QualityFlag => ({ code, level, message });
const req = (over: Partial<RequirementAssessment> = {}): RequirementAssessment => ({
  requirement: "Python", kind: "required_skill", status: "met", evidence: "Built APIs in Python", verified: true, ...over,
});
const match = (over: Partial<Match> = {}): Match => ({
  match_score: 80, match_level: "Excellent", skills_match_pct: 100, experience_match_pct: 90, matched_skills: [], missing_skills: [],
  experience_assessment: "", strengths: [], gaps: [], requirements: [], breakdown: null, ...over,
});

describe("QualityFlags", () => {
  it("renders nothing when there are no flags", () => {
    const { container } = render(<QualityFlags flags={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("makes review flags a prominent alert", () => {
    render(<QualityFlags flags={[flag("prompt_injection", "review", "Looks like instructions to an AI"), flag("borderline", "info")]} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Please review this result manually");
    expect(alert).toHaveTextContent("Looks like instructions to an AI");
    expect(alert).not.toHaveTextContent("borderline message"); // info notes stay out of the alert
  });

  it("keeps info notes available but collapsed", () => {
    render(<QualityFlags flags={[flag("borderline", "info"), flag("score_capped", "info")]} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("2 checks applied to this result")).toBeInTheDocument();
    expect(screen.getByText("borderline message")).toBeInTheDocument();
  });

  it("uses the singular for one note", () => {
    render(<QualityFlags flags={[flag("borderline", "info")]} />);
    expect(screen.getByText("1 check applied to this result")).toBeInTheDocument();
  });
});

describe("ScoreExplanation", () => {
  it("renders nothing for old results that have no breakdown or requirements", () => {
    const { container } = render(<ScoreExplanation match={match({ requirements: undefined, breakdown: undefined })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists each requirement with its status and the resume evidence", () => {
    render(<ScoreExplanation match={match({ requirements: [
      req(),
      req({ requirement: "AWS", status: "partial", evidence: "Used GCP, similar" }),
      req({ requirement: "Kubernetes", status: "not_met", evidence: "", kind: "nice_to_have" }),
    ] })} />);
    const items = within(screen.getByRole("list", { name: "Requirement by requirement" })).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("Python");
    expect(items[0]).toHaveTextContent("Met");
    expect(items[0]).toHaveTextContent("Built APIs in Python");
    expect(items[1]).toHaveTextContent("Partly");
    expect(items[2]).toHaveTextContent("Not found");
    expect(items[2]).toHaveTextContent("Nice to have");
  });

  it("explains requirements the AI credited without proof", () => {
    render(<ScoreExplanation match={match({ requirements: [req({ requirement: "Kubernetes", status: "not_met", verified: false, evidence: "Made-up quote" })] })} />);
    expect(screen.getByText(/couldn't be confirmed in the resume/)).toBeInTheDocument();
    expect(screen.queryByText(/Made-up quote/)).not.toBeInTheDocument(); // an unverified quote is never shown as evidence
  });

  it("shows the weighted breakdown, bonus and caps", () => {
    render(<ScoreExplanation match={match({ breakdown: {
      skills_pct: 80, must_haves_pct: 0, experience_pct: 70, education_pct: 100, nice_to_have_bonus: 2.5, raw_score: 71,
      caps_applied: ["A must-have requirement is missing"],
    } })} />);
    expect(screen.getByText("Required skills (45%)")).toBeInTheDocument();
    expect(screen.getByText("Must-haves (15%)")).toBeInTheDocument();
    expect(screen.getByText("80%")).toBeInTheDocument();
    expect(screen.getByText("+2.5 bonus for nice-to-have skills")).toBeInTheDocument();
    expect(screen.getByText(/Score limited: A must-have requirement is missing/)).toBeInTheDocument();
  });

  it("hides components that don't apply to the job", () => {
    render(<ScoreExplanation match={match({ breakdown: {
      skills_pct: null, must_haves_pct: 100, experience_pct: 70, education_pct: 100, nice_to_have_bonus: 0, raw_score: 90, caps_applied: [],
    } })} />);
    expect(screen.queryByText(/Required skills/)).not.toBeInTheDocument();
    expect(screen.queryByText(/bonus/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Score limited/)).not.toBeInTheDocument();
  });
});
