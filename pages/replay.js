import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Play,
  RotateCcw,
  CheckCircle2,
  Timer,
  Cpu,
  Database,
  Activity,
  Snowflake,
  Flame,
  ChevronRight,
  Zap,
  Volume2,
  VolumeX,
  BarChart3,
} from "lucide-react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  AreaChart,
  Area,
} from "recharts";

const DT_SEC = 0.2;
const TOTAL_SAMPLES = 40; // ~8 seconds at 0.2s

const STAGES = [
  { id: "t0", title: "t0 — Request starts", icon: Timer, desc: "We mark request start time to define the energy attribution window." },
  { id: "prefill", title: "Prefill (input processing)", icon: Activity, desc: "Input tokens are processed. GPU power ramps up." },
  { id: "decode", title: "Decode loop (token generation)", icon: ChevronRight, desc: "Tokens are generated step-by-step. This is the core inference loop." },
  { id: "sample", title: "Telemetry sampling (Δt = 200ms)", icon: Cpu, desc: "We sample GPU power repeatedly during the request window." },
  { id: "integrate", title: "Energy integration (Σ P×Δt)", icon: Zap, desc: "We compute joules per request by summing power×time slices." },
  { id: "persist", title: "Persist + compare profiles", icon: Database, desc: "Persist record for comparison: air vs liquid, energy/token, etc." },
  { id: "done", title: "Dashboard updated", icon: CheckCircle2, desc: "UI updates are complete and ready to compare runs." },
];

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

function format(n, d = 1) {
  const x = Number(n);
  if (!isFinite(x)) return "0";
  return x.toLocaleString(undefined, { maximumFractionDigits: d });
}

function wattsToJoules(powerW, dtSec) {
  return powerW * dtSec;
}

