# AI evaluation summary

Each AI module has a reproducible evaluation script with a fixed split: settings were chosen on
DEV/TUNE, and the numbers below are on held-out TEST data. Every module is compared with simpler
baselines. Each detailed report states its data, protocol and limitations, so read those before
quoting a number.

| Module | Question asked | Headline result (TEST) | Baseline | Report |
|---|---|---|---|---|
| **Photo search** (fabric descriptor; CLIP optional) | A shopper photographs a catalogue item (fabric or garment): is that product ranked first? | R@1 **35.0%**, R@10 **74.4%**, MRR 0.483 on simulated phone photos (595-image gallery incl. garments) | colour histogram R@1 22.5%; random 0.5% | [image-search.md](image-search.md) |
| **Shopping assistant**: query understanding | Does a message (English/Hinglish, follow-ups, prompt injection) become the right intent and filters? | intent accuracy **93.8%**, filter F1 **98.7%** (rule extractor) | n/a (Gemini row pending) | [shopping-assistant.md](shopping-assistant.md) |
| **Product matching** ("pairs well with", "more like this") | Would a person agree with the suggestions? | judged good: **79%** pairs-well-with, **72%** more-like-this; score ROC-AUC 0.74 / 0.91 | random eligible candidates 62% / 50% | [product-matching.md](product-matching.md) |
| **Demand intelligence**: grouping searches | Are differently-worded searches for the same fabric grouped together? | B-cubed F1 **0.952**, precision 1.000 (hybrid) | exact text 0.644; embeddings only 0.743 | [demand-intelligence.md](demand-intelligence.md) |
| **Demand intelligence**: trend flag | How often does steady demand get falsely flagged "rising"? | **≤ 4.3%** false alarms across sizes; detection grows with group size | (by design: p < 0.05, ≥ 25% and ≥ 5 people) | [demand-intelligence.md](demand-intelligence.md) |
| **Forecasting** | How far off are 1–8-week demand forecasts, and are the ranges honest? | WAPE **0.636** (8-week average, in production); ridge 0.630; XGBoost 0.638. 80% ranges cover **77%** of weeks and **78%** of 8-week totals. Before Diwali, bias −16% → −4% with festival features | last week repeated 0.888; same week last year 0.899 | [forecasting.md](forecasting.md) |

## How to read these honestly

- **Forecasting uses clearly labelled synthetic sales history only.** ThreadKart has no real
  orders yet, so the numbers describe the simulator, not a market. Re-run
  `python -m forecasting.evaluate` once there are 26+ weeks of real orders. The production
  rule only uses a learned model if it beats the best simple baseline by 2%. On this data it
  doesn't, so the 8-week average is used.
- **Product matching was labelled by the developer** (an AI assistant judging swatches without
  seeing scores). The sample is small (84 pairs), so the confidence intervals are wide. Replace the
  labels with your own before quoting them.
- **Two models were not run in the build sandbox:** CLIP for photo search (needs PyTorch) and
  Gemini for the assistant (needs your API key). Their rows are added by
  `python -m image_search.evaluate --clip` and `python -m shopping_assistant.evaluate --llm`.
- **Photo search queries are simulated phone photos** of catalogue images, so real photos of
  real cloth will be harder. Adding ready-made garments made the task harder too (top-1 fell from
  46.6% on the fabric-only gallery to 35.0%): many garment pictures share a similar scene (dress form,
  hanger, backdrop), and a hand-built descriptor can't separate the garment from it. CLIP or cropping to
  the garment is the next step.
- **Assistant answer grounding** (does Gemini only state facts from the products it was given?)
  is enforced in code (validated JSON, product ids checked against the retrieved set) and unit-tested, but
  not scored on a labelled set.

## Reproduce

```bash
cd ai-service
python -m image_search.evaluate            # add --clip with requirements-ml.txt installed
python -m shopping_assistant.evaluate      # add --llm with GEMINI_API_KEY set
python -m matching.evaluate
python -m demand_intelligence.evaluate
python -m forecasting.evaluate
```

Each script rewrites its report in this folder.
