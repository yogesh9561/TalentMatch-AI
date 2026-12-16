import { CloudUpload } from "lucide-react";
import { motion } from "motion/react";
import { useId, useRef, useState } from "react";
import { cn } from "../lib/format";

interface Props {
  accept: string;
  multiple?: boolean;
  title: string;
  hint: string;
  compact?: boolean;
  onFiles: (files: File[]) => void;
}

export default function Dropzone({ accept, multiple, title, hint, compact, onFiles }: Props) {
  const [drag, setDrag] = useState(false);
  const depth = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();

  return (
    <div
      role="button"
      tabIndex={0}
      aria-describedby={hintId}
      onClick={() => input.current?.click()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          input.current?.click();
        }
      }}
      onDragEnter={(e) => {
        e.preventDefault();
        depth.current += 1;
        setDrag(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDrag(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        depth.current = 0;
        setDrag(false);
        if (e.dataTransfer.files.length) onFiles(Array.from(e.dataTransfer.files));
      }}
      className={cn(
        "group relative flex cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl border-2 border-dashed text-center transition-all duration-300",
        compact ? "px-4 py-6" : "px-6 py-10",
        drag
          ? "scale-[1.015] border-violet-500 bg-violet-50/80 shadow-[0_0_0_6px_rgb(139_92_246/0.12)]"
          : "border-slate-300/80 bg-white/50 hover:border-violet-400 hover:bg-white/80",
      )}
    >
      {/* radial glow that follows the drag state */}
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_0%,rgb(139_92_246/0.18),transparent_60%)] transition-opacity duration-500",
          drag ? "opacity-100" : "opacity-0 group-hover:opacity-60",
        )}
      />
      <motion.span
        animate={drag ? { y: -6, scale: 1.1, rotate: -6 } : { y: 0, scale: 1, rotate: 0 }}
        transition={{ type: "spring", stiffness: 380, damping: 18 }}
        className="relative grid size-12 place-items-center rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-600 text-white shadow-lg shadow-violet-500/30"
      >
        <CloudUpload className="size-5.5" aria-hidden />
      </motion.span>
      <p className="relative mt-3 text-sm font-semibold text-slate-800">
        {drag ? "Release to add files" : title}
      </p>
      <p id={hintId} className="relative mt-1 text-xs text-slate-500">
        {hint}
      </p>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          if (e.target.files?.length) onFiles(Array.from(e.target.files));
          e.target.value = "";
        }}
      />
    </div>
  );
}
