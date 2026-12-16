import { FileText, X } from "lucide-react";
import { motion } from "motion/react";
import { cn, fileExt, formatBytes } from "../lib/format";

const EXT_TONE: Record<string, string> = {
  pdf: "bg-rose-50 text-rose-600",
  docx: "bg-sky-50 text-sky-600",
  txt: "bg-slate-100 text-slate-600",
};

export default function FileChip({ file, onRemove }: { file: File; onRemove: () => void }) {
  const ext = fileExt(file.name);
  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: 8, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95, transition: { duration: 0.15 } }}
      transition={{ type: "spring", stiffness: 500, damping: 35 }}
      className="group flex items-center gap-3 rounded-xl border border-slate-200/80 bg-white/80 px-3 py-2"
    >
      <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", EXT_TONE[ext] ?? EXT_TONE.txt)}>
        <FileText className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-slate-800">{file.name}</p>
        <p className="text-xs text-slate-500">
          {ext.toUpperCase()} · {formatBytes(file.size)}
        </p>
      </div>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${file.name}`}
        className="rounded-full p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
      >
        <X className="size-4" />
      </button>
    </motion.li>
  );
}
