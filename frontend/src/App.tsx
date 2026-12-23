import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent, KeyboardEvent } from 'react'
import { api } from './api'
import BookShelf3D from './BookShelf3D'
import { matchesShelfSearch } from './bookSearch'
import { chooseRandomBook } from './recommendation'
import type { Book, BookFormat, BookStatus, CatalogMatch } from './types'

type ShelfFilter = BookFormat | 'all'

const formats: { id: BookFormat; label: string }[] = [
  { id: 'physical', label: 'Physical' },
  { id: 'epub', label: 'ePub' },
  { id: 'audiobook', label: 'Audiobook' },
]

const filters: { id: ShelfFilter; label: string }[] = [{ id: 'all', label: 'All' }, ...formats]

function displayYear(value: string | null) {
  if (!value) return 'Not listed'
  return value.match(/\d{4}/)?.[0] ?? value
}

function spineSearchUrl(book: Book) {
  const terms = [book.title, book.authors[0], book.isbn, 'book spine'].filter(Boolean).join(' ')
  return `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(terms)}`
}

function descriptionAttemptKey(book: Book) {
  return `${book.id}:${book.title}:${book.metadata_source}:${book.metadata_id}:${book.isbn}:${book.authors.join('|')}`
}

function matchingCatalogTitle(savedTitle: string, catalogTitle?: string) {
  if (!catalogTitle) return savedTitle
  const normalize = (value: string) => value.normalize('NFKD').toLocaleLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, '')
  const withoutArticle = catalogTitle.replace(/^(?:the|an|a)\s+/i, '')
  if (normalize(catalogTitle) === normalize(savedTitle)) return catalogTitle
  if (normalize(withoutArticle) === normalize(savedTitle)) return withoutArticle
  return savedTitle
}

function capitalizeTitleWords(title: string) {
  return title.toLocaleLowerCase().replace(/(^|[^\p{L}\p{M}\p{N}])(\p{L})/gu,
    (_match, separator: string, letter: string) => separator + letter.toLocaleUpperCase())
}

function resizeSpineImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please choose an image file.'))
      return
    }
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      const scale = Math.min(1, 600 / image.naturalWidth, 1600 / image.naturalHeight)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      const context = canvas.getContext('2d')
      if (!context) { reject(new Error('The image could not be prepared.')); return }
      context.fillStyle = '#f5f1e8'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const result = canvas.toDataURL('image/jpeg', 0.84)
      if (result.length > 1_900_000) { reject(new Error('Please choose a smaller image.')); return }
      resolve(result)
    }
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That image could not be opened.')) }
    image.src = url
  })
}

