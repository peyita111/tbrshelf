import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { api, ApiError } from './api'
import { prepareCoverUpload } from './coverUpload'
import type { Book, CatalogMatch } from './types'

function catalogLink(match: CatalogMatch) {
  if (match.provider === 'Google Books') {
    const query: Record<string, string> = match.provider_id ? { id: match.provider_id } : { q: [match.title, ...match.authors].join(' ') }
    return `https://books.google.com/books?${new URLSearchParams(query)}`
  }
  if (match.provider === 'Literal' && match.provider_id && /^[A-Za-z0-9-]+$/.test(match.provider_id)) return `https://literal.club/book/${match.provider_id}`
  if (match.provider === 'Open Library' && match.provider_id && /^\/(works\/OL\d+W|books\/OL\d+M)$/.test(match.provider_id)) return `https://openlibrary.org${match.provider_id}`
  return null
}

function CoverResult({ match, disabled, onChoose }: { match: CatalogMatch; disabled: boolean; onChoose: (url: string) => void }) {
  const [broken, setBroken] = useState(false)
  const link = catalogLink(match)
  return <div className="cover-result">
    <div className="cover-result-image">{match.cover_url && !broken ? <img src={match.cover_url} alt={`Cover of ${match.title}`} loading="lazy" onError={() => setBroken(true)} /> : <span>Cover unavailable</span>}</div>
    <div><strong>{match.title}</strong><small>{match.authors.join(', ') || 'Author unknown'}{match.published_date ? ` · ${match.published_date.match(/\d{4}/)?.[0] ?? match.published_date}` : ''}{match.isbn ? ` · ISBN ${match.isbn}` : ''} · {match.provider}</small>
      <div className="cover-result-actions"><button type="button" disabled={!match.cover_url || broken || disabled} onClick={() => match.cover_url && onChoose(match.cover_url)}>Use this cover</button>{link && <a href={link} target="_blank" rel="noreferrer">View on {match.provider} ↗</a>}</div>
    </div>
  </div>
}

export default function CoverPicker({ book, onUpdated, onClose }: {
  book: Book
  onUpdated: (updated: Book) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState(book.title.slice(0, 250))
  const [results, setResults] = useState<CatalogMatch[]>([])
  const [searched, setSearched] = useState(false)
  const [searching, setSearching] = useState(false)
  const [saving, setSaving] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [imageUrl, setImageUrl] = useState('')
  const controller = useRef<AbortController | null>(null)
  const cachedResults = useRef(new Map<string, CatalogMatch[]>())
  const author = book.authors[0] ?? ''
  const imageSearch = `https://www.google.com/search?${new URLSearchParams({ tbm: 'isch', q: [book.title, author, 'book cover'].filter(Boolean).join(' ') })}`

  const findCovers = useCallback(async (value: string) => {
    const term = value.trim()
    if (!term) return
    controller.current?.abort()
    const nextController = new AbortController()
    controller.current = nextController
    setSearching(true)
    setError('')
    setSearched(false)
    try {
      const key = `${term.toLocaleLowerCase()}\n${author.toLocaleLowerCase()}`
      let matches = cachedResults.current.get(key)
      if (!matches) {
        matches = await api.coverSearch(term, author, nextController.signal)
        cachedResults.current.set(key, matches)
      }
      if (nextController.signal.aborted) return
      setResults(matches)
      setSearched(true)
    } catch (reason) {
      if (nextController.signal.aborted) return
      setResults([])
      setError(reason instanceof Error ? reason.message : 'Cover search is unavailable right now.')
    } finally {
      if (!nextController.signal.aborted) setSearching(false)
    }
  }, [author])

  useEffect(() => {
    void findCovers(book.title.slice(0, 250))
    return () => controller.current?.abort()
  }, [book.id, book.title, findCovers])

  function search(event: FormEvent) {
    event.preventDefault()
    void findCovers(query)
  }

  async function saveCover(save: (current: Book) => Promise<Book>) {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      let updated: Book
      try {
        updated = await save(book)
      } catch (reason) {
        if (!(reason instanceof ApiError) || reason.status !== 409) throw reason
        const latest = await api.book(book.id)
        onUpdated(latest)
        if (latest.cover_url !== book.cover_url) {
          setError('This cover changed in another window. Review it before choosing a new one.')
          return
        }
        updated = await save(latest)
      }
      onUpdated(updated)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The cover could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  function chooseCover(url: string) {
    void saveCover((current) => api.updateBook(current.id, { cover_url: url }, current.updated_at))
  }

  async function upload(event: FormEvent) {
    event.preventDefault()
    if (!file || saving || preparing) return
    setPreparing(true)
    setError('')
    try {
      if (!(await api.health()).features?.cover_uploads) throw new Error('Cover uploads are still updating. Please refresh and try again shortly.')
      const image = await prepareCoverUpload(file)
      await saveCover((current) => api.uploadCover(current.id, image, current.updated_at))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The image could not be prepared.')
    } finally {
      setPreparing(false)
    }
  }

  function useImageLink(event: FormEvent) {
    event.preventDefault()
    try {
      const url = new URL(imageUrl.trim())
      if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 4096) throw new Error()
      chooseCover(url.href)
    } catch {
      setError('Please enter a valid HTTPS image link.')
    }
  }

  return <section className="cover-picker" aria-label="Choose a book cover">
    <div className="cover-picker-heading"><h3>Choose a cover</h3><button type="button" className="text-button" onClick={onClose}>Close ×</button></div>
    <form className="cover-search" onSubmit={search}>
      <label>Search by title, author, or ISBN<input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={250} /></label>
      <button type="submit" disabled={!query.trim() || searching || saving || preparing}>{searching ? 'Searching…' : 'Search'}</button>
    </form>
    {searching && <p className="lookup-note" role="status">Looking for covers…</p>}
    {searched && <div className="cover-results">
      <p className="section-label">Choose an edition</p>
      {results.length ? results.map((match, index) => <CoverResult key={`${match.provider}-${match.provider_id}-${match.cover_url}-${index}`} match={match} disabled={saving || preparing} onChoose={chooseCover} />)
        : <p>No covers found. Try another title, author, or ISBN.</p>}
      {results.some((match) => match.provider === 'Google Books' || match.cover_url?.startsWith('https://books.google.com/')) && <div className="google-attribution"><img src="https://books.google.com/googlebooks/images/poweredby.png" width="62" height="30" alt="Powered by Google" /></div>}
    </div>}
    <div className="cover-manual">
      <p className="cover-web-search"><a href={imageSearch} target="_blank" rel="noreferrer">Find a cover online</a><br /><small>Copy an image address or save an image to upload below.</small></p>
      <form onSubmit={upload}>
        <label>Or upload an image<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
        <small>JPEG, PNG, or WebP · visible on your shared shelf</small>
        <button type="submit" disabled={!file || saving || preparing}>{saving || preparing ? 'Saving…' : 'Use uploaded image'}</button>
      </form>
      <form onSubmit={useImageLink}>
        <label>Or paste an image link<input type="url" value={imageUrl} onChange={(event) => setImageUrl(event.target.value)} placeholder="https://…" maxLength={4096} /></label>
        <button type="submit" disabled={!imageUrl.trim() || saving || preparing}>Use image link</button>
      </form>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>
}
