# TBR Shelf

A bookshelf app for managing books across Physical, Audiobooks, and ePubs. It uses React, TypeScript, Tailwind CSS, Three.js for shelf motion, Python/FastAPI, and an online Supabase database.

## Current status

- The PRD is in [`PRD.md`](PRD.md).
- The frontend and API scaffold live in `frontend/` and `backend/`.
- The local and hosted websites can use the same online collection. They refresh when revisited and about every 30 seconds while visible.
- Search for a title and optional author (for example, `Sido Colette`), or a valid ISBN-10/ISBN-13. A form opens with matching editions and editable details, including the cover, description, format and language. Review the match or enter missing details yourself, then choose **Save book** to add it. The app checks for possible duplicates first. Shelf search accepts title, author, or ISBN.
- All formats can appear together on vertically stacked shelves, or be filtered by format. The shelf opens with leaning spines, clickable horizontal stacks ordered widest at the bottom, and illustrated trinkets. Small trinkets can sit in front of books, and a varied mix can sit on stacks. Choose a book to turn it and show its details beside the cover.
- Shelves are grouped by format. Open **Sort** to choose the ordering within each format and optionally filter by language; a language heading appears when a filter is selected. While the owner is signed in, the app looks for matching edition languages in Open Library. To quickly assign missing languages, select **Language not set** in the language filter and use **Set languages for these books**; a language can also be corrected in **Edit details**. Language changes sync to the shared shelf.
- Choose **Undecided** when adding a book if you haven't picked a format. Its shelf filter gathers those books; open one and use **Move to…** to place it in Physical, ePub, or Audiobook. You can also change any book's format in **Edit details**.
- Open a book and choose **More → Add a cover** or **More → Change cover** to automatically search cover editions from Literal and Open Library, upload a JPEG/PNG/WebP image, or paste an HTTPS image link. Google Books results are included when its API key is configured. Changing a cover keeps the other book details. Uploaded images are resized without cropping and appear to visitors on the shared shelf.
- **Choose for me** picks a random unread book, with optional format, evidenced mood, and page-length filters. Books with no page count are excluded only when a length filter is selected.
- **What are you in the mood for?** shows moods explicitly present in a catalog label or a description of the book, plus recognized English genre and theme categories. Unrecognized or missing genres remain under **Books without themes**; display cleanup does not rewrite your saved labels.
- **Change match** lets you review individual fields before copying them. AI label suggestions are also drafts until you review and save them. Adding a book checks for likely duplicates first; removed books can be restored from **Backup & removed books**.
- A backup is a downloadable JSON file containing your active and read books, their details, colors, and currently uploaded covers. Restore previews how many matching books will be replaced and skips books changed after the preview; unrelated books remain. Keep the downloaded file private and somewhere other than the website.
- Opened titles capitalize the first letter of each word. Matching Open Library titles can supply punctuation and accents; the saved title stays unchanged.
- Default spines use the book title and author, vary their thickness with the page count, and draw their color from the cover when it can be read. Very dark automatic colors are gently lightened. In **Spine color**, the owner can pick a point on a cover or use a color picker, save the choice, or return to the automatic color. Long titles receive extra space; books without a page count use a medium thickness.
- The project is developed locally, with GitHub as its code repository.

## Run locally

Use Node.js 20.19 or newer and pnpm. To work with the online collection from the local website:

1. Copy `frontend/.env.example` to `frontend/.env.local`. Set `VITE_API_URL` to the deployed website's origin and fill in the Supabase project URL and publishable key. These settings are public project identifiers; never put a database password or secret key in this file.

2. Start the frontend:

   ```sh
   cd frontend
   pnpm install
   pnpm dev
   ```

3. Open the local Vite address shown in the terminal and sign in with the bookshelf owner account to add or edit. Both sites read and write the online collection, so an internet connection is required. The original `backend/data/bookshelf.sqlite3` is preserved as a separate historical copy and is not updated by the online sites.

