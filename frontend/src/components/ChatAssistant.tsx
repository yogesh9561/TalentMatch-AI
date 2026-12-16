import { Bot, MessageCircle, SendHorizontal, Sparkles, Trash2, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { askAssistant, type ChatTurn } from "../api";
import { EASE } from "../lib/format";
import { OPEN_CHAT_EVENT } from "./AppDrawer";

const STORAGE_KEY = "tm:chat";
const SUGGESTIONS = [
  "Find Python developers with 3+ years of experience",
  "Who has an AWS certification?",
  "Which candidates are from IIT?",
  "Why were candidates rejected recently?",
  "Candidates screened over 2 months ago who are a good fit",
];

function load(): ChatTurn[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((m) => m && typeof m.content === "string").slice(-40) : [];
  } catch {
    return [];
  }
}

/** Three bouncing dots while the assistant searches. */
function Typing() {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex w-fit items-center gap-2 rounded-2xl bg-slate-100 px-3 py-2.5 text-slate-500"
      role="status"
      aria-label="Searching the candidate library"
    >
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="size-1.5 rounded-full bg-violet-500"
          animate={{ y: [0, -4, 0], opacity: [0.4, 1, 0.4] }}
          transition={{ duration: 0.9, repeat: Infinity, delay: i * 0.15, ease: "easeInOut" }}
        />
      ))}
      <span className="text-xs">Searching the library…</span>
    </motion.div>
  );
}

/**
 * Floating recruiter assistant. Desktop: a card anchored bottom-right. Phones: a full-screen sheet
 * (uses dynamic viewport height so the mobile keyboard doesn't hide the input).
 */
