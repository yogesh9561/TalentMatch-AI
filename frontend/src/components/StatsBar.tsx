import { Gauge, Trophy, UserCheck, Users } from "lucide-react";
import { motion } from "motion/react";
import { EASE, RECOMMENDATIONS, REC_STYLE, trackSpotlight } from "../lib/format";
import type { ScoredCandidate } from "../types";
import AnimatedNumber from "./AnimatedNumber";

interface Props {
  scored: ScoredCandidate[];
  total: number;
}

export default function StatsBar({ scored, total }: Props) {
  const avg = scored.length ? scored.reduce((s, c) => s + c.match.match_score, 0) / scored.length : 0;
  const top = scored.length ? Math.max(...scored.map((c) => c.match.match_score)) : 0;
  const shortlisted = scored.filter((c) => c.narrative.recommendation.includes("Shortlist")).length;
  const dist = RECOMMENDATIONS.map((r) => ({ r, n: scored.filter((c) => c.narrative.recommendation === r).length }));

  const stats = [
    { label: "Screened", value: scored.length, sub: `of ${total} uploaded`, icon: Users },
    { label: "Shortlisted", value: shortlisted, sub: "strong + shortlist", icon: UserCheck },
    { label: "Average score", value: avg, sub: "across candidates", icon: Gauge },
    { label: "Top score", value: top, sub: "best match", icon: Trophy },
  ];

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {stats.map((s, i) => (
        <motion.div
          key={s.label}
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: EASE, delay: i * 0.06 }}
          whileHover={{ y: -3 }}
          onPointerMove={trackSpotlight}
          className="spotlight glass rounded-2xl p-4 transition-shadow duration-300 hover:shadow-[0_16px_44px_-14px_rgb(76_29_149/0.3)]"
        >
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">{s.label}</span>
            <s.icon className="size-4" aria-hidden />
          </div>
          <p className="mt-2 font-display text-3xl font-semibold tracking-tight">
            <AnimatedNumber value={s.value} duration={1} delay={0.1 + i * 0.06} />
          </p>
          <p className="text-xs text-slate-400">{s.sub}</p>
          {s.label === "Shortlisted" && scored.length > 0 && (
            <div className="mt-3 flex h-1.5 overflow-hidden rounded-full bg-slate-100" aria-label="Recommendation breakdown">
              {dist.map(({ r, n }) =>
                n ? (
                  <motion.span
                    key={r}
                    title={`${r}: ${n}`}
                    className={REC_STYLE[r].bar}
                    initial={{ width: 0 }}
                    animate={{ width: `${(n / scored.length) * 100}%` }}
                    transition={{ duration: 0.9, ease: EASE, delay: 0.3 }}
                  />
                ) : null,
              )}
            </div>
          )}
        </motion.div>
      ))}
    </div>
  );
}
