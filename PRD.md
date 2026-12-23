# TBR Shelf — Product Requirements Document

- **Status:** Draft for vibe-coding MVP
- **Product:** Private personal bookshelf web app
- **Version:** 0.1

## Product summary

TBR Shelf is a private, local home for books the user plans to read. The user types a title into a quick-add field and immediately adds it to one of three sections: **Physical**, **Audiobooks**, or **ePubs**. The app looks up a matching cover and available details automatically. A scroll selects a book, pulls its spine forward, and turns it to show the cover. Selecting a book reveals its synopsis, bibliographic details, and three editable genre suggestions. Read books move to a quieter, hidden shelf that stays out of the main TBR view.

The main add action is a compact title field in the header. The user types a title and presses Enter to add it immediately to the currently selected format. A background catalog lookup fills available details; the user can choose a different match or edit them afterward.

The experience should feel like browsing a personal collection, while everyday tasks such as finding, adding, correcting, and moving books remain quick and clear.

## Problem and goals

Book titles and reading plans are spread across notes, retailers, and memory. TBR Shelf puts them in one private place with a visual browsing experience.

The MVP must let the user:

- Keep physical books, audiobooks, and ePubs in separate sections.
- Add a title immediately from the active format’s quick-add field and automatically look up its cover and metadata.
- Correct metadata and add a book manually when lookup is incomplete.
- Browse books with a 3D spine-to-cover animation and a usable non-animated fallback.
- See the synopsis, title, author, publication year, page count when applicable, and three genre labels.
- Mark a book as read and find it later in a hidden Read shelf.
- Keep the shelf after refreshing or reopening the app.

## Product decisions for this draft

- This is a local, private personal collection tracker. It does not host or play ebook or audiobook content.
- “ePubs” means digital books tracked in the app. The MVP stores book records only, not EPUB files or retailer links.
- Metadata providers can return incomplete or edition-specific information. The user can edit every imported field, and missing information stays blank instead of being invented.
- Assume “Open API” means the OpenAI API. It is used only to suggest genre labels from retrieved book information; it does not authoritatively supply publication facts or the synopsis.
- Use “TBR Shelf” as a working name. Branding and final app name can change.

## Audience and core use case

**Primary user:** One reader managing a personal backlog across formats.

**Core use case:** “I heard about a book, add it in a few seconds, and later browse my whole TBR shelf to choose what to read next.”

## Information architecture

### Main shelf

- Header: a Wisteria Tale logo, large centered **TBR Shelf** title, compact title field with a format selector, and a quiet **Read shelf** control.
- Format navigation: **All**, **Physical**, **ePub**, and **Audiobook**. All shows the complete TBR collection in one row.
- Shelf stage: a horizontal row of every visible spine with the selected book pulled forward to show its cover. Use typographic spines; previously saved spine images can still appear.
- Detail area: synopsis, title, author, year, page count or audiobook runtime, and available genre chips beneath the shelf.
- View controls: sort by recently added, title, author, or publication year; switch to a simple list view.

### Hidden Read shelf

Read books are excluded from the three default TBR sections. A small **Read books** control in the header opens the archive. The archive has the same format filters and list/shelf views, plus an action to return a book to the TBR. The control should be discoverable without making the archive visually prominent.

### Add book dialog

The **Add a book** field is visible at the top of every shelf. It adds the title immediately when the user presses Enter and starts an automatic lookup. The user can choose a different catalog match afterward. Selecting a match fills available metadata while keeping the saved title and format intact. The matching flow includes:

1. Search results with cover thumbnail, title, author, year, and publisher where available.
2. A selected-result preview with editable metadata.
3. The existing format and title shown as saved fields; neither changes when a match is chosen.
4. Optional genre editing and a clear **Use these details** action.
5. **Edit details manually** when no result matches.

After a title is added, show a non-blocking duplicate note if the same title and format already exist. Keep the new entry so quick add remains immediate; the user can remove it or change its format afterward.

## Key interaction mechanics

### Scroll through the shelf

- On desktop, the shelf is the main browsing stage. Natural scroll progression selects the next book; each selection animates the spine outward and rotates the selected book until its cover faces the user.
- The selected cover sits beside or just ahead of the remaining spines. Its synopsis and metadata appear in a detail panel aligned with the shelf.
- Clicking a spine selects that book directly and updates the visible detail panel; selecting another book updates the panel again.
- Provide previous/next buttons and keyboard navigation. Left/right arrows change selection; Enter or Space opens details; Escape closes expanded details or the add dialog.
- Do not trap or hijack page scrolling. Keep controls available when there are more books than fit on screen.
- Show the current position, such as “4 of 18,” and keep the selected book in view after a filter or sort change.

### Smaller screens and motion preferences

