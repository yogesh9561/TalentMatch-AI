import { ArrowUpDown, Search, X } from "lucide-react";
import { motion } from "motion/react";
import { RECOMMENDATIONS, REC_STYLE, cn } from "../lib/format";
import type { Recommendation } from "../types";

export type SortKey = "score" | "skills" | "experience" | "name";
export type Filter = "All" | Recommendation;

interface Props {
  query: string;
  onQuery: (q: string) => void;
  filter: Filter;
  onFilter: (f: Filter) => void;
  sort: SortKey;
  onSort: (s: SortKey) => void;
  counts: Record<Filter, number>;
}

export default function Toolbar({ query, onQuery, filter, onFilter, sort, onSort, counts }: Props) {
  const filters: Filter[] = ["All", ...RECOMMENDATIONS];
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div role="radiogroup" aria-label="Filter by recommendation" className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {filters.map((f) => {
          const active = f === filter;
          return (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onFilter(f)}
              className={cn(
                "relative flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors",
                active ? "text-white" : "text-slate-600 hover:bg-white/80",
              )}
            >
              {active && (
                <motion.span
                  layoutId="filter-pill"
                  className="absolute inset-0 -z-10 rounded-full bg-ink shadow-md"
                  transition={{ type: "spring", stiffness: 500, damping: 35 }}
                />
              )}
              {f !== "All" && <span className={cn("size-1.5 rounded-full", REC_STYLE[f].dot)} aria-hidden />}
              {f}
              <span className={cn("tabular-nums text-xs", active ? "text-white/60" : "text-slate-400")}>{counts[f]}</span>
            </button>
          );
        })}
      </div>

      <div className="flex gap-2">
        <div className="relative flex-1 lg:w-64 lg:flex-none">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <label htmlFor="candidate-search" className="sr-only">
            Search candidates
          </label>
          <input
            id="candidate-search"
            type="search"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder="Search…"
            className="w-full rounded-full border border-slate-200 bg-white/80 py-2 pl-9 pr-8 text-sm transition placeholder:text-slate-400 focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10 [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => onQuery("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <div className="relative">
          <ArrowUpDown className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <label htmlFor="candidate-sort" className="sr-only">
            Sort candidates
          </label>
          <select
            id="candidate-sort"
            value={sort}
            onChange={(e) => onSort(e.target.value as SortKey)}
            className="appearance-none rounded-full border border-slate-200 bg-white/80 py-2 pl-9 pr-4 text-sm font-medium transition focus:border-violet-400 focus:outline-none focus:ring-4 focus:ring-violet-500/10"
          >
            <option value="score">Best match</option>
            <option value="skills">Skills match</option>
            <option value="experience">Experience match</option>
            <option value="name">Name A–Z</option>
          </select>
        </div>
      </div>
    </div>
  );
}
