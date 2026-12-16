import wordmark from "../assets/cloudnaut-wordmark-dark.png";
import { cn } from "../lib/format";

export const FULL_NAME = "Cloudnaut TalentMatch AI";

/**
 * The Cloudnaut Technologies wordmark, shown directly on the page (no badge). This copy has the white
 * "cloudnaut" lettering of the original recolored to navy so it reads on the app's light background.
 */
export function CloudnautLogo({ size = "md", className }: { size?: "sm" | "md" | "lg"; className?: string }) {
  const h = { sm: "h-6", md: "h-7", lg: "h-11" }[size];
  return (
    <img
      src={wordmark}
      alt="Cloudnaut Technologies"
      className={cn(h, "w-auto select-none", className)}
      draggable={false}
    />
  );
}

/** "TalentMatch AI" with the brand gradient. */
export function ProductName({ className }: { className?: string }) {
  return (
    <span className={cn("font-display font-semibold tracking-tight", className)}>
      Talent<span className="text-gradient">Match</span>{" "}
      <span className="rounded-md bg-gradient-to-r from-violet-600 via-indigo-600 to-sky-500 px-1.5 py-0.5 text-[0.7em] font-bold uppercase tracking-wider text-white align-middle">
        AI
      </span>
    </span>
  );
}
