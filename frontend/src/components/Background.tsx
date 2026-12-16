/** Soft animated aurora + fading grid. Purely decorative. */
export default function Background() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-canvas">
      <div className="absolute -left-40 -top-48 size-[40rem] rounded-full bg-violet-300/45 blur-[110px] animate-aurora" />
      <div className="absolute -right-48 top-1/4 size-[34rem] rounded-full bg-sky-300/35 blur-[110px] animate-aurora [animation-delay:-7s]" />
      <div className="absolute -bottom-56 left-1/3 size-[32rem] rounded-full bg-fuchsia-300/30 blur-[110px] animate-aurora [animation-delay:-14s]" />
      <div className="absolute inset-0 bg-[linear-gradient(to_right,rgb(18_16_31/0.045)_1px,transparent_1px),linear-gradient(to_bottom,rgb(18_16_31/0.045)_1px,transparent_1px)] bg-[size:48px_48px] [mask-image:radial-gradient(ellipse_70%_55%_at_50%_0%,black_20%,transparent_80%)]" />
      <div className="absolute inset-0 bg-[radial-gradient(rgb(18_16_31/0.06)_1px,transparent_1px)] bg-[size:3px_3px] opacity-30 mix-blend-multiply" />
    </div>
  );
}
