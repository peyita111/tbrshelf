import { useState } from 'react'
import type { Book, CatalogMatch } from './types'

type MatchField = 'title' | 'authors' | 'published_date' | 'page_count' | 'isbn' | 'synopsis' | 'genre_tags' | 'cover_url'
const labels: Record<MatchField, string> = { title: 'Title', authors: 'Author', published_date: 'Published', page_count: 'Pages', isbn: 'ISBN', synopsis: 'Synopsis', genre_tags: 'Genres', cover_url: 'Cover' }

export default function MatchReview({ book, match, busy, onCancel, onApply }: {
  book: Book; match: CatalogMatch; busy: boolean; onCancel: () => void
  onApply: (values: Partial<Book>) => void
}) {
  const proposed: Partial<Book> = {
    title: match.title, authors: match.authors, published_date: match.published_date,
    page_count: match.page_count, isbn: match.isbn, synopsis: match.synopsis,
    genre_tags: match.categories.slice(0, 3), cover_url: match.cover_url,
  }
  const fields = (Object.keys(labels) as MatchField[]).filter((field) => {
    const value = proposed[field]
    return Array.isArray(value) ? value.length > 0 : Boolean(value)
  })
  const [selected, setSelected] = useState<Set<MatchField>>(() => new Set(fields.filter((field) => {
    const current = book[field]
    return Array.isArray(current) ? current.length === 0 : !current || (field === 'title' && current === book.isbn)
  })))
  const display = (value: unknown) => Array.isArray(value) ? value.join(', ') || 'Not set' : String(value || 'Not set')
  function apply() {
    const values: Partial<Book> = {}
    for (const field of selected) Object.assign(values, { [field]: proposed[field] })
    if (selected.has('genre_tags')) values.genre_source = 'catalog'
    if (selected.size) { values.metadata_source = match.provider; values.metadata_id = match.provider_id }
    onApply(values)
  }
  return <section className="match-review" aria-label="Review catalog match">
    <p className="section-label">REVIEW THIS MATCH</p>
    <p>Choose what to copy from {match.provider}. Your existing details stay unless you select a replacement.</p>
    <div className="match-review-fields">{fields.map((field) => <label key={field}>
      <input type="checkbox" checked={selected.has(field)} onChange={(event) => setSelected((current) => {
        const next = new Set(current); event.target.checked ? next.add(field) : next.delete(field); return next
      })} />
      <span><strong>{labels[field]}</strong><small>Current: {field === 'cover_url' ? (book.cover_url ? 'Existing cover' : 'Not set') : display(book[field])}</small><small>New: {field === 'cover_url' ? 'Catalog cover' : display(proposed[field])}</small></span>
      {field === 'cover_url' && match.cover_url && <img src={match.cover_url} alt="Proposed cover" />}
    </label>)}</div>
    <div className="edit-actions"><button type="button" className="primary-button" onClick={apply} disabled={busy || !selected.size}>{busy ? 'Saving…' : 'Apply selected details'}</button><button type="button" className="text-button" onClick={onCancel} disabled={busy}>Back to results</button></div>
  </section>
}
