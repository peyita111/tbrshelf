# TBR Shelf

A private bookshelf app for managing books across Physical, Audiobooks, and ePubs. It uses React, TypeScript, Tailwind CSS, Three.js for shelf motion, Python/FastAPI, and a local SQLite database.

## Current status

- The PRD is in [`PRD.md`](PRD.md).
- The frontend and API scaffold live in `frontend/` and `backend/`.
- Book records are stored locally in `backend/data/bookshelf.sqlite3`.
- Quick add saves a book to the chosen format immediately, then looks up its cover and details in the background. Include an author's first or last name with the title (for example, `Sido Colette`) to help find it. When matched, only the book title is saved; otherwise the original input remains for editing or choosing a match. Shelf search also accepts title and author together.
- All formats can appear together in one row, or be filtered by format. The shelf opens with closed spines; choose a book to turn it and show its details beside the cover.
- **Choose for me** picks a random book you haven't started from any format, and can open it on the shelf. Books marked as reading or read are excluded.
- Opened titles capitalize the first letter of each word. Matching Open Library titles can supply punctuation and accents; the saved title stays unchanged.
- Default spines use the book title and author and draw their color from the cover when it can be read. Books without a readable cover use a shelf color.
- The project is developed locally, with GitHub as its code repository.

## Run locally

Use Python 3.9 or newer and Node.js 20.19 or newer. This workspace has pnpm available.

1. Start the API:

   ```sh
   cd backend
   python -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   TBR_LOCAL=1 uvicorn main:app --reload --port 8000
   ```

2. In a second terminal, start the frontend:

   ```sh
   cd frontend
   pnpm install
   pnpm dev
   ```

3. Open the local Vite address shown in the terminal. The frontend calls the API on `http://127.0.0.1:8000`.

Catalog lookup uses Google Books and Open Library. When a description is missing, the app also checks [Literal's public API](https://literal.club/developers), matching the title and author or an exact ISBN before saving a synopsis. Existing books are checked when selected; new books are checked as they are added. These lookups send the book's title, author and/or ISBN to the catalog, and saved descriptions remain on your computer. A title and any available matching details are saved locally; you can choose a different result if the automatic match is wrong. Some books have incomplete catalog records. Add `GOOGLE_BOOKS_API_KEY` to `backend/.env` if Google Books requests require a key for your usage. **Suggest 3 genres** uses the OpenAI Responses API and requires `OPENAI_API_KEY` in `backend/.env`; `OPENAI_MODEL` can override the default model. Keep API keys in the backend environment, not in frontend code. The core shelf and manual genre editing work without an OpenAI key.

## Version control

The GitHub repository is [peyita111/tbrshelf](https://github.com/peyita111/tbrshelf). It is public. Git tracks the source code and product requirements. The local database, environment files, supplied fonts, and inspiration images are excluded by `.gitignore`. Back up `backend/data/bookshelf.sqlite3` and your local design references separately if you want a copy.

The interface uses the supplied fonts when they are available in `frontend/public/fonts/`. On a fresh checkout, add `Jessie Buckley.otf`, `Wisteria Tale.otf`, `Lovers in New York.otf`, and `Lovers in New York - Bold.otf` to that folder to use them; otherwise the interface uses its fallback fonts.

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

The snapshot is a copy, not automatic synchronization with the local SQLite database. After moving online, use the hosted site for edits or explicitly migrate new local changes. The supplied fonts are ignored by Git; they require appropriate web-embedding rights and deployment separately if the online site is to use them.
