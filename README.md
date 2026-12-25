# Baduk Coach · +2 Rank Personal AI Go Trainer (`BCStone`)

A **$0-forever**, mobile-first **19x19 Go (Baduk) coaching Progressive Web App** built for daily study on **iPhone (portrait)** and **iPad (landscape)** via GitHub Pages, with strict **All English (`EN`)** / **All Korean (`한국어`)** mode parity, offline caching, automatic iPhone ↔ iPad cross-device sync (via a private GitHub repository—no Firebase or credit card required), and a closed-loop KataGo + HumanSL coaching pipeline.

---

## Live App & Architecture

- **Public PWA Repo (GitHub Pages):** `https://PlaySoonPharmD.github.io/baduk-coach-pwa/`
- **Private Sync & Archive Repo:** `PlaySoonPharmD/baduk-coach-data` (stores `state.json`, `srs.json`, `gibos/*.txt`, `analysis_cache/*.json`, and auto-uploaded `matches/*.sgf`)

### Core Modules
1. **10-Minute Daily Training Circuit (`오늘의 훈련`):**
   - **Stage 1 — Ghost of Your Past (`과거의 나 이기기`):** Rotated & color-flipped real blunders (`≥4 pts`) harvested from your own games with interactive opponent refutation replay.
   - **Stage 2 — Blindfold Reading Lock (`착수 잠금 수읽기`):** Board starts locked; read 3–5 moves mentally and commit to the true outcome before unlocking to prove the vital point.
   - **Stage 3 — Spot the +2 Rank Move (`+2급의 한 수 & 형세판단`):** 3-candidate middle-game switches targeting local tunnel vision, rotated with whole-board judgment (`형세판단`) and endgame value checks.
   - **Stage 4 — Targeted Tsumego Sprint (`맞춤 사활 스프린트`):** Verified SGF solution-tree life-and-death problems weighted to your weakness profile with SM-2 spaced repetition (missed items resurface in 1–3 days).
2. **Daily 19x19 Sparring (`실전 대국`):**
   - **Full 19x19 Match** (Korean rules, 6.5 komi) + **3 Targeted Drop-In Scenarios** (*Even Middle Game*, *Close Out a +15 Lead*, *Black Opening & Corner Fight*).
   - **Sensei Nudge Lifeline (2/match):** Highlights a 4×4 board zone with a concise EN/KO conceptual clue.
   - **Korean Dead-Stone Scoring & Top 3 Turning Points Card:** Auto-saves every completed match `.sgf` directly to your private `baduk-coach-data/matches/` repo.
3. **Profile Dashboard (`기력 분석`):** Phase score loss, **Black vs. White split**, **Ahead / Close / Behind accuracy**, Repeated Miss streaks, territorial playstyle, and 4-week rolling Blunder Taxonomy trend.

---

## Quickstart: iPhone & iPad Setup (EN / 한국어)

### 1. Install on iPhone & iPad (Safari)
1. Open `https://PlaySoonPharmD.github.io/baduk-coach-pwa/` in **Safari**.
2. Tap **Share (`공유`)** → **Add to Home Screen (`홈 화면에 추가`)**.
3. Open from your Home Screen for full-screen standalone mode and offline support.

### 2. Enable Automatic iPhone ↔ iPad Sync & Auto Match Upload (One-Time, 1 Minute)
1. On GitHub, go to **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Under **Repository access**, select **Only select repositories** → **`PlaySoonPharmD/baduk-coach-data`**.
3. Under **Repository permissions**, set **Contents: Read and write**, then generate the token.
4. Open the app → **Settings (`설정`)** → paste the token → tap **Connect & Sync Now (`연결 및 지금 동기화`)**.
5. On your second device (e.g., iPhone), tap **Show Pairing QR (`연결 QR 보기`)** on iPad to transfer the pairing config in seconds.

From that point on, every drill, streak, SRS review, language choice, and finished 19x19 `.sgf` match syncs automatically between iPhone and iPad!

---

## Updating With New Tygem Games (Closed Loop)

1. Save your new Tygem game records as **UTF-8 `.txt`** files and upload them in chat (or drop them into your local `upload/` folder).
2. Run the one-command incremental pipeline (documented in [AGENT_RUNBOOK.md](./AGENT_RUNBOOK.md)):
   ```bash
   cd pipeline
   python3 -m baduk_pipeline.cli sync-update \
     --upload-dir /path/to/new_utf8_gibos \
     --data-repo /path/to/baduk-coach-data \
     --pwa-repo /path/to/baduk-coach-pwa \
     --katago-bin /path/to/katago \
     --eval-model /path/to/kata1-b18c384nbt.bin.gz \
     --human-model /path/to/b18c384nbt-humanv0.bin.gz \
     --push
   ```
   - Deduplicates by SHA-256 move hash, caches every analyzed game in `baduk-coach-data/analysis_cache/`, pulls all mobile 19x19 `.sgf` matches, auto-levels your empirical HumanSL rank target, regenerates `profile.json` and upcoming daily packs, and pushes to GitHub Pages.