Catalog lookup uses Open Library and [Literal's public API](https://literal.club/developers), with Google Books included when configured. When a description is missing, the app also checks Literal, matching the title and author or an exact ISBN before saving a synopsis. Existing books are checked when selected; new books are checked as they are added. These lookups send the book's title, author and/or ISBN to the catalogs. Some books have incomplete catalog records; you can choose a different result if the automatic match is wrong. **Suggest 3 genres** uses the OpenAI Responses API when `OPENAI_API_KEY` is configured on the backend. Keep secret API keys in the backend environment, not in frontend code. The core shelf and manual genre editing work without an OpenAI key.

Google Books is optional. To include it, create your own [API key](https://developers.google.com/books/docs/v1/using#APIKey), enable the Books API in Google Cloud, restrict the key to that API, and set `GOOGLE_BOOKS_API_KEY` as a server-side Vercel environment variable (or in `backend/.env` for local mode). Never put the key in frontend code or Git. Literal, Open Library, uploaded covers, and image links remain available without Google Books.

For isolated local development, leave the three frontend settings blank and run the Python API with `TBR_LOCAL=1` on port 8000. That mode uses the separate SQLite database; it does not synchronize with the online collection.

## Version control

The GitHub repository is [peyita111/tbrshelf](https://github.com/peyita111/tbrshelf). It is public. Git tracks the source code, product requirements, and the fonts used by the site. The local database, environment files, unused fonts, and inspiration images are excluded by `.gitignore`. Back up `backend/data/bookshelf.sqlite3` and your local design references separately if you want a copy.

The interface uses IM Fell DW Pica, Wisteria Tale, and Lovers in New York. Their font files are in `frontend/public/fonts/` and are included in the site build. IM Fell DW Pica is distributed under the included SIL Open Font License. Wisteria Tale and Lovers in New York have separate [Wisteria Tale webfont](https://creativemarket.com/ShineInk/292389809-Wisteria-Tale-Whimsical-Script) and [PeachCreme licensing](https://www.peachcreme.com/pages/license) terms. The purchase licenses for the supplied files have not been verified; confirm that website embedding and public repository distribution are covered. A website license does not automatically establish permission to redistribute the font files in a public source repository.

## Tests

Run `node --test tests/*.test.ts` and `pnpm test:e2e` from `frontend/`, and `python -m unittest discover -s tests` from `backend/`. The browser tests start a separate local server and intercept the API with sample books; they do not contact or modify the online shelf. On macOS they use Chrome if installed; elsewhere install Playwright Chromium with `pnpm exec playwright install chromium`, or set `E2E_CHROMIUM_PATH` to a compatible browser.

## Online bookshelf

The root `vercel.json` describes the Vite and FastAPI services. The hosted app uses Supabase PostgreSQL, with public read-only access through FastAPI and a Supabase Auth account for the shelf owner. The server verifies the signed-in user with Supabase and checks the configured owner ID before every write. Local mode requires `TBR_LOCAL=1`; never set it on Vercel. A missing online configuration makes the API fail closed. The browser uses a Supabase **publishable** key; keep the database password and connection string out of the browser, source control, and chat.

1. In Supabase, create an Auth user for the owner and note its user ID. This is a separate sign-in from the Supabase dashboard account. Choose a private password and keep it out of Git.
2. Run `python backend/scripts/prepare_online_migration.py` to create a consistent SQLite backup and a one-time SQL import in `backend/data/backups/`. The SQL creates a table only when no `public.books` table exists, enables row-level security, revokes direct Data API privileges, imports the snapshot in a transaction, and checks the count. Review and run it once in the correct Supabase project's SQL Editor. These files contain personal book data and are ignored by Git.
3. In Vercel, import the repository at root `./` using the Services preset. Add these environment variables for the intended deployment environment:
   - `DATABASE_URL`: Supabase's PostgreSQL transaction-pooler connection string. You may leave its `[YOUR-PASSWORD]` placeholder in place and provide the password separately below.
   - `DATABASE_PASSWORD`: the database password, if the URL contains a password placeholder. It is inserted and URL-encoded on the server. Both database settings are **secret** and must never have a `VITE_` prefix.
   - `VITE_SUPABASE_URL`: the Supabase project URL.
   - `VITE_SUPABASE_PUBLISHABLE_KEY`: the project's publishable key, **not** its secret or service-role key.
   - `SHELF_OWNER_USER_ID`: the owner Auth user's UUID, not the Supabase dashboard account ID.
4. Deploy only after these settings and the import are in place. Verify anonymous users can browse but cannot add, edit, delete, fill descriptions, or trigger genre suggestions, and verify the owner can sign in and edit.

The original SQLite import was a one-time snapshot. Configure the local frontend to use the hosted API as described above to work with the live online collection. For existing hosted databases, the first owner-authorized spine-color edit adds a nullable `spine_color` column if needed; no existing book fields are changed by that migration. The database role must be allowed to alter the `books` table.

The first owner-authorized language lookup or edit adds nullable `language` and `language_checked_at` columns when needed. If the database role cannot add them, run this once in the Supabase SQL Editor, then try again:

```sql
ALTER TABLE public.books ADD COLUMN IF NOT EXISTS language TEXT;
ALTER TABLE public.books ADD COLUMN IF NOT EXISTS language_checked_at TEXT;
```

If the first color save reports that it needs a database update, run this once in the Supabase SQL Editor for this project, then retry the save:

```sql
ALTER TABLE public.books ADD COLUMN IF NOT EXISTS spine_color TEXT;
```

On the first cover upload, the server creates a separate image table with row-level security and no direct Data API grants. If the database role cannot create it, run the following once in the Supabase SQL Editor, then retry the upload:

```sql
CREATE TABLE IF NOT EXISTS public.book_cover_uploads (
    book_id TEXT PRIMARY KEY REFERENCES public.books(id) ON DELETE CASCADE,
    image_data BYTEA NOT NULL,
    content_type TEXT NOT NULL,
    version TEXT NOT NULL
);
ALTER TABLE public.book_cover_uploads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.book_cover_uploads FROM PUBLIC, anon, authenticated;
```

Recoverable removal creates a separate private trash table on the first owner-authorized delete. If the database role cannot create it, the removal is cancelled. An administrator can run this once in the Supabase SQL Editor and retry:

```sql
CREATE TABLE IF NOT EXISTS public.book_trash (
    book_id TEXT PRIMARY KEY,
    snapshot TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    image_data BYTEA,
    content_type TEXT,
    version TEXT
);
ALTER TABLE public.book_trash ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.book_trash FROM PUBLIC, anon, authenticated;
```