export default function ChatAssistant() {
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<ChatTurn[]>(load);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  // the app drawer opens the assistant through this event
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_CHAT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_EVENT, onOpen);
  }, []);

  useEffect(() => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(turns));
  }, [turns]);

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [open, turns, busy, error]);

  // focus the input on open, return focus to the launcher on close
  useEffect(() => {
    if (open) {
      const t = window.setTimeout(() => inputRef.current?.focus(), 250);
      wasOpen.current = true;
      return () => window.clearTimeout(t);
    }
    if (wasOpen.current) launcherRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // lock page scroll behind the full-screen sheet on phones
  useEffect(() => {
    if (!open || !window.matchMedia("(max-width: 639px)").matches) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || busy) return;
    const next: ChatTurn[] = [...turns, { role: "user", content }];
    setTurns(next);
    setInput("");
    setError(null);
    setBusy(true);
    try {
      const { reply } = await askAssistant(next);
      setTurns([...next, { role: "assistant", content: reply || "I couldn't find an answer to that." }]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <AnimatePresence>
        {!open && (
          <motion.button
            ref={launcherRef}
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Open the candidate assistant"
            initial={{ opacity: 0, scale: 0.6, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.6, y: 20 }}
            whileHover={{ scale: 1.06 }}
            whileTap={{ scale: 0.95 }}
            transition={{ type: "spring", stiffness: 400, damping: 24 }}
            className="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-full bg-gradient-to-r from-violet-600 to-indigo-500 px-4 py-3 font-medium text-white shadow-xl shadow-violet-500/30 sm:bottom-6 sm:right-6"
          >
            {/* soft pulse ring draws the eye without being noisy */}
            <motion.span
              aria-hidden
              className="absolute inset-0 -z-10 rounded-full bg-violet-500"
              animate={{ scale: [1, 1.35], opacity: [0.45, 0] }}
              transition={{ duration: 2.2, repeat: Infinity, ease: "easeOut" }}
            />
            <motion.span
              animate={{ rotate: [0, -10, 10, -6, 0] }}
              transition={{ duration: 1.2, repeat: Infinity, repeatDelay: 4 }}
              className="flex"
            >
              <MessageCircle className="size-5" aria-hidden />
            </motion.span>
            <span className="hidden sm:inline">Ask AI</span>
          </motion.button>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {open && (
          <motion.section
            role="dialog"
            aria-label="Candidate assistant"
            initial={{ opacity: 0, y: 40, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 30, scale: 0.96 }}
            transition={{ duration: 0.35, ease: EASE }}
            style={{ transformOrigin: "bottom right" }}
            className="fixed inset-0 z-50 flex h-dvh w-full flex-col overflow-hidden bg-white shadow-2xl sm:inset-auto sm:bottom-6 sm:right-6 sm:h-[min(640px,calc(100dvh-3rem))] sm:w-[min(420px,calc(100vw-3rem))] sm:rounded-3xl sm:border sm:border-slate-200"
          >
            <header className="flex items-center gap-3 bg-gradient-to-r from-violet-600 to-indigo-500 px-4 py-3 text-white">
              <motion.span
                initial={{ rotate: -20, scale: 0.6 }}
                animate={{ rotate: 0, scale: 1 }}
                transition={{ type: "spring", stiffness: 300, damping: 14, delay: 0.1 }}
                className="grid size-9 place-items-center rounded-full bg-white/20"
              >
                <Bot className="size-5" aria-hidden />
              </motion.span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">Candidate assistant</p>
                <p className="flex items-center gap-1.5 truncate text-xs text-violet-100">
                  <span className="relative flex size-1.5">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-300 opacity-75" />
                    <span className="relative inline-flex size-1.5 rounded-full bg-emerald-300" />
                  </span>
                  Searches all past screenings · read-only
                </p>
              </div>
              {turns.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setTurns([]);
                    setError(null);
                  }}
                  className="rounded-full p-2 hover:bg-white/15"
                  aria-label="Clear conversation"
                  title="Clear conversation"
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-full p-2 hover:bg-white/15"
                aria-label="Close assistant"
              >
                <X className="size-5" aria-hidden />
              </button>
            </header>

            <div className="flex-1 space-y-3 overflow-y-auto overscroll-contain bg-slate-50/60 px-4 py-4 text-sm" aria-live="polite">
              {turns.length === 0 && (
                <div className="space-y-3">
                  <motion.p
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.15 }}
                    className="flex gap-2 text-slate-600"
                  >
                    <Sparkles className="mt-0.5 size-4 shrink-0 text-violet-500" aria-hidden />
                    Ask about any candidate screened before: skills, college, certificates, experience, or why someone
                    was rejected.
                  </motion.p>
                  <div className="flex flex-col gap-1.5">
                    {SUGGESTIONS.map((s, i) => (
                      <motion.button
                        key={s}
                        type="button"
                        onClick={() => send(s)}
                        initial={{ opacity: 0, x: -14 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ delay: 0.25 + i * 0.07, ease: EASE }}
                        whileHover={{ x: 3 }}
                        whileTap={{ scale: 0.98 }}
                        className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-slate-700 hover:border-violet-300 hover:bg-violet-50"
                      >
                        {s}
                      </motion.button>
                    ))}
                  </div>
                </div>
              )}

              {turns.map((t, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 10, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: 0.25, ease: EASE }}
                  className={t.role === "user" ? "flex justify-end" : "flex justify-start"}
                  style={{ transformOrigin: t.role === "user" ? "bottom right" : "bottom left" }}
                >
                  <p
                    className={
                      "max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 leading-relaxed " +
                      (t.role === "user"
                        ? "rounded-br-md bg-ink text-white"
                        : "rounded-bl-md border border-slate-200 bg-white text-slate-800 shadow-sm")
                    }
                  >
                    {t.content}
                  </p>
                </motion.div>
              ))}

              <AnimatePresence>{busy && <Typing />}</AnimatePresence>
              {error && (
                <motion.p
                  role="alert"
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: [0, -4, 4, -2, 0] }}
                  className="rounded-xl bg-rose-50 px-3 py-2 text-rose-700"
                >
                  {error}
                </motion.p>
              )}
              <div ref={endRef} />
            </div>

            <form
              className="flex items-end gap-2 border-t border-slate-100 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
              onSubmit={(e) => {
                e.preventDefault();
                send(input);
              }}
            >
              <label htmlFor="chat-input" className="sr-only">
                Your question
              </label>
              <textarea
                id="chat-input"
                ref={inputRef}
                value={input}
                maxLength={2000}
                rows={1}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send(input);
                  }
                }}
                placeholder="Ask about candidates…"
                className="max-h-28 min-h-10 flex-1 resize-none rounded-xl border border-slate-200 px-3 py-2 text-base focus:border-violet-400 focus:outline-2 focus:outline-violet-500 sm:text-sm"
              />
              <motion.button
                type="submit"
                disabled={busy || !input.trim()}
                whileTap={{ scale: 0.9 }}
                className="btn-primary !px-3 !py-2.5"
                aria-label="Send"
              >
                <SendHorizontal className="size-4" aria-hidden />
              </motion.button>
            </form>
          </motion.section>
        )}
      </AnimatePresence>
    </>
  );
}
