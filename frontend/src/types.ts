export type BookFormat = 'physical' | 'audiobook' | 'epub' | 'undecided'
export type BookStatus = 'to_read' | 'reading' | 'read'
export type BookLanguage = 'en' | 'es' | 'fr' | 'other'

export type Book = {
  id: string
  title: string
  authors: string[]
  format: BookFormat
  status: BookStatus
  language: BookLanguage | null
  language_checked_at: string | null
  published_date: string | null
  page_count: number | null
  runtime_minutes: number | null
  synopsis: string | null
  synopsis_source: string | null
  synopsis_source_url: string | null
  synopsis_manually_edited: boolean | number
  genre_tags: string[]
  genre_source: 'manual' | 'catalog' | 'ai'
  cover_url: string | null
  spine_image: string | null
  spine_color: string | null
  isbn: string | null
  metadata_source: string | null
  metadata_id: string | null
  lookup_status: 'idle' | 'pending' | 'found' | 'not_found' | 'unavailable' | 'edited'
  added_at: string
  updated_at: string
}

export type CatalogMatch = {
  query_matches_title_and_author?: boolean
  query_matches_isbn?: boolean
  provider: string
  provider_id: string | null
  title: string
  authors: string[]
  published_date: string | null
  page_count: number | null
  synopsis: string | null
  categories: string[]
  cover_url: string | null
  isbn: string | null
}

export type ReviewedBookDraft = {
  reviewed: true
  title: string
  authors: string[]
  format: BookFormat
  language: BookLanguage | null
  published_date: string | null
  page_count: number | null
  isbn: string | null
  synopsis: string | null
  synopsis_source: string | null
  synopsis_source_url: string | null
  synopsis_manually_edited: boolean
  genre_tags: string[]
  genre_source: 'manual' | 'catalog'
  cover_url: string | null
  metadata_source: string | null
  metadata_id: string | null
}