function avg(arr) {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function computeRunStats(samples, tokensOutTarget) {
  const powers = samples.map((s) => s.p);
  const avgPower = avg(powers);
  const peakPower = powers.length ? Math.max(...powers) : 0;
  const energyJ = samples.length ? samples[samples.length - 1].eTotal : 0;
  const ePerToken = energyJ / Math.max(1, tokensOutTarget);
  return { avgPower, peakPower, energyJ, ePerToken };
}

function percentBetter(a, b) {
  if (!a || a === 0) return 0;
  return ((a - b) / a) * 100;
}

function estimateTokensFromText(text) {
  const t = (text || "").trim();
  if (!t) return 1;
  const chars = t.length;
  const words = t.split(/\s+/).filter(Boolean).length;
  const byChars = Math.round(chars / 4);
  const byWords = Math.round(words * 1.3);
  return Math.max(1, Math.round((byChars + byWords) / 2));
}

function syntheticPowerAt(i, mode, tokensOutTarget) {
  const t = i / (TOTAL_SAMPLES - 1);
  const base = mode === "air" ? 145 : 135;
  const peak = mode === "air" ? 360 : 335;

  const ramp = 1 / (1 + Math.exp(-18 * (t - 0.12)));
  const taper = 1 / (1 + Math.exp(18 * (t - 0.92)));
  const level = 0.28 + 0.72 * ramp * taper;

  const noiseAmp = mode === "air" ? 0.09 : 0.05;
  const noise =
    1 + (Math.sin(i * 0.9) * 0.45 + (Math.random() - 0.5) * 0.55) * noiseAmp;

  const tokenScale = 1 + clamp((tokensOutTarget - 120) / 600, 0, 0.25);

  return Math.round((base + (peak - base) * level) * noise * tokenScale);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pickBestVoice(voices) {
  const preferred = [
    "Google UK English Female",
    "Google US English",
    "Microsoft Aria",
    "Microsoft Jenny",
    "Samantha",
    "Karen",
    "Veena",
  ];
  for (const name of preferred) {
    const v = voices.find((x) => (x.name || "").includes(name));
    if (v) return v;
  }
  const en = voices.find((x) => (x.lang || "").toLowerCase().startsWith("en"));
  return en || voices[0] || null;
}

function stopSpeech() {
  if (typeof window === "undefined") return;
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
}

function speakAsync(text, { voice, rate = 1.02, pitch = 1.0, volume = 1.0 } = {}) {
  return new Promise((resolve) => {
    if (typeof window === "undefined") return resolve("unsupported");
    if (!window.speechSynthesis) return resolve("unsupported");

    window.speechSynthesis.cancel();

    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.rate = rate;
    u.pitch = pitch;
    u.volume = volume;
    u.onend = () => resolve("ended");
    u.onerror = () => resolve("error");

    window.speechSynthesis.speak(u);
  });
}

function loadLast(mode) {
  try {
    return JSON.parse(localStorage.getItem(`lab:last:${mode}`) || "null");
  } catch {
    return null;
  }
}

function saveLast(mode, obj) {
  try {
    localStorage.setItem(`lab:last:${mode}`, JSON.stringify(obj));
  } catch {}
}

export default function Replay() {
  const [mode, setMode] = useState("air");
  const [running, setRunning] = useState(false);
  const [stageIndex, setStageIndex] = useState(0);

  const [prompt, setPrompt] = useState("Explain GPU cooling in simple terms.");
  const tokensIn = useMemo(() => estimateTokensFromText(prompt), [prompt]);

  const [maxTokens, setMaxTokens] = useState(160);
  const tokensOutTarget = useMemo(() => Math.max(1, Math.round(maxTokens)), [maxTokens]);
  const [tokensOutLive, setTokensOutLive] = useState(0);

  const [samples, setSamples] = useState([]);
  const samplesRef = useRef([]);
  useEffect(() => {
    samplesRef.current = samples;
  }, [samples]);

  const [energyJ, setEnergyJ] = useState(0);
  const [lastAir, setLastAir] = useState(null);
  const [lastLiquid, setLastLiquid] = useState(null);

  const [narrationOn, setNarrationOn] = useState(true);
  const [voices, setVoices] = useState([]);
  const [voice, setVoice] = useState(null);
  const [speechStatus, setSpeechStatus] = useState("idle");

  const tickerRef = useRef(null);
  const runIdRef = useRef(0);

  const allowSamplingRef = useRef(false);
  const allowTokenRef = useRef(false);
  const sampleIndexRef = useRef(0);

  const currentStage = STAGES[stageIndex];

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!window.speechSynthesis) {
      setSpeechStatus("unsupported");
      return;
    }
    const load = () => {
      const v = window.speechSynthesis.getVoices() || [];
      setVoices(v);
      setVoice((prev) => prev || pickBestVoice(v));
    };
    load();
    window.speechSynthesis.onvoiceschanged = load;
    return () => (window.speechSynthesis.onvoiceschanged = null);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setLastAir(loadLast("air"));
    setLastLiquid(loadLast("liquid"));
  }, [running]);

  const energyPerToken = useMemo(() => energyJ / Math.max(1, tokensOutTarget), [energyJ, tokensOutTarget]);
  const energyKwh = useMemo(() => energyJ / 3_600_000, [energyJ]);
  const progress = useMemo(() => clamp((samples.length / TOTAL_SAMPLES) * 100, 0, 100), [samples.length]);
  const powerSeries = useMemo(() => samples.map((s) => ({ x: s.i, power_w: s.p })), [samples]);
  const energySeries = useMemo(() => samples.map((s) => ({ x: s.i, energy_j: s.eTotal })), [samples]);

  const comparison = useMemo(() => {
    if (!lastAir || !lastLiquid) return null;
    const eSave = percentBetter(lastAir.energyJ, lastLiquid.energyJ);
    const pSave = percentBetter(lastAir.avgPower, lastLiquid.avgPower);
    const tSave = percentBetter(lastAir.ePerToken, lastLiquid.ePerToken);
    return { eSave, pSave, tSave };
  }, [lastAir, lastLiquid]);

  function hardStop() {
    clearInterval(tickerRef.current);
    tickerRef.current = null;
    allowSamplingRef.current = false;
    allowTokenRef.current = false;
    stopSpeech();
    setRunning(false);
  }

  function reset() {
    runIdRef.current = Date.now();
    hardStop();
    setStageIndex(0);
    setTokensOutLive(0);
    setSamples([]);
    setEnergyJ(0);
    sampleIndexRef.current = 0;
    allowSamplingRef.current = false;
    allowTokenRef.current = false;
    if (speechStatus !== "unsupported") setSpeechStatus("idle");
  }

  function startGatedSampler(runId) {
    clearInterval(tickerRef.current);

    tickerRef.current = setInterval(() => {
      if (runIdRef.current !== runId) return;

      if (allowTokenRef.current) {
        setTokensOutLive((prev) => clamp(prev + 3, 0, tokensOutTarget));
      }

      if (!allowSamplingRef.current) return;

      const i = sampleIndexRef.current;
      if (i >= TOTAL_SAMPLES) return;

      const p = syntheticPowerAt(i, mode, tokensOutTarget);
      const eSlice = wattsToJoules(p, DT_SEC);

      setSamples((prev) => {
        const totalE = (prev.length ? prev[prev.length - 1].eTotal : 0) + eSlice;
        const point = {
          i,
          t: i * DT_SEC,
          p,
          eSlice: Math.round(eSlice * 10) / 10,
          eTotal: Math.round(totalE * 10) / 10,
        };
        setEnergyJ(Math.round(totalE * 10) / 10);
        return prev.concat(point);
      });

      sampleIndexRef.current = i + 1;
    }, DT_SEC * 1000);
  }

  function buildPersistNarration() {
    const air = loadLast("air");
    const liquid = loadLast("liquid");

    if (air && liquid) {
      const eSave = percentBetter(air.energyJ, liquid.energyJ);
      const pSave = percentBetter(air.avgPower, liquid.avgPower);
      const tSave = percentBetter(air.ePerToken, liquid.ePerToken);
      return `Persist stage. We compare air versus liquid. Liquid cooling reduces average GPU power by about ${pSave.toFixed(
        1
      )} percent, total energy per request by about ${eSave.toFixed(
        1
      )} percent, and energy per generated token by about ${tSave.toFixed(
        1
      )} percent for similar workloads. This is the measurable efficiency story.`;
    }

    if (mode === "liquid") {
      return "Persist stage. Liquid cooling improves thermal headroom and reduces power spikes under AI workloads. Run the air profile next to compare the energy difference.";
    }

    return "Persist stage. Air cooling works, but thermal headroom is lower. Run liquid next to see the measurable reduction in power spikes and total energy per request.";
  }

  async function runStagesSequentially(runId) {
    const scripts = {
      t0: `Request starts now. We timestamp the start time. Prompt tokens are estimated from your input: ${tokensIn}. Max output tokens is set to ${tokensOutTarget}.`,
      prefill: "Prefill phase. The model processes the input prompt and ramps up GPU compute.",
      decode: "Decode loop. The model generates tokens step by step. Watch the live token counter move.",
      sample: "Telemetry sampling. We now sample GPU power every two hundred milliseconds. Watch the power and energy graphs draw live.",
      integrate: "Now we compute energy. We sum power times time slices to get joules per request.",
      persist: buildPersistNarration(),
      done: "Dashboard updated. You can compare energy per request and energy per token across air versus liquid runs.",
    };

    const BETWEEN_STAGE_PAUSE_MS = 900;
    const MIN_STAGE_DISPLAY_MS = 450;

    for (let idx = 0; idx < STAGES.length; idx++) {
      if (runIdRef.current !== runId) return;

      const stage = STAGES[idx];
      setStageIndex(idx);

      if (stage.id === "decode") {
        allowTokenRef.current = true;
        allowSamplingRef.current = false;
      } else if (stage.id === "sample") {
        allowTokenRef.current = true;
        allowSamplingRef.current = true;
      } else {
        allowTokenRef.current = false;
        allowSamplingRef.current = false;
      }

      await sleep(MIN_STAGE_DISPLAY_MS);

      const text = scripts[stage.id] || `${stage.title}. ${stage.desc}`;
      if (narrationOn && speechStatus !== "unsupported") {
        setSpeechStatus("speaking");
        await speakAsync(text, { voice, rate: 1.02, pitch: 1.0, volume: 1.0 });
        if (runIdRef.current !== runId) return;
        setSpeechStatus("idle");
      }

      if (stage.id === "sample") {
        while (sampleIndexRef.current < TOTAL_SAMPLES) {
          if (runIdRef.current !== runId) return;
          await sleep(120);
        }
        allowSamplingRef.current = false;
        allowTokenRef.current = false;
      }

      if (stage.id === "integrate") {
        await sleep(1200);
      }

      if (stage.id === "persist") {
        const s = samplesRef.current || [];
        const stats = computeRunStats(s, tokensOutTarget);
        const record = {
          mode,
          ts: Date.now(),
          prompt,
          tokensIn,
          tokensOut: tokensOutTarget,
          avgPower: stats.avgPower,
          peakPower: stats.peakPower,
          energyJ: stats.energyJ,
          ePerToken: stats.ePerToken,
        };
        saveLast(mode, record);
        setLastAir(loadLast("air"));
        setLastLiquid(loadLast("liquid"));
      }

      await sleep(BETWEEN_STAGE_PAUSE_MS);
    }
  }

  async function start() {
    const runId = Date.now();
    runIdRef.current = runId;

    clearInterval(tickerRef.current);
    stopSpeech();

    setRunning(true);
    setStageIndex(0);
    setSamples([]);
    setEnergyJ(0);
    setTokensOutLive(0);

    sampleIndexRef.current = 0;
    allowSamplingRef.current = false;
    allowTokenRef.current = false;

    startGatedSampler(runId);
    await runStagesSequentially(runId);

    if (runIdRef.current === runId) setRunning(false);
  }

  useEffect(() => {
    return () => {
      runIdRef.current = Date.now();
      clearInterval(tickerRef.current);
      stopSpeech();
    };
  }, []);

  const narrationBadge =
    speechStatus === "unsupported"
      ? "Voice unsupported in this browser"
      : narrationOn
      ? "Narration On"
      : "Narration Off";

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="max-w-7xl mx-auto px-6 py-8">
        <div className="flex items-start justify-between gap-6 flex-wrap">
          <div>
            <div className="text-3xl font-bold tracking-tight">
              Request Replay — Prompt Tokens + Max Tokens + Cooling Comparison
            </div>
            <div className="text-slate-300 mt-2 max-w-3xl">
              Prompt tokens are estimated from your text. Output length is driven by Max Tokens.
              Narration and telemetry are synchronized so the graphs draw live during the sampling stage.
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-3 bg-slate-900/50 border border-slate-800 rounded-2xl p-3">
              <div className="text-sm text-slate-300">Profile</div>
              <button
                onClick={() => setMode("air")}
                disabled={running}
                className={[
                  "px-3 py-2 rounded-xl text-sm border transition",
                  mode === "air"
                    ? "bg-slate-100 text-slate-950 border-slate-100"
                    : "bg-slate-900 text-slate-200 border-slate-700 hover:border-slate-500",
                  running ? "opacity-60 cursor-not-allowed" : "",
                ].join(" ")}
              >
                <span className="inline-flex items-center gap-2">
                  <Flame size={16} /> Air
                </span>
              </button>
              <button
                onClick={() => setMode("liquid")}
                disabled={running}
                className={[
                  "px-3 py-2 rounded-xl text-sm border transition",
                  mode === "liquid"
                    ? "bg-slate-100 text-slate-950 border-slate-100"
                    : "bg-slate-900 text-slate-200 border-slate-700 hover:border-slate-500",
                  running ? "opacity-60 cursor-not-allowed" : "",
                ].join(" ")}
              >
                <span className="inline-flex items-center gap-2">
                  <Snowflake size={16} /> Liquid
                </span>
              </button>
            </div>

            <div className="flex items-center gap-3 bg-slate-900/50 border border-slate-800 rounded-2xl p-3">
              <div className="text-sm text-slate-300 inline-flex items-center gap-2">
                {narrationOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
                Narration
              </div>

              <button
                onClick={() => {
                  if (speechStatus === "unsupported") return;
                  setNarrationOn((v) => !v);
                  stopSpeech();
                  if (speechStatus !== "unsupported") setSpeechStatus("idle");
                }}
                disabled={speechStatus === "unsupported"}
                className={[
                  "px-3 py-2 rounded-xl text-sm border transition",
                  narrationOn
                    ? "bg-slate-100 text-slate-950 border-slate-100"
                    : "bg-slate-900 text-slate-200 border-slate-700 hover:border-slate-500",
                  speechStatus === "unsupported" ? "opacity-60 cursor-not-allowed" : "",
                ].join(" ")}
              >
                {narrationOn ? "On" : "Off"}
              </button>

              <button
                onClick={() => {
                  if (!window.speechSynthesis) return;
                  window.speechSynthesis.pause();
                  setSpeechStatus("paused");
                }}
                disabled={speechStatus === "unsupported"}
                className="px-3 py-2 rounded-xl text-sm border border-slate-700 bg-slate-900 hover:border-slate-500 transition disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Pause
              </button>

              <button
                onClick={() => {
                  if (!window.speechSynthesis) return;
                  window.speechSynthesis.resume();
                  setSpeechStatus("speaking");
                }}
                disabled={speechStatus === "unsupported"}
                className="px-3 py-2 rounded-xl text-sm border border-slate-700 bg-slate-900 hover:border-slate-500 transition disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Resume
              </button>

              <button
                onClick={() => {
                  stopSpeech();
                  if (speechStatus !== "unsupported") setSpeechStatus("idle");
                }}
                disabled={speechStatus === "unsupported"}
                className="px-3 py-2 rounded-xl text-sm border border-slate-700 bg-slate-900 hover:border-slate-500 transition disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Stop
              </button>
            </div>
          </div>
        </div>

        <div className="mt-4 text-xs text-slate-400 flex flex-wrap gap-3 items-center">
          <span className="px-3 py-1 rounded-full border border-slate-800 bg-slate-950/50">
            {narrationBadge}
          </span>
          <span className="px-3 py-1 rounded-full border border-slate-800 bg-slate-950/50">
            Δt={DT_SEC}s • samples={samples.length}/{TOTAL_SAMPLES}
          </span>
          <span className="px-3 py-1 rounded-full border border-slate-800 bg-slate-950/50">
            Prompt tokens (est.): <span className="text-slate-100 font-semibold">{tokensIn}</span>
          </span>
          <span className="px-3 py-1 rounded-full border border-slate-800 bg-slate-950/50">
            Max output tokens: <span className="text-slate-100 font-semibold">{tokensOutTarget}</span>
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 mt-8">
          <div className="lg:col-span-4 bg-slate-900/40 border border-slate-800 rounded-3xl p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="text-lg font-semibold">Controls</div>
              <div className="text-xs text-slate-400">
                Profile: <span className="text-slate-100 font-semibold">{mode}</span>
              </div>
            </div>

            <div className="mt-4">
              <div className="text-sm font-semibold">Prompt</div>
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                disabled={running}
                rows={3}
                className="mt-2 w-full bg-slate-950/60 border border-slate-800 rounded-xl p-3 text-sm text-slate-100 placeholder:text-slate-500"
                placeholder="Type the prompt you want to run..."
              />
              <div className="mt-2 text-xs text-slate-400">
                Estimated prompt tokens: <span className="text-slate-100 font-semibold">{tokensIn}</span>
              </div>
            </div>

            <div className="mt-5">
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold">Max output tokens</div>
                <div className="text-xs text-slate-300">{tokensOutTarget}</div>
              </div>
              <input
                type="range"
                min={32}
                max={512}
                step={8}
                value={maxTokens}
                disabled={running}
                onChange={(e) => setMaxTokens(Number(e.target.value))}
                className="w-full mt-2"
              />
              <div className="text-xs text-slate-400 mt-1">
                Drives simulated decode length (demo). Real runtime returns actual token usage.
              </div>
            </div>

            <div className="mt-5 flex gap-3">
              <button
                onClick={start}
                disabled={running}
                className={[
                  "flex-1 inline-flex items-center justify-center gap-2 px-4 py-3 rounded-2xl font-semibold border transition",
                  running
                    ? "bg-slate-900 text-slate-500 border-slate-800 cursor-not-allowed"
                    : "bg-slate-100 text-slate-950 border-slate-100 hover:opacity-95",
                ].join(" ")}
              >
                <Play size={18} /> Run Request
              </button>
              <button
                onClick={reset}
                className="px-4 py-3 rounded-2xl border border-slate-700 bg-slate-900 hover:border-slate-500 transition"
              >
                <RotateCcw size={18} />
              </button>
            </div>

            <div className="mt-6 grid grid-cols-2 gap-4">
              <Kpi title="Prompt tokens (in)" value={tokensIn} />
              <Kpi title="Max tokens (out)" value={tokensOutTarget} />
              <Kpi title="Generated (live)" value={tokensOutLive} />
              <Kpi title="Stage" value={STAGES[stageIndex]?.id || "t0"} />
            </div>

            <div className="mt-6">
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold">Energy integration (Σ P×Δt)</div>
                <div className="text-xs text-slate-300">
                  {format(energyJ, 1)} J • {format(energyKwh, 6)} kWh
                </div>
              </div>

              <div className="mt-3 h-3 rounded-full bg-slate-800 overflow-hidden border border-slate-700">
                <motion.div
                  className="h-full bg-slate-100"
                  initial={{ width: "0%" }}
                  animate={{ width: `${progress}%` }}
                  transition={{ duration: 0.2 }}
                />
              </div>

              <div className="mt-3 text-sm text-slate-300">
                Energy grows only during <span className="text-slate-100 font-semibold">Telemetry sampling</span>.
              </div>
            </div>

            <div className="mt-6 bg-slate-950/50 border border-slate-800 rounded-2xl p-4">
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold inline-flex items-center gap-2">
                  <BarChart3 size={16} /> Air vs Liquid Comparison
                </div>
                <div className="text-xs text-slate-400">persisted locally</div>
              </div>

              {!comparison ? (
                <div className="text-sm text-slate-300 mt-3 leading-relaxed">
                  Run <span className="text-slate-100 font-semibold">Air</span> and{" "}
                  <span className="text-slate-100 font-semibold">Liquid</span> once each to see % savings.
                </div>
              ) : (
                <div className="mt-3 grid grid-cols-3 gap-3">
                  <MiniKpi title="Avg Power ↓" value={`${comparison.pSave.toFixed(1)}%`} />
                  <MiniKpi title="Energy/Req ↓" value={`${comparison.eSave.toFixed(1)}%`} />
                  <MiniKpi title="J/Token ↓" value={`${comparison.tSave.toFixed(1)}%`} />
                </div>
              )}

              <div className="text-xs text-slate-400 mt-3">
                Liquid is “better” here because it has lower power spikes and lower total energy for a comparable AI workload.
              </div>
            </div>

            <div className="mt-6">
              <div className="text-sm font-semibold">Voice selection</div>
              <select
                className="mt-2 w-full bg-slate-950/60 border border-slate-800 rounded-xl p-2 text-sm text-slate-100"
                value={voice?.name || ""}
                onChange={(e) => {
                  const v = voices.find((x) => x.name === e.target.value);
                  setVoice(v || null);
                }}
                disabled={speechStatus === "unsupported" || voices.length === 0}
              >
                {speechStatus === "unsupported" ? (
                  <option value="">Voice not supported</option>
                ) : voices.length === 0 ? (
                  <option value="">Loading voices…</option>
                ) : (
                  voices.map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.name} ({v.lang})
                    </option>
                  ))
                )}
              </select>
              <div className="text-xs text-slate-400 mt-2">
                Tip: choose a clear English voice for executive demos.
              </div>
            </div>
          </div>

          <div className="lg:col-span-8 bg-slate-900/40 border border-slate-800 rounded-3xl p-5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-lg font-semibold">Replay Timeline</div>
                <div className="text-sm text-slate-300 mt-1">
                  “Sampling” waits until the graphs finish drawing; narration blocks stage transitions.
                </div>
              </div>
              <div className="text-xs text-slate-300 bg-slate-950/60 border border-slate-800 rounded-xl px-3 py-2">
                Active stage: <span className="text-slate-100 font-semibold">{currentStage?.id}</span>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4">
              {STAGES.map((s, idx) => {
                const Icon = s.icon;
                const active = idx === stageIndex;
                const done = idx < stageIndex;
                return (
                  <div
                    key={s.id}
                    className={[
                      "rounded-2xl border p-4 transition",
                      active
                        ? "border-slate-100/50 bg-slate-100 text-slate-950"
                        : "border-slate-800 bg-slate-950/40 text-slate-200",
                    ].join(" ")}
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className={[
                          "h-10 w-10 rounded-xl grid place-items-center border",
                          active ? "bg-slate-950/10 border-slate-950/10" : "bg-slate-900 border-slate-800",
                        ].join(" ")}
                      >
                        <Icon size={18} className={active ? "text-slate-950" : "text-slate-100"} />
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold leading-tight flex items-center gap-2">
                          {s.title}
                          {done && (
                            <span className="inline-flex items-center gap-1 text-xs">
                              <CheckCircle2 size={14} />
                            </span>
                          )}
                        </div>
                        <div className={active ? "text-slate-700 text-sm mt-1" : "text-slate-400 text-sm mt-1"}>
                          {s.desc}
                        </div>
                      </div>
                    </div>

                    {active && running && (
                      <motion.div
                        className="mt-3 h-1.5 rounded-full bg-slate-950/20 overflow-hidden"
                        initial={{ opacity: 0.6 }}
                        animate={{ opacity: 1 }}
                        transition={{ duration: 0.4, repeat: Infinity, repeatType: "reverse" }}
                      />
                    )}
                  </div>
                );
              })}
            </div>

            <div className="mt-6 rounded-2xl border border-slate-800 bg-slate-950/40 p-4">
              <div className="text-sm font-semibold text-slate-100">What’s happening right now</div>
              <AnimatePresence mode="wait">
                <motion.div
                  key={currentStage?.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18 }}
                  className="text-sm text-slate-300 mt-2 leading-relaxed"
                >
                  <span className="text-slate-100 font-semibold">{currentStage?.title}:</span>{" "}
                  {currentStage?.desc}
                </motion.div>
              </AnimatePresence>

              <div className="text-xs text-slate-400 mt-3">
                Real lab replacements: tokenizer usage from runtime; power from NVML/DCGM; optional cooling/host power from Supermicro telemetry.
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 mt-6">
          <div className="lg:col-span-7 bg-slate-900/40 border border-slate-800 rounded-3xl p-5">
            <div className="flex items-center justify-between">
              <div className="text-lg font-semibold">GPU Power Samples</div>
              <div className="text-xs text-slate-300">Draws during “Telemetry sampling”.</div>
            </div>
            <div className="h-[260px] mt-4">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={powerSeries}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="x" hide />
                  <YAxis width={44} />
                  <Tooltip />
                  <Line type="monotone" dataKey="power_w" dot={false} strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-5 bg-slate-900/40 border border-slate-800 rounded-3xl p-5">
            <div className="flex items-center justify-between">
              <div className="text-lg font-semibold">Cumulative Energy (J)</div>
              <div className="text-xs text-slate-300">Grows as samples arrive.</div>
            </div>

            <div className="grid grid-cols-2 gap-4 mt-4">
              <Kpi title="Energy / request (J)" value={format(energyJ, 1)} />
              <Kpi title="Energy / token (J)" value={format(energyPerToken, 2)} />
            </div>

            <div className="h-[220px] mt-4">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={energySeries}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="x" hide />
                  <YAxis width={44} />
                  <Tooltip />
                  <Area type="monotone" dataKey="energy_j" strokeWidth={2} fillOpacity={0.25} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        <div className="mt-10 text-xs text-slate-400 leading-relaxed">
          Note: prompt token count is an estimator (demo). In production, show exact token usage from runtime responses.
        </div>
      </div>
    </div>
  );
}

function Kpi({ title, value }) {
  return (
    <div className="bg-slate-950/50 border border-slate-800 rounded-2xl p-4">
      <div className="text-xs text-slate-400">{title}</div>
      <div className="text-2xl font-semibold mt-2">{value}</div>
    </div>
  );
}

function MiniKpi({ title, value }) {
  return (
    <div className="bg-slate-950/50 border border-slate-800 rounded-2xl p-3">
      <div className="text-[11px] text-slate-400">{title}</div>
      <div className="text-lg font-semibold mt-1">{value}</div>
    </div>
  );
}
