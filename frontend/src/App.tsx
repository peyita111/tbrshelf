import { useEffect, useMemo, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { api } from './api'
import BookShelf3D from './BookShelf3D'
import type { Book, BookFormat, BookStatus, CatalogMatch } from './types'

const formats: { id: BookFormat; label: string }[] = [
  { id: 'physical', label: 'Physical' },
  { id: 'audiobook', label: 'Audiobooks' },
  { id: 'epub', label: 'ePubs' },
]

function displayYear(value: string | null) {
  if (!value) return 'Year not listed'
  const match = value.match(/\d{4}/)
  return match?.[0] ?? value
}

export default function App() {
  const [books, setBooks] = useState<Book[]>([])
  const [activeFormat, setActiveFormat] = useState<BookFormat>('physical')
  const [showRead, setShowRead] = useState(false)
  const [viewMode, setViewMode] = useState<'shelf' | 'list'>('shelf')
  const [shelfQuery, setShelfQuery] = useState('')
  const [sortBy, setSortBy] = useState<'recent' | 'title' | 'author' | 'year'>('recent')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [matches, setMatches] = useState<CatalogMatch[]>([])
  const [searching, setSearching] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const [coverFailed, setCoverFailed] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editTitle, setEditTitle] = useState('')
  const [editAuthor, setEditAuthor] = useState('')
  const [editYear, setEditYear] = useState('')
  const [editPages, setEditPages] = useState('')
  const [editRuntime, setEditRuntime] = useState('')
  const [editSynopsis, setEditSynopsis] = useState('')
  const [editGenres, setEditGenres] = useState('')
  const [editFormat, setEditFormat] = useState<BookFormat>('physical')

  useEffect(() => {
    api.books()
      .then((items) => {
        setBooks(items)
        setSelectedId(items[0]?.id ?? null)
      })
      .catch((reason: Error) => setError(`Could not reach the local shelf API: ${reason.message}`))
      .finally(() => setLoading(false))
  }, [])

  const pendingLookupIds = books
    .filter((book) => book.lookup_status === 'pending')
    .map((book) => book.id)
    .sort()
    .join(',')

  useEffect(() => {
    if (!pendingLookupIds) return
    let cancelled = false
    let inFlight = false
    const refreshPending = async () => {
      if (inFlight) return
      inFlight = true
      const responses = await Promise.allSettled(pendingLookupIds.split(',').map((id) => api.book(id)))
      if (!cancelled) {
        const latest = responses.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
        setBooks((current) => current.map((book) => {
          const updated = latest.find((item) => item.id === book.id)
          return updated && updated.updated_at >= book.updated_at ? updated : book
        }))
      }
      inFlight = false
    }
    void refreshPending()
    const timer = window.setInterval(() => void refreshPending(), 1200)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [pendingLookupIds])

  const visibleBooks = useMemo(() => {
    const query = shelfQuery.trim().toLocaleLowerCase()
    const matching = books.filter((book) =>
      book.format === activeFormat &&
      (showRead ? book.status === 'read' : book.status !== 'read') &&
      (!query || book.title.toLocaleLowerCase().includes(query) || book.authors.some((author) => author.toLocaleLowerCase().includes(query))),
    )
    return matching.sort((a, b) => {
      if (sortBy === 'title') return a.title.localeCompare(b.title)
      if (sortBy === 'author') return (a.authors[0] ?? '').localeCompare(b.authors[0] ?? '') || a.title.localeCompare(b.title)
      if (sortBy === 'year') return (b.published_date ?? '').localeCompare(a.published_date ?? '')
      return b.added_at.localeCompare(a.added_at)
    })
  }, [books, activeFormat, showRead, shelfQuery, sortBy])
  const selectedBook = visibleBooks.find((book) => book.id === selectedId) ?? visibleBooks[0] ?? null

  useEffect(() => {
    if (selectedBook && selectedBook.id !== selectedId) setSelectedId(selectedBook.id)
  }, [selectedBook, selectedId])

  useEffect(() => {
    setCoverFailed(false)
  }, [selectedBook?.cover_url])

  function handleTitleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return
    event.preventDefault()
    void addBook()
  }

  function moveSelection(direction: number) {
    if (visibleBooks.length === 0) return
    const currentIndex = Math.max(0, visibleBooks.findIndex((book) => book.id === selectedBook?.id))
    const nextIndex = Math.min(visibleBooks.length - 1, Math.max(0, currentIndex + direction))
    setSelectedId(visibleBooks[nextIndex].id)
    setMatches([])
    setEditing(false)
  }

  function handleShelfKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      moveSelection(1)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      moveSelection(-1)
    }
  }

  async function addBook(event?: FormEvent) {
    event?.preventDefault()
    const nextTitle = title.trim()
    if (!nextTitle || saving) return
    const alreadySaved = books.some((book) => book.format === activeFormat && book.title.trim().toLocaleLowerCase() === nextTitle.toLocaleLowerCase())
    setSaving(true)
    setError('')
    try {
      const created = await api.addBook(nextTitle, activeFormat)
      setBooks((current) => [created, ...current])
      setSelectedId(created.id)
      setTitle('')
      setShowRead(false)
      setShelfQuery('')
      setEditing(false)
      setMatches([])
      if (alreadySaved) setError('A book with this title is already in this section. I added another entry anyway.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The book could not be added.')
    } finally {
      setSaving(false)
    }
  }

  async function findDetails() {
    if (!selectedBook) return
    setSearching(true)
    setError('')
    try {
      const found = await api.catalogSearch(selectedBook.title)
      setMatches(found)
      if (found.length === 0) setError('No catalog matches found. You can still edit the book details manually.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Book lookup is unavailable right now.')
    } finally {
      setSearching(false)
    }
  }

  function startEditing(book: Book) {
    setEditTitle(book.title)
    setEditAuthor(book.authors.join(', '))
    setEditYear(book.published_date ?? '')
    setEditPages(book.page_count?.toString() ?? '')
    setEditRuntime(book.runtime_minutes?.toString() ?? '')
    setEditSynopsis(book.synopsis ?? '')
    setEditGenres(book.genre_tags.join(', '))
    setEditFormat(book.format)
    setEditing(true)
    setMatches([])
  }

  async function saveDetails(event: FormEvent) {
    event.preventDefault()
    if (!selectedBook) return
    try {
      const updated = await api.updateBook(selectedBook.id, {
        title: editTitle.trim() || selectedBook.title,
        authors: editAuthor.split(',').map((value) => value.trim()).filter(Boolean),
        published_date: editYear.trim() || null,
        page_count: editPages ? Number(editPages) : null,
        runtime_minutes: editRuntime ? Number(editRuntime) : null,
        synopsis: editSynopsis.trim() || null,
        genre_tags: editGenres.split(',').map((value) => value.trim()).filter(Boolean).slice(0, 3),
        genre_source: 'manual',
        format: editFormat,
      })
      setBooks((current) => current.map((book) => book.id === updated.id ? updated : book))
      setEditing(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Details could not be saved.')
    }
  }

  async function applyMatch(match: CatalogMatch) {
    if (!selectedBook) return
    setSearching(true)
    try {
      let synopsis = match.synopsis
      if (!synopsis && match.provider === 'Open Library' && match.provider_id) {
        try {
          synopsis = (await api.catalogDescription(match.provider_id)).synopsis
        } catch {
          // The rest of the selected catalog record can still be saved.
        }
      }
      const updated = await api.updateBook(selectedBook.id, {
        authors: match.authors,
        published_date: match.published_date,
        page_count: match.page_count,
        synopsis,
        genre_tags: match.categories.slice(0, 3),
        genre_source: 'catalog',
        cover_url: match.cover_url,
        isbn: match.isbn,
        metadata_source: match.provider,
        metadata_id: match.provider_id,
      })
      setBooks((current) => current.map((book) => book.id === updated.id ? updated : book))
      setMatches([])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Book details could not be added.')
    } finally {
      setSearching(false)
    }
  }

  async function toggleRead() {
    if (!selectedBook) return
    const updated = await api.updateBook(selectedBook.id, {
      status: selectedBook.status === 'read' ? 'to_read' : 'read',
    })
    setBooks((current) => current.map((book) => book.id === updated.id ? updated : book))
  }

  async function changeStatus(status: BookStatus) {
    if (!selectedBook) return
    const updated = await api.updateBook(selectedBook.id, { status })
    setBooks((current) => current.map((book) => book.id === updated.id ? updated : book))
  }

  async function suggestGenres() {
    if (!selectedBook) return
    setSuggesting(true)
    setError('')
    try {
      const updated = await api.suggestGenres(selectedBook.id)
      setBooks((current) => current.map((book) => book.id === updated.id ? updated : book))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'AI genre suggestions are unavailable right now.')
    } finally {
      setSuggesting(false)
    }
  }

  async function removeBook() {
    if (!selectedBook) return
    if (!window.confirm(`Remove “${selectedBook.title}” from your shelf?`)) return
    await api.deleteBook(selectedBook.id)
    setBooks((current) => current.filter((book) => book.id !== selectedBook.id))
    setSelectedId(null)
    setMatches([])
    setEditing(false)
  }

  return (
    <main className="min-h-screen px-4 pb-12 sm:px-8 lg:px-12">
      <header className="mx-auto flex max-w-7xl flex-col gap-5 py-6 md:flex-row md:items-center md:justify-between">
        <a href="#top" className="brand-mark" aria-label="TBR Shelf home">TBR <span>Shelf</span></a>
        <div className="quick-add-wrap">
          <form onSubmit={addBook} className="quick-add">
            <span className="quick-add-mark" aria-hidden="true">＋</span>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={handleTitleKey}
              placeholder={`Add a title to ${formats.find((item) => item.id === activeFormat)?.label}`}
              aria-label="Book title to add"
              maxLength={300}
            />
            <button type="submit" disabled={!title.trim() || saving}>
              {saving ? 'Adding…' : 'Add'}
            </button>
          </form>
          <p className="quick-add-hint">Press Enter to add it. We’ll look for its cover and details.</p>
        </div>
        <button className={`archive-button ${showRead ? 'archive-button-active' : ''}`} onClick={() => { setShowRead((value) => !value); setMatches([]); setEditing(false) }}>
          {showRead ? '← Back to TBR' : `Read shelf · ${books.filter((book) => book.status === 'read').length}`}
        </button>
      </header>

      <section id="top" className="mx-auto max-w-7xl">
        <div className="intro-row">
          <div>
            <p className="eyebrow">YOUR PERSONAL READING ROOM</p>
            <h1>{showRead ? 'The books you’ve finished' : 'A shelf for later.'}</h1>
            <p className="subhead">{showRead ? 'A little archive of stories that stayed with you.' : 'A home for every book waiting for its turn.'}</p>
          </div>
          <p className="book-count">{visibleBooks.length} {visibleBooks.length === 1 ? 'book' : 'books'} on this shelf</p>
        </div>

        <nav className="format-tabs" aria-label="Book format">
          {formats.map((format) => (
            <button key={format.id} className={activeFormat === format.id ? 'format-tab active' : 'format-tab'} onClick={() => { setActiveFormat(format.id); setMatches([]); setEditing(false) }}>
              {format.label}<span>{books.filter((book) => book.format === format.id && (showRead ? book.status === 'read' : book.status !== 'read')).length}</span>
            </button>
          ))}
        </nav>

        <div className="shelf-tools">
          <label className="shelf-search"><span aria-hidden="true">⌕</span><input value={shelfQuery} onChange={(event) => setShelfQuery(event.target.value)} placeholder="Search this shelf" aria-label="Search books on this shelf" /></label>
          <label className="sort-control">Sort by<select value={sortBy} onChange={(event) => setSortBy(event.target.value as typeof sortBy)}><option value="recent">Recently added</option><option value="title">Title</option><option value="author">Author</option><option value="year">Publication year</option></select></label>
          <div className="view-toggle" aria-label="Shelf view"><button className={viewMode === 'shelf' ? 'selected' : ''} onClick={() => setViewMode('shelf')}>Spines</button><button className={viewMode === 'list' ? 'selected' : ''} onClick={() => setViewMode('list')}>List</button></div>
        </div>

        {error && <p className="status-message" role="status">{error}<button onClick={() => setError('')} aria-label="Dismiss message">×</button></p>}

        <div className="shelf-and-details">
          <section className="shelf-card" tabIndex={0} onKeyDown={handleShelfKey} aria-label={`${showRead ? 'Read' : 'To be read'} ${activeFormat} books. Use left and right arrow keys to browse.`}>
            {loading ? <div className="empty-shelf">Warming up your shelf…</div> : visibleBooks.length ? (
              <>
                {viewMode === 'shelf' ? <>
                  <BookShelf3D books={visibleBooks} selectedId={selectedBook?.id ?? null} onSelect={(book) => { setSelectedId(book.id); setMatches([]); setEditing(false) }} onStep={moveSelection} />
                  <div className="shelf-controls">
                    <button onClick={() => moveSelection(-1)} disabled={selectedBook?.id === visibleBooks[0]?.id}>← Previous</button>
                    <span>{Math.max(1, visibleBooks.findIndex((book) => book.id === selectedBook?.id) + 1)} of {visibleBooks.length}</span>
                    <button onClick={() => moveSelection(1)} disabled={selectedBook?.id === visibleBooks[visibleBooks.length - 1]?.id}>Next →</button>
                  </div>
                  <div className="spine-list" aria-label="Choose a book">
                    {visibleBooks.map((book) => (
                      <button key={book.id} className={selectedBook?.id === book.id ? 'spine-chip selected' : 'spine-chip'} onClick={() => { setSelectedId(book.id); setMatches([]); setEditing(false) }} title={book.title}>{book.title}</button>
                    ))}
                  </div>
                  <p className="shelf-instruction">Scroll over the shelf or choose a spine to bring a book forward</p>
                </> : <div className="book-list-view">
                  {visibleBooks.map((book) => <button key={book.id} className={selectedBook?.id === book.id ? 'book-list-row selected' : 'book-list-row'} onClick={() => { setSelectedId(book.id); setMatches([]); setEditing(false) }}><strong>{book.title}</strong><span>{book.authors.join(', ') || 'Author to be added'}</span><small>{displayYear(book.published_date)}</small></button>)}
                </div>}
              </>
            ) : (
              <div className="empty-shelf">
                <span className="empty-flower" aria-hidden="true">✳</span>
                <h2>{shelfQuery ? 'No books match that search.' : showRead ? 'No finished books tucked away yet.' : 'A little room for your next read.'}</h2>
                <p>{shelfQuery ? 'Try another title or author.' : showRead ? 'Books you mark as read will appear here.' : 'Add a title above and it will find a place on this shelf.'}</p>
              </div>
            )}
          </section>

          <aside className="detail-card" aria-live="polite">
            {selectedBook ? (
              editing ? (
                <form onSubmit={saveDetails} className="edit-form">
                  <p className="eyebrow">BOOK DETAILS</p>
                  <label>Title<input value={editTitle} onChange={(event) => setEditTitle(event.target.value)} required /></label>
                  <label>Format<select value={editFormat} onChange={(event) => setEditFormat(event.target.value as BookFormat)}>{formats.map((format) => <option key={format.id} value={format.id}>{format.label}</option>)}</select></label>
                  <label>Author<input value={editAuthor} onChange={(event) => setEditAuthor(event.target.value)} placeholder="Separate multiple authors with commas" /></label>
                  <div className="edit-two-col">
                    <label>Published<input value={editYear} onChange={(event) => setEditYear(event.target.value)} placeholder="Year or full date" /></label>
                    {editFormat === 'audiobook' ? <label>Runtime in minutes<input type="number" min="0" value={editRuntime} onChange={(event) => setEditRuntime(event.target.value)} /></label> : <label>Pages<input type="number" min="0" value={editPages} onChange={(event) => setEditPages(event.target.value)} /></label>}
                  </div>
                  <label>Synopsis<textarea rows={5} value={editSynopsis} onChange={(event) => setEditSynopsis(event.target.value)} /></label>
                  <label>Genres<input value={editGenres} onChange={(event) => setEditGenres(event.target.value)} placeholder="horror, mystery, psychological" /></label>
                  <div className="detail-actions"><button className="primary-button" type="submit">Save details</button><button type="button" className="text-button" onClick={() => setEditing(false)}>Cancel</button></div>
                </form>
              ) : (
                <>
                  <div className="cover-and-meta">
                    {selectedBook.cover_url && !coverFailed ? <img className="cover-preview" src={selectedBook.cover_url} alt={`Cover of ${selectedBook.title}`} onError={() => setCoverFailed(true)} /> : <div className="cover-placeholder"><span>YOUR<br />NEXT<br />CHAPTER</span></div>}
                    <div className="book-meta">
                      <p className="eyebrow">{selectedBook.status === 'reading' ? 'CURRENTLY READING' : selectedBook.status === 'read' ? 'FINISHED' : 'ON YOUR LIST'}</p>
                      <h2>{selectedBook.title}</h2>
                      <p className="author-line">{selectedBook.authors.length ? selectedBook.authors.join(', ') : 'Author to be added'}</p>
                      <div className="book-facts"><span>{displayYear(selectedBook.published_date)}</span>{selectedBook.format === 'audiobook' ? (selectedBook.runtime_minutes ? <span>{Math.floor(selectedBook.runtime_minutes / 60)}h {selectedBook.runtime_minutes % 60}m</span> : null) : selectedBook.page_count ? <span>{selectedBook.page_count} pages</span> : null}</div>
                      <label className="status-select-label">Status<select value={selectedBook.status} onChange={(event) => void changeStatus(event.target.value as BookStatus)}><option value="to_read">To read</option><option value="reading">Reading</option><option value="read">Read</option></select></label>
                    </div>
                  </div>
                  {selectedBook.lookup_status === 'pending' && <p className="lookup-note" role="status">Finding the cover and book details…</p>}
                  {selectedBook.lookup_status === 'not_found' && <p className="lookup-note" role="status">No close match found. You can search for another edition or add details yourself.</p>}
                  {selectedBook.lookup_status === 'unavailable' && <p className="lookup-note" role="status">Book details aren’t available right now. You can try the search below.</p>}
                  {selectedBook.genre_tags.length > 0 && <><p className="genre-caption">{selectedBook.genre_source === 'ai' ? 'AI-suggested genres' : selectedBook.genre_source === 'catalog' ? 'Catalog genres' : 'Genres'}</p><div className="genre-list">{selectedBook.genre_tags.slice(0, 3).map((genre) => <span key={genre}>{genre}</span>)}</div></>}
                  <p className="synopsis">{selectedBook.synopsis || (selectedBook.lookup_status === 'pending' ? 'Looking for a synopsis…' : 'Add the synopsis when you are ready, or search a book catalog to find matching details.')}</p>
                  {selectedBook.metadata_source && <p className="source-note">Book details from {selectedBook.metadata_source}. Check that this is the edition you want.</p>}
                  {matches.length > 0 && <div className="match-list"><p className="eyebrow">CHOOSE A MATCH</p>{matches.map((match, index) => <button key={`${match.provider}-${match.provider_id}-${index}`} className="match-row" onClick={() => void applyMatch(match)} disabled={searching}><strong>{match.title}</strong><span>{match.authors.join(', ') || 'Author unknown'} · {displayYear(match.published_date)}</span><small>{match.provider}</small></button>)}</div>}
                  <div className="detail-actions">
                    <button className="primary-button" onClick={() => void findDetails()} disabled={searching || selectedBook.lookup_status === 'pending'}>{searching ? 'Searching…' : selectedBook.metadata_source ? 'Change match' : 'Find cover & details'}</button>
                    <button className="text-button" onClick={() => void suggestGenres()} disabled={suggesting}>{suggesting ? 'Suggesting…' : 'Suggest 3 genres'}</button>
                    <button className="text-button" onClick={() => startEditing(selectedBook)} disabled={selectedBook.lookup_status === 'pending'}>Edit</button>
                    <button className="text-button" onClick={() => void toggleRead()}>{selectedBook.status === 'read' ? 'Move to TBR' : 'Mark read'}</button>
                    <button className="delete-button" onClick={() => void removeBook()} aria-label={`Delete ${selectedBook.title}`}>Remove</button>
                  </div>
                </>
              )
            ) : (
              <div className="detail-empty"><p className="eyebrow">A BOOK WILL APPEAR HERE</p><p>Add a title or choose one from the shelf to see its details.</p></div>
            )}
          </aside>
        </div>
      </section>
      <footer className="page-footer">Take your time. The stories will be here. <span>✳</span></footer>
    </main>
  )
}
