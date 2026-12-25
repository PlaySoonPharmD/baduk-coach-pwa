# Agent Update Runbook (`BCStone` Closed-Loop Refresh)

Whenever **BCStone** uploads new UTF-8 `.txt` Tygem gibo files (or asks to incorporate newly played 19x19 PWA sparring matches), run this exact one-command closed-loop update:

## Prerequisites
- Public app repo cloned at `/home/antigravity/PlaySoonPharmD/baduk-coach-pwa`
- Private data repo cloned at `/home/antigravity/PlaySoonPharmD/baduk-coach-data`
- Newly uploaded `.txt` gibo files in `/home/antigravity/upload` (UTF-8 primary)
- KataGo binary + `kata1-b18c384nbt.bin.gz` + `b18c384nbt-humanv0.bin.gz` available (set via `--katago-dir` or `pipeline/config.yaml`)

## One-Command Update
```bash
cd /home/antigravity/PlaySoonPharmD/baduk-coach-pwa/pipeline
python3 -m baduk_pipeline.cli sync-update \
  --upload-dir /home/antigravity/upload \
  --data-repo /home/antigravity/PlaySoonPharmD/baduk-coach-data \
  --pwa-repo /home/antigravity/PlaySoonPharmD/baduk-coach-pwa \
  --push
```

### What `sync-update` Does Automatically
1. **Pulls latest** from `baduk-coach-data` (including all 19x19 `.sgf` matches auto-uploaded by the iPhone/iPad PWA) and `baduk-coach-pwa`.
2. **Ingests & deduplicates** any newly uploaded UTF-8 `.txt` / `.gib` / `.sgf` files by SHA-256 move hash (re-uploading a folder is 100% safe).
3. **Archives** new raw Tygem `.txt` files privately into `baduk-coach-data/gibos/`.
4. **Incrementally analyzes** *only* uncached games with KataGo (`kata1-b18c384nbt` + `b18c384nbt-humanv0`, exact per-game Korean komi) and saves per-game results to `baduk-coach-data/analysis_cache/`.
5. **Rebuilds** `data/profile.json` (auto-leveling empirical HumanSL rank target +2 ranks, updating 4-week Blunder Taxonomy, Ahead/Close/Behind split, Black vs. White split, and Repeated Misses).
6. **Generates** fresh bilingual EN/KO daily packs in `data/dailies/YYYY-MM-DD.json` (preserving past completed days) and updates `data/dailies/index.json`.
7. **Commits & pushes** privately to `baduk-coach-data` and publicly to `baduk-coach-pwa` (triggering automatic GitHub Pages rebuild for iPhone & iPad).