export default function App() {
  const [books, setBooks] = useState<Book[]>([])
  const [catalogTitles, setCatalogTitles] = useState<Record<string, string>>({})
  const [activeFormat, setActiveFormat] = useState<ShelfFilter>('all')
  const [addFormat, setAddFormat] = useState<BookFormat>('physical')
  const [showRead, setShowRead] = useState(false)
  const [viewMode, setViewMode] = useState<'shelf' | 'list'>('shelf')
  const [shelfQuery, setShelfQuery] = useState('')
  const [sortBy, setSortBy] = useState<'recent' | 'title' | 'author' | 'year'>('recent')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [recommendationId, setRecommendationId] = useState<string | null>(null)
  const [brokenRecommendationCover, setBrokenRecommendationCover] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [matches, setMatches] = useState<CatalogMatch[]>([])
  const [searching, setSearching] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editingOriginal, setEditingOriginal] = useState<Book | null>(null)
  const [formError, setFormError] = useState('')
  const [editTitle, setEditTitle] = useState('')
  const [editAuthor, setEditAuthor] = useState('')
  const [editYear, setEditYear] = useState('')
  const [editPages, setEditPages] = useState('')
  const [editRuntime, setEditRuntime] = useState('')
  const [editSynopsis, setEditSynopsis] = useState('')
  const [editGenres, setEditGenres] = useState('')
  const [editFormat, setEditFormat] = useState<BookFormat>('physical')
  const [editSpineImage, setEditSpineImage] = useState('')
  const [descriptionLookingId, setDescriptionLookingId] = useState<string | null>(null)
  const attemptedDescriptions = useRef(new Set<string>())
  const activeDescriptionLookups = useRef(new Set<string>())
  const requestedCatalogTitles = useRef(new Set<string>())
  const shelfRef = useRef<HTMLElement>(null)
  const detailsRef = useRef<HTMLElement>(null)
  const recommendationRef = useRef<HTMLDivElement>(null)

  function mergeBook(updated: Book) {
    setBooks((current) => current.map((book) =>
      book.id === updated.id && updated.updated_at >= book.updated_at ? updated : book,
    ))
  }

  useEffect(() => {
    api.books()
      .then(setBooks)
      .catch((reason: Error) => setError(`Could not reach your bookshelf: ${reason.message}`))
      .finally(() => setLoading(false))
  }, [])

  const pendingLookupIds = books.filter((book) => book.lookup_status === 'pending').map((book) => book.id).sort().join(',')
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
    const matching = books.filter((book) =>
      (activeFormat === 'all' || book.format === activeFormat) &&
      (showRead ? book.status === 'read' : book.status !== 'read') &&
      matchesShelfSearch(book, shelfQuery),
    )
    return matching.sort((a, b) => {
      if (sortBy === 'title') return a.title.localeCompare(b.title)
      if (sortBy === 'author') return (a.authors[0] ?? '').localeCompare(b.authors[0] ?? '') || a.title.localeCompare(b.title)
      if (sortBy === 'year') return (b.published_date ?? '').localeCompare(a.published_date ?? '')
      return b.added_at.localeCompare(a.added_at)
    })
  }, [books, activeFormat, showRead, shelfQuery, sortBy])
  const selectedBook = visibleBooks.find((book) => book.id === selectedId) ?? null
  const selectedIndex = selectedBook ? visibleBooks.findIndex((book) => book.id === selectedBook.id) : -1
  const recommendedBook = books.find((book) => book.id === recommendationId && book.status === 'to_read') ?? null
  const hasUnreadBooks = books.some((book) => book.status === 'to_read')
  const openBookTitle = selectedBook && selectedBook.metadata_source === 'Open Library' && selectedBook.metadata_id && ['idle', 'found'].includes(selectedBook.lookup_status)
    ? matchingCatalogTitle(selectedBook.title, catalogTitles[selectedBook.metadata_id])
    : selectedBook?.title ?? ''

  useEffect(() => {
    if (selectedId && !selectedBook) { setSelectedId(null); setEditing(false); setMatches([]) }
  }, [selectedBook, selectedId])

  useEffect(() => {
    const book = selectedBook
    if (!book || book.synopsis || book.synopsis_manually_edited || !['idle', 'found', 'edited'].includes(book.lookup_status)) return
    if (!book.isbn && !book.authors.length && !(book.metadata_source === 'Open Library' && book.metadata_id)) return
    const key = descriptionAttemptKey(book)
    if (attemptedDescriptions.current.has(key)) return
    attemptedDescriptions.current.add(key)
    activeDescriptionLookups.current.add(book.id)
    setDescriptionLookingId(book.id)
    void api.fillDescription(book.id).then(mergeBook).catch(() => { /* The book stays available if the catalog is offline. */ })
      .finally(() => {
        activeDescriptionLookups.current.delete(book.id)
        setDescriptionLookingId((current) => current === book.id ? null : current)
      })
  }, [selectedBook])

  useEffect(() => {
    const book = selectedBook
    if (!book || book.metadata_source !== 'Open Library' || !book.metadata_id || !['idle', 'found'].includes(book.lookup_status)) return
    if (activeDescriptionLookups.current.has(book.id)) return
    const workId = book.metadata_id
    if (requestedCatalogTitles.current.has(workId)) return
    requestedCatalogTitles.current.add(workId)
    void api.catalogDescription(workId).then(({ title }) => {
      if (title) setCatalogTitles((current) => ({ ...current, [workId]: title }))
      else requestedCatalogTitles.current.delete(workId)
    }).catch(() => { requestedCatalogTitles.current.delete(workId) })
  }, [selectedBook, descriptionLookingId])

  function selectBook(book: Book, toggle = true) {
    setSelectedId((current) => toggle && current === book.id ? null : book.id)
    setMatches([])
    setEditing(false)
    setFormError('')
  }

  function closeBook() {
    setSelectedId(null)
    setMatches([])
    setEditing(false)
    setFormError('')
  }

  function chooseForMe() {
    const choice = chooseRandomBook(books, recommendationId)
    setRecommendationId(choice?.id ?? null)
    setBrokenRecommendationCover(null)
    if (choice) window.requestAnimationFrame(() => {
      recommendationRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' })
    })
  }

  function openRecommendation() {
    if (!recommendedBook || editing) return
    setShowRead(false)
    setActiveFormat('all')
    setShelfQuery('')
    selectBook(recommendedBook, false)
    window.requestAnimationFrame(() => {
      const target = detailsRef.current ?? shelfRef.current
      target?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center', inline: 'center' })
      target?.focus({ preventScroll: true })
    })
  }

  function moveSelection(direction: number) {
    if (!visibleBooks.length) return
    const next = selectedIndex < 0 ? (direction > 0 ? 0 : visibleBooks.length - 1)
      : Math.min(visibleBooks.length - 1, Math.max(0, selectedIndex + direction))
    if (next !== selectedIndex) selectBook(visibleBooks[next], false)
  }

  function handleShelfKey(event: KeyboardEvent<HTMLElement>) {
    if (event.target instanceof Element && event.target.closest('.book-details')) return
    if (event.key === 'Escape' && selectedBook) { event.preventDefault(); closeBook(); return }
    if (event.key === 'ArrowRight') { event.preventDefault(); moveSelection(1) }
    if (event.key === 'ArrowLeft') { event.preventDefault(); moveSelection(-1) }
  }

  function changeFilter(filter: ShelfFilter) {
    setActiveFormat(filter)
    if (filter !== 'all') setAddFormat(filter)
    setSelectedId(null)
    setMatches([])
    setEditing(false)
  }

  async function addBook(event: FormEvent) {
    event.preventDefault()
    const nextTitle = title.trim()
    if (!nextTitle || saving) return
    const alreadySaved = books.some((book) => book.format === addFormat && book.title.trim().toLocaleLowerCase() === nextTitle.toLocaleLowerCase())
    setSaving(true)
    setError('')
    try {
      const created = await api.addBook(nextTitle, addFormat)
      setBooks((current) => [created, ...current])
      setSelectedId(null)
      setTitle('')
      setShowRead(false)
      setShelfQuery('')
      setActiveFormat((current) => current === 'all' ? 'all' : addFormat)
      setEditing(false)
      setMatches([])
      if (alreadySaved) setError('A book with this title is already in this format. Another copy was added.')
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
      if (!found.length) setError('No catalog matches found. You can add the details yourself.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Book lookup is unavailable right now.')
    } finally {
      setSearching(false)
    }
  }

  function startEditing(book: Book) {
    setEditingOriginal(book)
    setEditTitle(book.title)
    setEditAuthor(book.authors.join(', '))
    setEditYear(book.published_date ?? '')
    setEditPages(book.page_count?.toString() ?? '')
    setEditRuntime(book.runtime_minutes?.toString() ?? '')
    setEditSynopsis(book.synopsis ?? '')
    setEditGenres(book.genre_tags.join(', '))
    setEditFormat(book.format)
    setEditSpineImage(book.spine_image ?? '')
    setFormError('')
    setEditing(true)
    setMatches([])
  }

  async function handleSpineFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    setFormError('')
    try {
      setEditSpineImage(await resizeSpineImage(file))
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : 'The image could not be opened.')
    }
    event.target.value = ''
  }

  async function saveDetails(event: FormEvent) {
    event.preventDefault()
    if (!selectedBook || !editingOriginal) return
    const spine = editSpineImage.trim()
    if (spine && !/^https?:\/\//i.test(spine) && !/^data:image\/(jpeg|png|webp);base64,/i.test(spine)) {
      setFormError('Use a direct image link beginning with https://, or upload a photo.')
      return
    }
    setFormError('')
    const updates: Partial<Book> = {}
    const nextTitle = editTitle.trim() || editingOriginal.title
    const nextAuthors = editAuthor.split(',').map((value) => value.trim()).filter(Boolean)
    const nextYear = editYear.trim() || null
    const nextPages = editPages ? Number(editPages) : null
    const nextRuntime = editRuntime ? Number(editRuntime) : null
    const nextSynopsis = editSynopsis.trim() || null
    const nextGenres = editGenres.split(',').map((value) => value.trim()).filter(Boolean).slice(0, 3)
    if (nextTitle !== editingOriginal.title) updates.title = nextTitle
    if (editAuthor !== editingOriginal.authors.join(', ')) updates.authors = nextAuthors
    if (nextYear !== editingOriginal.published_date) updates.published_date = nextYear
    if (nextPages !== editingOriginal.page_count) updates.page_count = nextPages
    if (nextRuntime !== editingOriginal.runtime_minutes) updates.runtime_minutes = nextRuntime
    if (nextSynopsis !== editingOriginal.synopsis) updates.synopsis = nextSynopsis
    if (editGenres !== editingOriginal.genre_tags.join(', ')) {
      updates.genre_tags = nextGenres
      updates.genre_source = 'manual'
    }
    if (editFormat !== editingOriginal.format) updates.format = editFormat
    if ((spine || null) !== editingOriginal.spine_image) updates.spine_image = spine || null
    if (!Object.keys(updates).length) { setEditing(false); return }
    try {
      const updated = await api.updateBook(selectedBook.id, updates)
      mergeBook(updated)
      setEditing(false)
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : 'Details could not be saved.')
    }
  }

  async function applyMatch(match: CatalogMatch) {
    if (!selectedBook) return
    setSearching(true)
    try {
      let synopsis = match.synopsis
      let catalogTitle = match.title
      if (!synopsis && match.provider === 'Open Library' && match.provider_id) {
        try {
          const work = await api.catalogDescription(match.provider_id)
          synopsis = work.synopsis
          catalogTitle = work.title || catalogTitle
        } catch { /* Save other available fields. */ }
      }
      const updated = await api.updateBook(selectedBook.id, {
        ...(match.query_matches_title_and_author ? { title: match.title } : {}),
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
      if (match.provider === 'Open Library' && match.provider_id && catalogTitle) {
        requestedCatalogTitles.current.add(match.provider_id)
        setCatalogTitles((current) => ({ ...current, [match.provider_id!]: catalogTitle }))
      }
      attemptedDescriptions.current.delete(descriptionAttemptKey(updated))
      mergeBook(updated)
      setMatches([])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Book details could not be added.')
    } finally {
      setSearching(false)
    }
  }

  async function changeStatus(status: BookStatus) {
    if (!selectedBook) return
    try { mergeBook(await api.updateBook(selectedBook.id, { status })) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Status could not be saved.') }
  }

  async function suggestGenres() {
    if (!selectedBook) return
    setSuggesting(true)
    setError('')
    try { mergeBook(await api.suggestGenres(selectedBook.id)) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Genre suggestions are unavailable right now.') }
    finally { setSuggesting(false) }
  }

  async function removeBook() {
    if (!selectedBook || !window.confirm(`Remove “${selectedBook.title}” from your shelf?`)) return
    try {
      await api.deleteBook(selectedBook.id)
      setBooks((current) => current.filter((book) => book.id !== selectedBook.id))
      setSelectedId(null)
      setMatches([])
      setEditing(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The book could not be removed.')
    }
  }

  const bookDetails = selectedBook ? (
    <article ref={detailsRef} className="book-details" aria-live="polite" tabIndex={0} aria-label={`Details for ${selectedBook.title}`}>
          <div className="book-details-top"><button type="button" onClick={closeBook} aria-label="Close book details">{editing ? 'Close book ×' : 'Close ×'}</button></div>
          {editing ? <form onSubmit={saveDetails} className="edit-form">
            <div className="edit-heading"><div><p className="detail-script">make it yours</p><h2>Edit book details</h2></div><button type="button" className="close-edit" onClick={() => setEditing(false)}>Cancel edit ×</button></div>
            <div className="edit-grid">
              <label>Title<input value={editTitle} onChange={(event) => setEditTitle(event.target.value)} required /></label>
              <label>Author<input value={editAuthor} onChange={(event) => setEditAuthor(event.target.value)} placeholder="Separate authors with commas" /></label>
              <label>Format<select value={editFormat} onChange={(event) => setEditFormat(event.target.value as BookFormat)}>{formats.map((format) => <option key={format.id} value={format.id}>{format.label}</option>)}</select></label>
              <label>Published<input value={editYear} onChange={(event) => setEditYear(event.target.value)} placeholder="Year or full date" /></label>
              {editFormat === 'audiobook' ? <label>Runtime in minutes<input type="number" min="0" value={editRuntime} onChange={(event) => setEditRuntime(event.target.value)} /></label> : <label>Pages<input type="number" min="0" value={editPages} onChange={(event) => setEditPages(event.target.value)} /></label>}
              <label>Genres<input value={editGenres} onChange={(event) => setEditGenres(event.target.value)} placeholder="Horror, mystery, psychological" /></label>
              <label className="edit-wide">Synopsis<textarea rows={5} value={editSynopsis} onChange={(event) => setEditSynopsis(event.target.value)} /></label>
              <div className="edit-wide spine-editor"><div><label>Spine image link<input type="text" value={editSpineImage.startsWith('data:') ? '' : editSpineImage} onChange={(event) => setEditSpineImage(event.target.value)} placeholder="Paste a direct image URL" /></label><p>Or upload a photo of the spine. <a href={spineSearchUrl(selectedBook)} target="_blank" rel="noreferrer">Search for one ↗</a></p><input className="file-input" type="file" accept="image/jpeg,image/png,image/webp" aria-label="Upload a spine photo" onChange={(event) => void handleSpineFile(event)} />{editSpineImage && <button type="button" className="clear-image" onClick={() => setEditSpineImage('')}>Remove spine image</button>}</div>{editSpineImage && <img src={editSpineImage} alt="Spine image preview" className="spine-preview" />}</div>
            </div>
            {formError && <p className="form-error" role="alert">{formError}</p>}
            <div className="edit-actions"><button className="primary-button" type="submit">Save changes ↗</button><button type="button" className="text-button" onClick={() => setEditing(false)}>Cancel</button></div>
          </form> : <>
            <div className="detail-heading">
              <div>
                <p className="detail-script">{selectedBook.status === 'read' ? 'a story finished' : selectedBook.status === 'reading' ? 'currently reading' : 'on your list'}</p>
                <h2>{capitalizeTitleWords(openBookTitle)}</h2>
                <p className="author-line">{selectedBook.authors.length ? `by ${selectedBook.authors.join(', ')}` : 'Author to be added'}</p>
              </div>
              <div className="book-facts">
                <div><span>Published</span><strong>{displayYear(selectedBook.published_date)}</strong></div>
                {selectedBook.format !== 'audiobook' && <div><span>Length</span><strong>{selectedBook.page_count ? `${selectedBook.page_count} pages` : 'Not listed'}</strong></div>}
                <div><span>Format</span><strong>{formats.find((format) => format.id === selectedBook.format)?.label}</strong></div>
              </div>
            </div>
            {selectedBook.lookup_status === 'pending' && <p className="lookup-note" role="status">Finding the cover and book details…</p>}
            {selectedBook.lookup_status === 'not_found' && <p className="lookup-note" role="status">No clear match found. You can search for a match or add details yourself.</p>}
            {selectedBook.lookup_status === 'unavailable' && <p className="lookup-note" role="status">Book details aren’t available right now. You can try the search below.</p>}
            {selectedBook.genre_tags.length > 0 && <div className="genre-list" aria-label="Genres">{selectedBook.genre_tags.slice(0, 3).map((genre, index) => <span key={`${genre}-${index}`}>{genre}</span>)}</div>}
            <div className="synopsis-block"><p className="section-label">ABOUT THE BOOK</p><p className="synopsis">{selectedBook.synopsis || (selectedBook.lookup_status === 'pending' || descriptionLookingId === selectedBook.id ? 'Looking for a synopsis…' : 'A description isn’t available yet. You can add one in Edit details.')}</p>{selectedBook.synopsis && selectedBook.synopsis_source && selectedBook.synopsis_source !== selectedBook.metadata_source && <p className="source-note">Synopsis from {selectedBook.synopsis_source_url ? <a href={selectedBook.synopsis_source_url} target="_blank" rel="noreferrer">{selectedBook.synopsis_source} ↗</a> : selectedBook.synopsis_source}.</p>}</div>
            {selectedBook.metadata_source && <p className="source-note">Details from {selectedBook.metadata_source}. Check that this is the edition you want.</p>}
            {matches.length > 0 && <div className="match-list"><p className="section-label">CHOOSE A MATCH</p>{matches.map((match, index) => <button key={`${match.provider}-${match.provider_id}-${index}`} className="match-row" onClick={() => void applyMatch(match)} disabled={searching}>{match.cover_url && <img src={match.cover_url} alt="" />}<span><strong>{match.title}</strong><small>{match.authors.join(', ') || 'Author unknown'} · {displayYear(match.published_date)} · {match.provider}</small></span><span aria-hidden="true">↗</span></button>)}</div>}
            <div className="detail-actions"><button className="primary-button" onClick={() => startEditing(selectedBook)} disabled={selectedBook.lookup_status === 'pending'}>Edit details ↗</button><button className="text-button" onClick={() => void findDetails()} disabled={searching || selectedBook.lookup_status === 'pending'}>{searching ? 'Searching…' : selectedBook.metadata_source ? 'Change match' : 'Find details'}</button><button className="text-button" onClick={() => void changeStatus(selectedBook.status === 'read' ? 'to_read' : 'read')}>{selectedBook.status === 'read' ? 'Move to TBR' : 'Mark as read'}</button><details className="more-actions"><summary>More</summary><div><a href={spineSearchUrl(selectedBook)} target="_blank" rel="noreferrer">Find a spine image ↗</a><button onClick={() => void changeStatus(selectedBook.status === 'reading' ? 'to_read' : 'reading')}>{selectedBook.status === 'reading' ? 'Move to to-read' : 'Mark as reading'}</button><button onClick={() => void suggestGenres()} disabled={suggesting}>{suggesting ? 'Suggesting…' : 'Suggest genres'}</button><button className="delete-button" onClick={() => void removeBook()}>Remove book</button></div></details></div>
          </>}
        </article>
  ) : null

  return (
    <main className="app-shell" id="top">
      <header className="site-header">
        <a href="#top" className="brand-mark" aria-label="TBR Shelf home">tbr shelf<span>✳</span></a>
        <span className="header-caption">A HOME FOR THE STORIES AHEAD</span>
        <button className="archive-button" onClick={() => { setShowRead((value) => !value); closeBook() }}>
          {showRead ? '← Back to shelf' : `Read shelf  ${books.filter((book) => book.status === 'read').length} ↗`}
        </button>
      </header>

      <section className="hero" aria-labelledby="page-title">
        <p className="hero-label">{showRead ? 'A LITTLE COLLECTION OF FINISHED STORIES' : 'A PERSONAL COLLECTION OF STORIES TO COME'}</p>
        <h1 id="page-title">{showRead ? 'Read Shelf' : 'TBR Shelf'}</h1>
        <p className="hero-script">{showRead ? 'stories that stayed with you' : 'for the books you can’t wait to read'}</p>
        <form onSubmit={addBook} className="quick-add">
          <span aria-hidden="true" className="add-plus">+</span>
          <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Title + author (optional)" aria-label="Book title and optional author to add" maxLength={300} />
          <select value={addFormat} onChange={(event) => setAddFormat(event.target.value as BookFormat)} aria-label="Format for the new book">
            {formats.map((format) => <option key={format.id} value={format.id}>{format.label}</option>)}
          </select>
          <button type="submit" disabled={!title.trim() || saving}>{saving ? 'Adding…' : 'Add'} <span aria-hidden="true">↗</span></button>
        </form>
      </section>

      <section className="library" aria-label={showRead ? 'Read books' : 'To be read books'}>
        <div className="format-filter" role="group" aria-label="Filter books by format">
          {filters.map((filter) => <button key={filter.id} type="button" className={activeFormat === filter.id ? 'active' : ''} aria-pressed={activeFormat === filter.id} onClick={() => changeFilter(filter.id)}>{filter.label}</button>)}
        </div>
        <div className="shelf-tools">
          <label className="shelf-search"><span aria-hidden="true">⌕</span><input value={shelfQuery} onChange={(event) => setShelfQuery(event.target.value)} placeholder="Search your shelf" aria-label="Search books on this shelf" /></label>
          <div className="shelf-tools-right">
            <label className="sort-control">Sort <select value={sortBy} onChange={(event) => setSortBy(event.target.value as typeof sortBy)}><option value="recent">Recently added</option><option value="title">Title</option><option value="author">Author</option><option value="year">Publication year</option></select></label>
            <div className="view-toggle" role="group" aria-label="Shelf view"><button className={viewMode === 'shelf' ? 'selected' : ''} aria-pressed={viewMode === 'shelf'} onClick={() => setViewMode('shelf')}>Shelf</button><button className={viewMode === 'list' ? 'selected' : ''} aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}>List</button></div>
          </div>
        </div>
        {error && <p className="status-message" role="status">{error}<button onClick={() => setError('')} aria-label="Dismiss message">×</button></p>}

        <section ref={shelfRef} className="shelf-stage" tabIndex={0} onKeyDown={handleShelfKey} aria-label="Bookshelf. Use left and right arrow keys to browse.">
          {loading ? <div className="empty-shelf"><p>Gathering your books…</p></div> : visibleBooks.length ? (
            viewMode === 'shelf' ? <BookShelf3D books={visibleBooks} selectedId={selectedBook?.id ?? null} details={bookDetails} onSelect={selectBook} onStep={moveSelection} /> : (
              <div className="book-list-view">{visibleBooks.map((book) => <button key={book.id} className={selectedBook?.id === book.id ? 'book-list-row selected' : 'book-list-row'} onClick={() => selectBook(book)}><span>{book.title}</span><small>{book.authors.join(', ') || 'Author to be added'}</small><small>{displayYear(book.published_date)}</small></button>)}</div>
            )
          ) : <div className="empty-shelf"><span>✳</span><p>{shelfQuery ? 'No books match that search.' : showRead ? 'Finished books will find a home here.' : 'Your next read belongs here.'}</p><small>{shelfQuery ? 'Try another title or author.' : 'Add a title above to begin.'}</small></div>}
        </section>

        {visibleBooks.length > 0 && <div className="shelf-nav"><button onClick={() => moveSelection(-1)} disabled={selectedIndex === 0} aria-label="Previous book">←</button><span>{selectedIndex < 0 ? 'CHOOSE A BOOK' : <>{String(selectedIndex + 1).padStart(2, '0')} <i>/</i> {String(visibleBooks.length).padStart(2, '0')}</>}</span><button onClick={() => moveSelection(1)} disabled={selectedIndex === visibleBooks.length - 1} aria-label="Next book">→</button></div>}

        {viewMode === 'list' && bookDetails}
      </section>
      {!showRead && <section className="choose-section" aria-labelledby="choose-heading">
        <p className="section-label">A LITTLE HELP FROM YOUR SHELF</p>
        <h2 id="choose-heading">Can’t decide?</h2>
        <p className="choose-note">Pick a surprise from your unread books, in any format.</p>
        <button className="choose-button" type="button" onClick={chooseForMe} disabled={loading || !hasUnreadBooks}>Choose for me <span aria-hidden="true">✳</span></button>
        {!loading && !hasUnreadBooks && <p className="choose-empty">Add a book you haven’t started yet to get a suggestion.</p>}
        <div aria-live="polite" aria-atomic="true">
          {recommendedBook && <div ref={recommendationRef} className="recommendation-card">
            <div className="recommendation-cover">
              {recommendedBook.cover_url && recommendedBook.cover_url !== brokenRecommendationCover
                ? <img src={recommendedBook.cover_url} alt="" onError={() => setBrokenRecommendationCover(recommendedBook.cover_url)} />
                : <span aria-hidden="true">✳</span>}
            </div>
            <div className="recommendation-copy">
              <p className="section-label">YOUR NEXT READ</p>
              <h3>{capitalizeTitleWords(recommendedBook.title)}</h3>
              <p className="recommendation-author">{recommendedBook.authors.length ? `by ${recommendedBook.authors.join(', ')}` : 'Author to be added'}</p>
              <p className="recommendation-format">{formats.find((format) => format.id === recommendedBook.format)?.label}</p>
              <button className="recommendation-open" type="button" onClick={openRecommendation} disabled={editing}>Open on shelf ↗</button>
              {editing && <p className="choose-empty">Save or cancel your edits before opening this book.</p>}
            </div>
          </div>}
        </div>
      </section>}
      <footer className="page-footer"><span>✳</span> a little shelf, just for you <span>✳</span></footer>
    </main>
  )
}
