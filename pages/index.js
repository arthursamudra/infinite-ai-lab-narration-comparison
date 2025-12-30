import Link from "next/link";

export default function Home() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center px-6">
      <div className="max-w-2xl w-full bg-slate-900/40 border border-slate-800 rounded-3xl p-8">
        <h1 className="text-3xl font-bold tracking-tight">Infinite AI Lab — Option 3</h1>
        <p className="text-slate-300 mt-3">
          Cinematic <span className="text-slate-100 font-semibold">Request Replay Timeline</span> with
          narration + graphs + energy attribution running together.
        </p>

        <div className="mt-6 flex flex-wrap gap-3">
          <Link
            href="/replay"
            className="inline-flex items-center justify-center px-5 py-3 rounded-2xl bg-slate-100 text-slate-950 font-semibold hover:opacity-95 transition"
          >
            Open Request Replay →
          </Link>
        </div>

        <div className="mt-8 text-xs text-slate-400 leading-relaxed">
          Run locally:
          <div className="mt-2 font-mono bg-slate-950/60 border border-slate-800 rounded-xl p-3">
            npm install<br/>
            npm run dev<br/>
            # open http://localhost:3000/replay
          </div>
        </div>
      </div>
    </div>
  );
}