- On mobile, keep the same horizontally scrollable row of spines and selected cover. A tap selects a book; the add button remains easy to reach.
- Respect reduced-motion settings. Replace the rotation with a simple selected-book highlight and crossfade.
- Include a list view so the core experience does not depend on 3D rendering, precise pointer gestures, or animation.

The interaction reference is [Otium Library](https://otium-library.com/): its site describes a spine/cover view switch and tapping a book to pull it out. TBR Shelf should use that interaction pattern as inspiration while keeping its own visual style, simpler feature scope, and persistent quick-add search.

## Functional requirements

### Shelf and book management

- **FR-1:** The user can view books in Physical, Audiobooks, and ePubs sections.
- **FR-2:** The default view contains books with status **To read** or **Reading**. The user can change a book’s status from its details.
- **FR-3:** Marking a book **Read** removes it from the default TBR view and places it in the hidden Read shelf.
- **FR-4:** The user can edit metadata, change format or status, and remove an entry after confirming removal.
- **FR-5:** The user can search their saved shelf by title or author and sort the visible section.
- **FR-6:** The shelf shows a useful empty state with an add-book action when a section has no books.

### Metadata lookup and book details

- **FR-7:** Pressing Enter in the quick-add field immediately creates a book record using the title and active format. The app automatically searches for a close catalog match and fills available details. The user can choose another match or edit the record.
- **FR-8:** Imported fields include title, author or authors, publication year/date, synopsis, page count, categories/subjects, cover URL, ISBN when available, and source/provider ID.
- **FR-9:** Look up a newly added title once in the background. Never overwrite a user edit or a manually chosen match with a late lookup result.
- **FR-10:** Show **Not available** or omit a field when no trustworthy value exists. Do not show a fabricated page count or publication year.
- **FR-11:** Display page count for print and ePub books when available. For audiobooks, show runtime if the provider returns it; otherwise omit both rather than imply the page count describes the audio edition.
- **FR-12:** Show a placeholder cover when no usable cover URL is returned or the image fails to load.
- **FR-13:** The synopsis is sourced from the selected metadata record and can be edited by the user.

### Genre suggestions

- **FR-14:** Suggest exactly three short genre labels with the OpenAI API using provider categories and, when available, the retrieved synopsis.
- **FR-15:** Label suggestions as AI-suggested until the user accepts or edits them. The user can replace any label.
- **FR-16:** If the AI service is unavailable, keep the book save flow working and allow manual tags or provider categories.

### Persistence and privacy

- **FR-17:** Save changes persist across refreshes and restarts.
- **FR-18:** Store only the fields needed for the bookshelf. Do not send a user’s full library or notes to the AI service; send only the minimum selected book metadata needed to suggest genres.
- **FR-19:** Keep provider and AI credentials on the server. Do not expose secret keys in browser code.
- **FR-20:** Run as a single-user app on the user’s computer. No login is required for the local MVP.

## Book record

| Field | Required | Notes |
| --- | --- | --- |
| `id` | Yes | App-generated unique identifier |
| `title` | Yes | User-editable |
| `authors` | Yes | One or more names; permit manual entry |
| `format` | Yes | `physical`, `audiobook`, or `epub` |
| `status` | Yes | `to_read`, `reading`, or `read` |
| `published_date` / `published_year` | No | Preserve full source date if present; display year |
| `page_count` | No | Display for print/ePub only |
| `runtime_minutes` | No | Optional audiobook duration |
| `synopsis` | No | Source text or user-edited text |
| `genre_tags` | No | Three AI-suggested or manually selected labels |
| `genre_source` | Yes | `ai`, `catalog`, or `manual` |
| `cover_url` | No | Use a local placeholder if missing or unavailable |
| `spine_image` | No | Previously saved spine image, retained for existing books |
| `isbn` | No | Useful for identifying the selected edition |
| `metadata_source`, `metadata_id` | No | Provider name and provider record ID |
| `added_at`, `updated_at` | Yes | Timestamps for sorting and local backup |

## Data and AI approach

Use a book-catalog API for bibliographic facts and cover links. Google Books documents title, authors, publication date, description, page count, categories, ISBN identifiers, and available cover image links in its Volume resource ([Google Books Volume reference](https://developers.google.com/books/docs/v1/reference/volumes)). Open Library can serve as a fallback for search and cover information, but describes its APIs as low-volume, human-facing services and asks applications to cache responses and identify themselves ([Open Library API guidance](https://openlibrary.org/developers/api), [Search API](https://openlibrary.org/dev/docs/api/search?v=1)).

The user adds the title first. Query Google Books and Open Library in the background and fill the saved record when there is a close title match. A result can supply authors, year, synopsis, page count, genres, ISBN, and cover. When an existing Open Library match has no synopsis, try its work description when the book is selected, preserving user edits. Show lookup progress, allow the user to choose another match, and keep the record when no confident match or connection is available. Save a metadata snapshot and provider identifiers so the shelf still renders if a later lookup is slow or a cover URL stops working.

Use the OpenAI API only for optional genre suggestions. Pass the selected title, author, source categories, and short synopsis; request exactly three short labels in a structured response. Keep those labels editable. Never use the model to fill missing publication facts or present an AI-written synopsis as a publisher description.

## Visual direction

- **Mood:** A personal, collected library with a warm vintage/editorial feel. The local inspiration folder contains book-spine, selected-book, cozy shelf, color, and typography references. The images and supplied font files stay local and are not included in the public GitHub repository.
- **Palette:** Warm paper/cream background; ink or deep plum text; olive and muted green; rust/clay; burgundy; a small dusty pink accent. Keep contrast high for body text and controls.
- **Typography:** Use `Lovers in New York` for main titles, `Jessie Buckley` for body text, and `Wisteria Tale` for the logo and highlighted phrases. Include readable fallback fonts.
- **Shelf styling:** Use a clean horizontal row of typographic spines and the selected front cover. Offer a search link and an optional image upload or URL for a real spine; do not treat a crop of the front cover as a spine.
- **Illustration:** Small hand-drawn or bookish details can warm up empty states. Keep the shelf and cover reveal as the main visual focus.

## Suggested technical plan

- **Frontend:** React with Vite and TypeScript, styled with Tailwind CSS. Use semantic HTML and normal CSS for the search, detail panel, forms, and responsive layout. TypeScript is preferable to plain JavaScript for the API and animation state, while the built site still runs as standard browser JavaScript.
- **Backend:** Python with FastAPI for metadata search, persistence, and genre suggestions. React is the frontend; FastAPI is the backend. Keep provider adapters separate so a source can be swapped or disabled.
- **Storage:** SQLite on the user’s computer for the local MVP. Keep the database out of source control and document how to back it up. Add a migration path if the app later needs multi-device access or hosting.
- **3D animation:** Use Three.js interpolation and CSS 3D transforms for the spine-to-cover motion. Keep every book and browsing control in accessible HTML so the shelf works without WebGL.
- **AI:** Call the OpenAI API from the backend with structured output and a narrow genre-label task.
- **Images:** Load cover thumbnails lazily, preserve the provider URL/attribution, and show a consistent placeholder on failure. Confirm provider terms before making the app public.
- **Security:** Keep API keys in server-side environment variables. Add authentication before exposing the personal database on a public URL.

### Git and GitHub workflow

Develop the app locally using **Git** for version history and [GitHub](https://github.com/peyita111/tbrshelf) as the remote repository. Keep the SQLite database and API credentials out of Git, and back up the reading list separately. Make clear commits for each feature.

### Why this stack

This is a client-heavy single-user app with no search-engine indexing requirement in the MVP, so Vite is a smaller starting point than Next.js. Tailwind handles the UI styling the user requested. React Three Fiber is a direct React-facing way to build with Three.js, while keeping most interface content in regular HTML. FastAPI uses the requested Python skill for catalog APIs, database operations, and protected OpenAI calls. If server-rendered pages or public SEO become important later, the frontend can move to Next.js without changing the Python API contract.

## Acceptance criteria

The MVP is ready for personal use when:

1. A user can type a title, press Enter, and see the new book in the active format immediately and after a refresh.
2. The user can browse all three format sections and use scroll, click, keyboard, or list view to select a book.
3. Selecting a book animates its spine into a cover view on motion-enabled desktop, and reduced-motion/mobile fallbacks remain usable.
4. Details show the available synopsis, title, authors, publication year, relevant page count or runtime, and three editable genre labels.
5. A book marked Read disappears from the default TBR shelves and can be found and restored from the hidden Read shelf.
6. Missing metadata, cover failures, empty sections, duplicate titles, and lookup/API errors have clear, recoverable states.
7. Adding or browsing books does not require an OpenAI response to succeed.

## Out of scope for the MVP

- Reading or streaming books, downloading book files, or managing DRM.
- Social feeds, friend sharing, recommendations based on other users, reviews, ratings, and reading challenges.
- Automatic scanning of a physical bookshelf or OCR of book covers.
- Sync with retailer accounts or external reading services.
- Bulk import/export, unless needed to preserve data during a later migration.

## Open decisions for the next pass

1. Should the user be able to store personal notes and physical shelf location in the first release?
2. Is the attached sample PRD a separate file that should be matched for structure? The project folder currently contains the visual references and font files, but no separate PRD example.

## Source notes

- The Google Books API exposes public volume search and metadata fields described in its [usage guide](https://developers.google.com/books/docs/v1/using) and [Volume reference](https://developers.google.com/books/docs/v1/reference/volumes).
- Open Library documents search results and cover identifiers in its [Search API](https://openlibrary.org/dev/docs/api/search?v=1) and usage expectations in its [API guidance](https://openlibrary.org/developers/api).
