import { FileText } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { cn, fileExt, formatBytes } from "../lib/format";

export const MAX_FILES = 200;
export const MAX_MB = 10;
export const ACCEPT = ".pdf,.docx,.txt";
const OK_EXT = ["pdf", "docx", "txt"];

/** Returns accepted files and human-readable rejection reasons. */
export function validateFiles(files: File[], existing: number, max = MAX_FILES): { ok: File[]; problems: string[] } {
  const ok: File[] = [];
  const problems: string[] = [];
  for (const f of files) {
    const ext = fileExt(f.name);
    if (ext === "doc") problems.push(`${f.name}: legacy .doc isn't supported. Save it as .docx or PDF.`);
    else if (!OK_EXT.includes(ext)) problems.push(`${f.name}: unsupported file type.`);
    else if (f.size === 0) problems.push(`${f.name}: the file is empty.`);
    else if (f.size > MAX_MB * 1024 * 1024) problems.push(`${f.name}: larger than ${MAX_MB} MB.`);
    else if (existing + ok.length >= max) {
      problems.push(`Only ${max} files allowed. Extra files were skipped.`);
      break;
    } else ok.push(f);
  }
  return { ok, problems };
}

export function useDrop(onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  return {
    over,
    props: {
      onDragEnter: (e: DragEvent) => {
        e.preventDefault();
        depth.current++;
        setOver(true);
      },
      onDragOver: (e: DragEvent) => e.preventDefault(),
      onDragLeave: () => {
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setOver(false);
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        onFiles(Array.from(e.dataTransfer.files));
      },
    },
  };
}

export function ExtBadge({ name }: { name: string }) {
  const ext = fileExt(name);
  const tone =
    ext === "pdf" ? "bg-rose-100 text-rose-700" : ext === "docx" ? "bg-sky-100 text-sky-700" : "bg-slate-100 text-slate-600";
  return (
    <span className={cn("grid h-8 w-10 shrink-0 place-items-center rounded-lg text-[10px] font-bold uppercase", tone)}>
      {ext || "?"}
    </span>
  );
}

interface DropZoneProps {
  over: boolean;
  dropProps: ReturnType<typeof useDrop>["props"];
  onBrowse: () => void;
  icon: ReactNode;
  title: string;
  hint: string;
  compact?: boolean;
  className?: string;
}

export function DropZone({ over, dropProps, onBrowse, icon, title, hint, compact, className }: DropZoneProps) {
  return (
    <motion.div
      {...(dropProps as object)}
      animate={{ scale: over ? 1.015 : 1 }}
      transition={{ type: "spring", stiffness: 400, damping: 25 }}
      className={cn(
        "relative flex cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl border-2 border-dashed text-center transition-colors",
        compact ? "min-h-28 gap-2 p-4 sm:flex-row sm:gap-4" : "min-h-64 gap-4 p-6",
        over ? "border-violet-500 bg-violet-50/80" : "border-slate-200 bg-white/50 hover:border-violet-300 hover:bg-white/80",
        className,
      )}
      onClick={onBrowse}
    >
      <AnimatePresence>
        {over && (
          <motion.span
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,rgb(139_92_246/0.15),transparent_70%)]"
          />
        )}
      </AnimatePresence>
      <motion.span
        animate={over ? { y: -6, rotate: -6 } : { y: [0, -4, 0] }}
        transition={over ? { type: "spring", stiffness: 300 } : { duration: 3, repeat: Infinity, ease: "easeInOut" }}
        className={cn(
          "grid place-items-center rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-600 text-white shadow-lg shadow-violet-500/30",
          compact ? "size-10" : "size-14",
        )}
      >
        {icon}
      </motion.span>
      <div className={cn(compact && "sm:text-left")}>
        <p className="text-sm font-semibold">{over ? "Release to add" : title}</p>
        <p className="mt-0.5 text-xs text-slate-500">
          {hint} ·{" "}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onBrowse();
            }}
            className="font-semibold text-violet-700 underline-offset-2 hover:underline"
          >
            browse files
          </button>
        </p>
      </div>
    </motion.div>
  );
}

/** Selected single file (e.g. a JD document) with replace/remove actions. */
export function SelectedFile({ file, onReplace, onRemove, className }: {
  file: File;
  onReplace: () => void;
  onRemove: () => void;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-4 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-6 text-center",
        className,
      )}
    >
      <motion.span
        initial={{ scale: 0.6, rotate: -10 }}
        animate={{ scale: 1, rotate: 0 }}
        transition={{ type: "spring", stiffness: 300, damping: 15 }}
        className="grid size-14 place-items-center rounded-2xl bg-white text-emerald-600 shadow-sm"
      >
        <FileText className="size-7" aria-hidden />
      </motion.span>
      <div>
        <p className="max-w-xs truncate font-medium">{file.name}</p>
        <p className="text-xs text-slate-500">{formatBytes(file.size)}</p>
      </div>
      <div className="flex gap-2">
        <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={onReplace}>
          Replace
        </button>
        <button type="button" className="btn-ghost !py-1.5 text-xs text-rose-600" onClick={onRemove}>
          Remove
        </button>
      </div>
    </div>
  );
}
