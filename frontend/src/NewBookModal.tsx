import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { api } from './api'
import { formats } from './bookFormats'
import { isPossibleDuplicate } from './bookSearch'
import { languageOptions } from './bookLanguages'
import { isbnVariants, looksLikeIsbn, normalizeIsbn } from './isbn'
import { displayBookTags } from './moods'
import type { Book, BookFormat, BookLanguage, CatalogMatch, ReviewedBookDraft } from './types'

function key(value: string) {
  return value.normalize('NFKD').toLocaleLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function sameBook(left: CatalogMatch, right: CatalogMatch) {
  if (left.isbn && right.isbn) return isbnVariants(left.isbn).some((isbn) => isbnVariants(right.isbn).includes(isbn))
  const authors = new Set(left.authors.map(key))
  return key(left.title) === key(right.title) && right.authors.some((author) => authors.has(key(author)))
}

function bestUnambiguousMatch(query: string, matches: CatalogMatch[]) {
  const isbn = normalizeIsbn(query)
  const candidates = isbn
    ? matches.filter((item) => item.query_matches_isbn || isbnVariants(item.isbn).includes(isbn))
    : matches.filter((item) => item.query_matches_title_and_author || key(item.title) === key(query))
  if (!candidates.length) return null
  const first = candidates[0]
  if (candidates.some((item) => !sameBook(first, item) && first !== item)) return null
  return [...candidates].sort((a, b) => Number(Boolean(b.synopsis)) + Number(Boolean(b.cover_url)) + Number(Boolean(b.page_count))
    - Number(Boolean(a.synopsis)) - Number(Boolean(a.cover_url)) - Number(Boolean(a.page_count)))[0]
}

export default function NewBookModal({ initialQuery, initialFormat, onClose, onSaved, onOpenExisting }: {
  initialQuery: string
  initialFormat: BookFormat
  onClose: () => void
  onSaved: (book: Book) => void
  onOpenExisting: (book: Book) => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const generation = useRef(0)
  const draftTouched = useRef(false)
  const synopsisTouched = useRef(false)
  const genresTouched = useRef(false)
  const [query, setQuery] = useState(initialQuery)
  const [title, setTitle] = useState(normalizeIsbn(initialQuery) ? '' : initialQuery)
  const [author, setAuthor] = useState('')
  const [format, setFormat] = useState<BookFormat>(initialFormat)
  const [language, setLanguage] = useState<BookLanguage | ''>('')
  const [year, setYear] = useState('')
  const [pages, setPages] = useState('')
  const [isbn, setIsbn] = useState(normalizeIsbn(initialQuery) ?? '')
  const [genres, setGenres] = useState('')
  const [synopsis, setSynopsis] = useState('')
  const [cover, setCover] = useState('')
  const [brokenCover, setBrokenCover] = useState(false)
  const [matches, setMatches] = useState<CatalogMatch[]>([])
  const [selected, setSelected] = useState<CatalogMatch | null>(null)
  const [source, setSource] = useState<{ synopsis: string; source: string | null; url: string | null } | null>(null)
  const [searching, setSearching] = useState(false)
  const [enriching, setEnriching] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [duplicate, setDuplicate] = useState<Book | null>(null)

  function chooseMatch(match: CatalogMatch, candidates: CatalogMatch[], searchGeneration: number) {
    const compatible = candidates.filter((item) => sameBook(match, item))
    const tagList = displayBookTags(compatible.flatMap((item) => item.categories)).slice(0, 3)
    const relatedDescription = compatible.find((item) => item.synopsis)
    const initialDescription = match.synopsis || relatedDescription?.synopsis || ''
    const descriptionProvider = match.synopsis ? match : relatedDescription
    synopsisTouched.current = false
    genresTouched.current = false
    setSelected(match)
    setTitle(match.title)
    setAuthor(match.authors.join(', '))
    setYear(match.published_date ?? '')
    setPages(match.page_count?.toString() ?? '')
    setIsbn(match.isbn ?? normalizeIsbn(query) ?? '')
    setCover(match.cover_url ?? compatible.find((item) => item.cover_url)?.cover_url ?? '')
    setBrokenCover(false)
    setSynopsis(initialDescription)
    setGenres(tagList.join(', '))
    setSource(initialDescription ? { synopsis: initialDescription, source: descriptionProvider?.provider ?? null,
      url: descriptionProvider?.provider === 'Literal' && descriptionProvider.provider_id ? `https://literal.club/book/${descriptionProvider.provider_id}` : null } : null)
    setDuplicate(null)
    setEnriching(true)
    void api.previewCatalogMatch({ ...match, synopsis: initialDescription || null, provider: descriptionProvider?.provider ?? match.provider, provider_id: descriptionProvider?.provider_id ?? match.provider_id }).then((preview) => {
      if (generation.current !== searchGeneration) return
      if (!synopsisTouched.current && preview.synopsis) {
        setSynopsis(preview.synopsis)
        setSource({ synopsis: preview.synopsis, source: preview.source, url: preview.url })
      }
      if (!genresTouched.current && preview.themes.length) setGenres(displayBookTags([...tagList, ...preview.themes]).slice(0, 3).join(', '))
    }).catch(() => { /* The visible fields stay editable if extra details are unavailable. */ })
      .finally(() => { if (generation.current === searchGeneration) setEnriching(false) })
  }

  async function searchCatalog(term: string) {
    const search = term.trim()
    if (!search) return
    if (search.length > 250) { setError('Please use a shorter search.'); return }
    if (looksLikeIsbn(search) && !normalizeIsbn(search)) { setError('That ISBN looks invalid. Check the digits and try again.'); return }
    const current = ++generation.current
    draftTouched.current = false
    setSearching(true); setEnriching(false); setError(''); setMessage(''); setMatches([]); setSelected(null); setDuplicate(null)
    synopsisTouched.current = false; genresTouched.current = false; setSource(null)
    setTitle(normalizeIsbn(search) ? '' : search); setAuthor(''); setYear(''); setPages(''); setIsbn(normalizeIsbn(search) ?? '')
    setSynopsis(''); setGenres(''); setCover(''); setBrokenCover(false); setLanguage('')
    try {
      const results = await api.catalogSearch(search)
      if (generation.current !== current) return
      setMatches(results)
      const match = bestUnambiguousMatch(search, results)
      if (match && !draftTouched.current) {
        chooseMatch(match, results, current)
        setMessage('Details are ready to review. Choose a different match if needed.')
      } else if (results.length) setMessage('Choose a matching book below, or fill in the details yourself.')
      else setMessage('No match found. You can change the search or enter the details yourself.')
    } catch (reason) {
      if (generation.current === current) setMessage(reason instanceof Error ? `${reason.message} You can still enter the details yourself.` : 'Search is unavailable. You can still enter the details yourself.')
    } finally { if (generation.current === current) setSearching(false) }
  }

  useEffect(() => {
    const dialog = dialogRef.current
    dialog?.showModal()
    void searchCatalog(initialQuery)
    return () => { generation.current++; if (dialog?.open) dialog.close() }
    // The modal is remounted for each new search.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function saveBook(event?: FormEvent, allowDuplicate = false) {
    event?.preventDefault()
    if (saving) return
    const cleanTitle = title.trim()
    const cleanIsbn = isbn.trim() ? normalizeIsbn(isbn) : null
    if (!cleanTitle) { setError('Add a title before saving.'); return }
    if (isbn.trim() && !cleanIsbn) { setError('That ISBN looks invalid. Check the digits and try again.'); return }
    if (pages && (!Number.isInteger(Number(pages)) || Number(pages) < 0)) { setError('Enter a valid page count.'); return }
    if (cover.trim()) {
      try { const url = new URL(cover.trim()); if (url.protocol !== 'https:' || url.username || url.password) throw new Error() }
      catch { setError('Use a complete HTTPS image link for the cover, or leave it blank.'); return }
    }
    setSaving(true); setError('')
    try {
      if (!(await api.health()).features?.reviewed_add) throw new Error('The book form is still updating. Refresh and try again in a moment.')
      if (!allowDuplicate) {
        const latest = await api.books()
        const authorQuery = [cleanTitle, author.split(',')[0]?.trim()].filter(Boolean).join(' ')
        const existing = latest.find((book) => (cleanIsbn && isPossibleDuplicate(book, cleanIsbn)) || isPossibleDuplicate(book, authorQuery))
        if (existing) { setDuplicate(existing); return }
      }
      const authors = author.split(',').map((item) => item.trim()).filter(Boolean)
      const sameIdentity = selected && key(selected.title) === key(cleanTitle)
        && selected.authors.map(key).join('|') === authors.map(key).join('|')
        && (!selected.isbn || !cleanIsbn || isbnVariants(selected.isbn).includes(cleanIsbn))
      const originalSynopsis = sameIdentity && source && !synopsisTouched.current && synopsis.trim() === source.synopsis.trim()
      const draft: ReviewedBookDraft = {
        reviewed: true, title: cleanTitle, authors, format, language: language || null,
        published_date: year.trim() || null, page_count: pages ? Number(pages) : null, isbn: cleanIsbn,
        synopsis: synopsis.trim() || null, synopsis_source: originalSynopsis ? source.source : null,
        synopsis_source_url: originalSynopsis ? source.url : null, synopsis_manually_edited: synopsisTouched.current || Boolean(synopsis.trim() && !originalSynopsis),
        genre_tags: genres.split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 3),
        genre_source: sameIdentity && !genresTouched.current ? 'catalog' : 'manual',
        cover_url: cover.trim() || null, metadata_source: sameIdentity ? selected.provider : null,
        metadata_id: sameIdentity ? selected.provider_id : null,
      }
      onSaved(await api.addReviewedBook(draft))
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The book could not be saved. Please try again.') }
    finally { setSaving(false) }
  }

  return <dialog ref={dialogRef} className="new-book-modal" aria-labelledby="new-book-heading" onCancel={(event) => { event.preventDefault(); if (!saving) onClose() }}>
    <div className="new-book-header"><div><p className="detail-script">a new story for later</p><h2 id="new-book-heading">Add a book</h2></div><button type="button" className="text-button" onClick={onClose} disabled={saving} aria-label="Close add book">Close ×</button></div>
    <form className="new-book-search" onSubmit={(event) => { event.preventDefault(); void searchCatalog(query) }}>
      <label>Search by title, author, or ISBN<input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={250} /></label>
      <button className="text-button" disabled={searching || !query.trim()}>{searching ? 'Searching…' : 'Search again'}</button>
    </form>
    <p className="new-book-status" role="status">{searching ? 'Looking for your book…' : message}</p>
    {matches.length > 0 && <details className="new-book-matches" open={!selected}>
      <summary>{selected ? 'See other matches' : 'Choose a match'}</summary>
      <div>{matches.slice(0, 8).map((match, index) => <button key={`${match.provider}-${match.provider_id}-${index}`} type="button" className={`new-book-match${selected === match ? ' selected' : ''}`} onClick={() => { const current = ++generation.current; chooseMatch(match, matches, current); setMessage('Details are ready to review.') }}>
        {match.cover_url && <img src={match.cover_url} alt="" loading="lazy" />}<span><strong>{match.title}</strong><small>{match.authors.join(', ') || 'Author unknown'} · {match.published_date?.match(/\d{4}/)?.[0] || 'Year unknown'} · {match.provider}</small></span>
      </button>)}</div>
    </details>}
    <form className="new-book-form" onSubmit={(event) => void saveBook(event)} onChange={() => { draftTouched.current = true; setDuplicate(null) }}>
      <div className="new-book-layout">
        <div className="new-book-cover">{cover && !brokenCover ? <img src={cover} alt="Selected book cover" onError={() => setBrokenCover(true)} /> : <span aria-hidden="true">✳</span>}<small>{cover && !brokenCover ? 'Cover preview' : 'No cover yet'}</small></div>
        <div className="new-book-fields">
          <label className="new-book-wide">Title<input value={title} onChange={(event) => setTitle(event.target.value)} required /></label>
          <label className="new-book-wide">Author<input value={author} onChange={(event) => setAuthor(event.target.value)} placeholder="Separate authors with commas" /></label>
          <label>Format<select value={format} onChange={(event) => setFormat(event.target.value as BookFormat)}>{formats.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
          <label>Language<select value={language} onChange={(event) => setLanguage(event.target.value as BookLanguage | '')}><option value="">Not set</option>{languageOptions.filter((option) => option.id !== 'unknown').map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
          <label>Published<input value={year} onChange={(event) => setYear(event.target.value)} placeholder="Year or date" /></label>
          <label>Pages<input type="number" min="0" value={pages} onChange={(event) => setPages(event.target.value)} /></label>
          <label className="new-book-wide">ISBN<input value={isbn} onChange={(event) => setIsbn(event.target.value)} placeholder="10 or 13 digits" /></label>
          <label className="new-book-wide">Genres &amp; themes<input value={genres} onChange={(event) => { genresTouched.current = true; setGenres(event.target.value) }} placeholder="Up to three, separated by commas" /></label>
          <label className="new-book-wide">Cover image link<input type="url" value={cover} onChange={(event) => { setCover(event.target.value); setBrokenCover(false) }} placeholder="https://…" /></label>
        </div>
      </div>
      <label className="new-book-synopsis">Synopsis<textarea rows={4} value={synopsis} onChange={(event) => { synopsisTouched.current = true; setSynopsis(event.target.value) }} placeholder="Add a description if one isn’t available." /></label>
      {enriching && <p className="new-book-status" role="status">Looking for more details… You can save now.</p>}
      {duplicate && <div className="duplicate-notice" role="alert"><p>“{duplicate.title}” may already be on your {formats.find((item) => item.id === duplicate.format)?.label} shelf.</p><button type="button" className="text-button" onClick={() => onOpenExisting(duplicate)}>Open existing book</button><button type="button" className="primary-button" disabled={saving} onClick={() => void saveBook(undefined, true)}>Add another copy</button></div>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="new-book-actions"><button className="primary-button" type="submit" disabled={saving || searching}>{saving ? 'Saving…' : 'Save book'}</button><button type="button" className="text-button" onClick={onClose} disabled={saving}>Cancel</button></div>
    </form>
  </dialog>
}
