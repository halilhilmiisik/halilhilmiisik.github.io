# Deutsch Karten

Your German word list → checked by a **local LLM** → a Duocards-style swipe app on GitHub Pages.

## 1. Check & enrich the words (runs on your Mac, no cloud tokens)

Requirements: [Ollama](https://ollama.com) (`brew install ollama && brew services start ollama`)
and the model: `ollama pull gemma3:12b`.

For ~2x throughput, let Ollama answer 4 requests in parallel (once):

```bash
launchctl setenv OLLAMA_NUM_PARALLEL 4 && brew services restart ollama
```

Then:

```bash
python3 -m venv .venv && ./.venv/bin/pip install openpyxl piper-tts lameenc
./.venv/bin/python process_words.py --workers 4      # ~3 h for 3k words on an M5 Pro
```

- Reads `words_export.xlsx` (the Duocards export), removes duplicates, and for each word asks the model to
  fix spelling, article, and dictionary form, write a common **B1 example sentence**,
  and add English + Turkish meanings and translations.
- Progress is saved in `processed.jsonl` after every word. You can stop with Ctrl+C and start again; it resumes.
- Words that fail are retried automatically on the next run.
- Output: **`words_checked.xlsx`**
  - yellow = the word was corrected (see `correction_note`)
  - orange `review` = automatic checks found a likely problem, for example the sentence doesn't contain the word or
    the word changed completely. Filter on this column and fix those rows by hand.

Other options: `--limit 20` (quick test), `--model qwen3:14b`, `--export-only` (rebuild the xlsx from the cache).

## 2. Review in Excel, then build the cards

Edit `words_checked.xlsx` as you like (fix sentences, delete rows). Keep the `id` column so your learning progress
stays attached to each card. Then:

```bash
./.venv/bin/python build_cards.py      # -> docs/cards.json + docs/audio/*.mp3
```

## 3. The web app (`docs/`)

- **Swipe right / ✓ / →** = I know it. **Swipe left / ✕ / ←** = still learning. **Tap / Space** = flip.
  Undo the last swipe with **⟲** or **U**.
- Spaced repetition (Leitner boxes): each right swipe pushes the card further out (1, 3, 7, 14, 30, 60, 120, 240 days).
  A left swipe resets the card, and it comes back in about a minute.
- Progress, daily new-card count, and settings are stored in **localStorage**, so they survive a page refresh.
  They are per browser/device; use **Settings → Export/Import progress** to move them.
- **Audio:** tap the word or the sentence 🔊. By default the app plays pre-generated MP3s in a natural voice
  (Piper voice, created offline on your Mac by `build_audio.py`, which `build_cards.py` runs automatically).
  This is needed because iPhone browsers only give websites the robotic "compact" system voices, even if you
  installed Premium voices. Browser voices can still be chosen in ⚙︎ → German voice. If an audio file is
  missing, the app falls back to the browser voice. Audio is ~10 KB per clip (~60 MB for 3k cards) and
  is only regenerated when a text changes. Switch voice (remembered for later builds): `./.venv/bin/python build_audio.py --voice de_DE-thorsten-high`.

Test locally:

```bash
cd docs && python3 -m http.server 8000   # open http://localhost:8000
```

## 4. Host on GitHub Pages (https://halilhilmiisik.github.io/)

One-time login (opens the browser):

```bash
gh auth login --hostname github.com --git-protocol https --web
gh auth setup-git
```

Then publish (copies `docs/` to the root of `halilhilmiisik/halilhilmiisik.github.io` and pushes):

```bash
./deploy.sh
```

GitHub Pages serves user sites (`<user>.github.io`) from `main` automatically. If it doesn't, check
**Settings → Pages → Deploy from a branch → `main` / `/ (root)`** in that repo.
On the iPhone: *Share → Add to Home Screen*.

> The word list (`cards.json`) will be publicly readable. The raw export and the cache are not published.

When you add new words later: export again, run `process_words.py` (only new words are processed),
`build_cards.py`, then `./deploy.sh`.
