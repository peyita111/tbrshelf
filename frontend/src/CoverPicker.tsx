import { useState } from 'react'
import type { FormEvent } from 'react'
import { api, ApiError } from './api'
import { prepareCoverUpload } from './coverUpload'
import type { Book, CatalogMatch } from './types'

function googleBookLink(match: CatalogMatch) {
  const query: Record<string, string> = match.provider_id ? { id: match.provider_id } : { q: [match.title, ...match.authors].join(' ') }
  return `https://books.google.com/books?${new URLSearchParams(query)}`
}

export default function CoverPicker({ book, onUpdated, onClose }: {
  book: Book
  onUpdated: (updated: Book) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState([book.title, book.authors[0]].filter(Boolean).join(' ').slice(0, 250))
  const [results, setResults] = useState<CatalogMatch[]>([])
  const [searched, setSearched] = useState(false)
  const [searching, setSearching] = useState(false)
  const [saving, setSaving] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [imageUrl, setImageUrl] = useState('')

  async function search(event: FormEvent) {
    event.preventDefault()
    if (!query.trim() || searching) return
    setSearching(true)
    setError('')
    setSearched(false)
    try {
      setResults(await api.googleCovers(query.trim()))
      setSearched(true)
    } catch (reason) {
      setResults([])
      setError(reason instanceof Error ? reason.message : 'Cover search is unavailable right now.')
    } finally {
      setSearching(false)
    }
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
    <div className="google-attribution"><img src="https://books.google.com/googlebooks/images/poweredby.png" width="62" height="30" alt="Powered by Google" /></div>
    {searched && <div className="cover-results">
      <p className="section-label">Google Books search results</p>
      {results.length ? results.map((match, index) => <div className="cover-result" key={`${match.provider_id}-${index}`}>
        <div className="cover-result-image">{match.cover_url ? <img src={match.cover_url} alt={`Cover of ${match.title}`} /> : <span>No cover</span>}</div>
        <div><strong>{match.title}</strong><small>{match.authors.join(', ') || 'Author unknown'}{match.published_date ? ` · ${match.published_date.match(/\d{4}/)?.[0] ?? match.published_date}` : ''}{match.isbn ? ` · ISBN ${match.isbn}` : ''}</small>
          <div className="cover-result-actions"><button type="button" disabled={!match.cover_url || saving || preparing} onClick={() => match.cover_url && chooseCover(match.cover_url)}>Use this cover</button><a href={googleBookLink(match)} target="_blank" rel="noreferrer">View on Google Books ↗</a></div>
        </div>
      </div>) : <p>No results found. Try another title, author, or ISBN.</p>}
    </div>}
    <div className="cover-manual">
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
