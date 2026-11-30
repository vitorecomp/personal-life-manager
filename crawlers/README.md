# Crawlers & Ingestion Engine

The **Crawlers** module is responsible for capturing raw information from external and personal data sources to feed into the **Second Brain**.

---

## 🎯 Purpose & Scope

Crawlers extract content and write it into `data/` (SQLite in `data/database/`, Markdown notes in `data/knowledge-data/`), where the **Hermes Agent** and the backend's Course Tracker can read it. You run them by hand (each has a `run.sh`); nothing schedules them.

Today the crawlers are all about YouTube (see the table at the end). Sources that could get a crawler later include:
- Web articles & blog posts (read-it-later / bookmarks)
- RSS/Atom feeds
- Social media threads & saved posts
- Documentation, PDFs, and newsletters
- Personal notes and external APIs

---

## 🏗️ Architecture & Pipeline

```mermaid
flowchart LR
    YT["YouTube\n(your playlists)"] --> Lists["youtube-lists"]
    Lists --> DB[("data/database/youtube-lists.sqlite")]
    Lists --> Notes["data/knowledge-data/youtube\n(read by the Hermes Agent)"]
    DB --> AI["youtube-ai\n(Gemini)"]
    AI -->|"ai_* tables"| DB
    AI -->|"AI notes"| Notes
    DB -->|"read-only"| Clean["youtube-clean"]
    Clean -->|"removes dead videos"| YT
    DB -->|"read-only"| Backend["hermes-server\nCourse Tracker"]
```

There is no queue or buffer in between: each crawler writes the SQLite database and the Markdown
notes directly. `youtube-lists` owns the database; `youtube-ai` adds its own `ai_*` tables to it;
`youtube-clean` and the backend only open it read-only.

---

## 📄 Template Ingestion Document Schema

[`template_crawler.py`](template_crawler.py) defines a normalized document (`IngestionDocument`) and a
`BaseCrawler` for future generic crawlers (web, RSS, ...). The YouTube crawlers don't use it; they
have their own database schema and note templates. A crawler built on the template emits items like:

```json
{
  "id": "urn:source:unique-id",
  "source": "hackernews | rss | pocket | custom",
  "url": "https://example.com/article",
  "title": "Article Title",
  "author": "Author Name",
  "published_at": "2026-10-11T12:00:00Z",
  "fetched_at": "2026-10-11T15:30:00Z",
  "raw_content": "<p>Original HTML or text...</p>",
  "clean_content": "Extracted readable Markdown text...",
  "metadata": {
    "tags": ["ai", "productivity"],
    "language": "en"
  }
}
```

---

## 🚀 Adding a New Crawler

1. Create a dedicated directory under `crawlers/<source_name>/`.
2. Implement extraction logic, e.g. on top of `BaseCrawler` and the template document schema.
3. Add configuration to `.env` (no inline `#` comments on `KEY=value` lines) or the crawler configuration file.
4. Give it a `run.sh` like the YouTube crawlers (reads `.env`, manages its `.venv`) and run it on demand.

---

## 📦 Crawlers

| Crawler | What it captures |
| :--- | :--- |
| [`youtube-clean/`](youtube-clean/README.md) | Removes deleted, private and unavailable videos from your YouTube playlists (dry run unless `--apply`) |
| [`youtube-ai/`](youtube-ai/README.md) | Gemini notes per video: everything it teaches and everything it shows (needs youtube-lists) |
| [`youtube-lists/`](youtube-lists/README.md) | All your YouTube playlists and their videos (metadata, comments, original-language transcripts) into SQLite + Markdown notes |
