import type { Book, BookFormat, CatalogMatch, ReviewedBookDraft } from './types'
import { supabase } from './auth'
import { shelfWrites } from './shelfSync'

const API_BASE = import.meta.env.VITE_API_URL?.replace(/\/+$/, '') || (import.meta.env.DEV ? 'http://127.0.0.1:8000' : '')

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'ApiError'
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const method = (options?.method ?? 'GET').toUpperCase()
  const finishWrite = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) ? shelfWrites.begin() : null
  try {
    const headers = new Headers(options?.headers)
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
    if (supabase) {
      const { data: { session } } = await supabase.auth.getSession()
      if (session) headers.set('Authorization', `Bearer ${session.access_token}`)
    }
    const response = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers,
    })
    if (!response.ok) {
      const detail = await response.json().catch(() => null)
      throw new ApiError(detail?.detail ?? `Request failed (${response.status})`, response.status)
    }
    if (response.status === 204) return undefined as T
    return await response.json() as T
  } finally {
    finishWrite?.()
  }
}

export const api = {
  health: () => request<{ ok: boolean; features?: { isbn_search?: boolean; undecided_format?: boolean; cover_uploads?: boolean; language_sorting?: boolean; reviewed_add?: boolean } }>('/api/health'),
  access: () => request<{ can_edit: boolean; auth_required: boolean }>('/api/access'),
  books: () => request<Book[]>('/api/books'),
  book: (id: string) => request<Book>(`/api/books/${id}`),
  coverForColorUrl: (id: string) => `${API_BASE}/api/books/${encodeURIComponent(id)}/cover-for-color`,
  coverUrl: (url: string) => url.startsWith('/api/books/') ? `${API_BASE}${url}` : url,
  addBook: (title: string, format: BookFormat) =>
    request<Book>('/api/books', {
      method: 'POST',
      body: JSON.stringify({ title, format }),
    }),
  addReviewedBook: (draft: ReviewedBookDraft) => request<Book>('/api/books', { method: 'POST', body: JSON.stringify(draft) }),
  updateBook: (id: string, values: Partial<Book>, expectedUpdatedAt?: string) =>
    request<Book>(`/api/books/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ ...values, ...(expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {}) }),
    }),
  uploadCover: (id: string, image: Blob, expectedUpdatedAt: string) =>
    request<Book>(`/api/books/${encodeURIComponent(id)}/uploaded-cover?${new URLSearchParams({ expected_updated_at: expectedUpdatedAt })}`, {
      method: 'PUT', headers: { 'Content-Type': image.type }, body: image,
    }),
  deleteBook: (id: string) => request<void>(`/api/books/${id}`, { method: 'DELETE' }),
  trash: () => request<{ id: string; title: string; deleted_at: string }[]>('/api/trash'),
  restoreDeletedBook: (id: string) => request<Book>(`/api/trash/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  restoreBook: (book: Book, expectedUpdatedAt: string | null, imageBase64: string | null) =>
    request<Book>('/api/backup/restore-book', { method: 'POST', body: JSON.stringify({ book, expected_updated_at: expectedUpdatedAt, image_base64: imageBase64 }) }),
  catalogSearch: (query: string) =>
    request<CatalogMatch[]>(`/api/catalog/search?q=${encodeURIComponent(query)}`),
  previewCatalogMatch: (match: CatalogMatch) => request<{ synopsis: string | null; source: string | null; url: string | null; themes: string[] }>('/api/catalog/preview', {
    method: 'POST', body: JSON.stringify({ title: match.title, authors: match.authors, isbn: match.isbn, provider: match.provider, provider_id: match.provider_id, synopsis: match.synopsis }),
  }),
  coverSearch: (query: string, author: string, signal?: AbortSignal) => {
    const params = new URLSearchParams({ q: query })
    if (author) params.set('author', author.slice(0, 150))
    return request<CatalogMatch[]>(`/api/catalog/covers?${params}`, { signal })
  },
  catalogDescription: (workId: string) =>
    request<{ synopsis: string | null; title: string | null }>(`/api/catalog/description?work_id=${encodeURIComponent(workId)}`),
  fillDescription: (id: string) =>
    request<Book>(`/api/books/${id}/fill-description`, { method: 'POST' }),
  enrichBook: (id: string) => request<Book>(`/api/books/${id}/enrich`, { method: 'POST' }),
  detectLanguage: (id: string) => request<Book>(`/api/books/${id}/detect-language`, { method: 'POST' }),
  suggestGenres: (id: string) =>
    request<{ genres: string[]; based_on_updated_at: string }>(`/api/books/${id}/suggest-genres`, { method: 'POST' }),
}
