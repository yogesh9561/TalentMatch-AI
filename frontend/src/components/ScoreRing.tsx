import { motion } from "motion/react";
import { EASE, scoreColor } from "../lib/format";
import AnimatedNumber from "./AnimatedNumber";

interface Props {
  score: number;
  size?: number;
  stroke?: number;
  delay?: number;
  label?: boolean;
}

export default function ScoreRing({ score, size = 56, stroke = 5, delay = 0, label = false }: Props) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const color = scoreColor(score);

  return (
    <div
      className="relative grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
      role="img"
      aria-label={`Match score ${score} out of 100`}
    >
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-slate-200/80" />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: c * (1 - score / 100) }}
          transition={{ duration: 1.2, ease: EASE, delay }}
          style={{ filter: `drop-shadow(0 0 ${size / 14}px ${color}55)` }}
        />
      </svg>
      <span aria-hidden className="absolute flex flex-col items-center leading-none">
        <span className="font-display font-semibold tracking-tight" style={{ fontSize: size * 0.32 }}>
          <AnimatedNumber value={score} delay={delay} duration={1.2} />
        </span>
        {label && <span className="mt-1 text-[10px] font-medium uppercase tracking-widest text-slate-400">score</span>}
      </span>
    </div>
  );
}
