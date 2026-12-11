import { Clay } from "@/components/landing/bits";

export default function NotFound() {
  return (
    <main id="main" className="grid min-h-dvh place-items-center bg-paper px-6 text-center">
      <div className="flex flex-col items-center">
        <Clay width={200} className="w-[200px]" alt="Perry, a teal platypus in clay" />
        <p className="mt-8 text-[18px] font-semibold tabular-nums text-ink-3">404</p>
        <h1 className="serif mt-2 text-[48px] md:text-[64px]">Nothing here.</h1>
        <a href="/" className="press mt-8 inline-flex h-12 items-center rounded-full bg-ink px-6 text-[16px] font-semibold text-paper">Back to Perry</a>
      </div>
    </main>
  );
}
