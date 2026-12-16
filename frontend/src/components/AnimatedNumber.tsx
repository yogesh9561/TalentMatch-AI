import { animate, useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";
import { EASE } from "../lib/format";

interface Props {
  value: number;
  decimals?: number;
  suffix?: string;
  delay?: number;
  duration?: number;
}

/** Counts smoothly from the currently displayed value to `value`. */
export default function AnimatedNumber({ value, decimals = 0, suffix = "", delay = 0, duration = 1 }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(0);
  const reduce = useReducedMotion();

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const fmt = (v: number) => `${v.toFixed(decimals)}${suffix}`;
    if (reduce) {
      shown.current = value;
      node.textContent = fmt(value);
      return;
    }
    const controls = animate(shown.current, value, {
      duration,
      delay,
      ease: EASE,
      onUpdate: (v) => {
        shown.current = v;
        node.textContent = fmt(v);
      },
    });
    return () => controls.stop();
  }, [value, decimals, suffix, delay, duration, reduce]);

  return (
    <span ref={ref} className="tabular-nums">
      {`${(0).toFixed(decimals)}${suffix}`}
    </span>
  );
}
