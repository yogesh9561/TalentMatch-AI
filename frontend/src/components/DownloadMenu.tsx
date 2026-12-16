import { ChevronDown, Download, FileJson, FileText, FileType } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { reportUrl, type ReportFormat } from "../api";
import { EASE, cn } from "../lib/format";
import { useDownload } from "./useDownload";

const OPTIONS: { format: ReportFormat; label: string; desc: string; icon: typeof FileText }[] = [
  { format: "pdf", label: "PDF report", desc: "Formatted, ready to share", icon: FileText },
  { format: "json", label: "JSON", desc: "Structured data for your ATS", icon: FileJson },
  { format: "txt", label: "Plain text", desc: "Paste into email or notes", icon: FileType },
];

interface Props {
  jobId: string;
  candidateId?: string;
  label?: string;
  variant?: "primary" | "ghost";
  disabled?: boolean;
}

export default function DownloadMenu({ jobId, candidateId, label = "Export", variant = "primary", disabled }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const download = useDownload();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((o) => !o)}
        className={cn(variant === "primary" ? "btn-primary !py-2" : "btn-ghost !py-2")}
      >
        <Download className="size-4" aria-hidden />
        {label}
        <ChevronDown className={cn("size-4 transition-transform duration-200", open && "rotate-180")} aria-hidden />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            id={menuId}
            role="menu"
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.97, transition: { duration: 0.12 } }}
            transition={{ duration: 0.2, ease: EASE }}
            className="absolute right-0 z-50 mt-2 w-64 origin-top-right rounded-2xl border border-slate-200/80 bg-white p-1.5 shadow-xl shadow-slate-900/10"
          >
            {OPTIONS.map(({ format, label, desc, icon: Icon }, i) => (
              <motion.button
                key={format}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  download(
                    reportUrl(jobId, format, candidateId),
                    `screening-report${candidateId ? `-${candidateId}` : ""}.${format}`,
                  );
                }}
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: i * 0.04 }}
                className="flex w-full items-center gap-3 rounded-xl p-2.5 text-left transition hover:bg-violet-50 focus-visible:bg-violet-50"
              >
                <span className="grid size-9 place-items-center rounded-lg bg-slate-100 text-slate-600">
                  <Icon className="size-4.5" aria-hidden />
                </span>
                <span>
                  <span className="block text-sm font-medium">{label}</span>
                  <span className="block text-xs text-slate-500">{desc}</span>
                </span>
              </motion.button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
