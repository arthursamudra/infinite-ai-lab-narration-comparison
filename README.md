# Infinite AI Lab — Option 3 (Request Replay Timeline) + Voice Narration (Tandem v2)

## Run locally
```bash
npm install
npm run dev
# open http://localhost:3000/replay
```

## What’s included
- Prompt textbox with runtime **prompt token estimation**
- Max output tokens slider (drives the simulated decode loop)
- Narration is **blocking** (stages don't advance until narration ends)
- Telemetry sampling + charts are **gated** to the sampling stage
- Persisted comparison: air vs liquid, with % deltas (avg power, energy per request, energy per token)

## Real lab replacement
- Prompt tokens:
  - Replace estimator with exact token usage from model runtime / API response.
- Power telemetry:
  - Replace synthetic GPU power with NVIDIA NVML/DCGM samples (W).
  - Optionally add Supermicro BMC/Redfish system + cooling power.
- Math remains: Energy(J) = Σ(Power(W) × Δt(s)).
