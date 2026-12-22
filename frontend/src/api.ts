import type { Book, BookFormat, CatalogMatch } from './types'

const API_BASE = import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:8000'

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  })
  if (!response.ok) {
    const detail = await response.json().catch(() => null)
    throw new Error(detail?.detail ?? `Request failed (${response.status})`)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export const api = {
  books: () => request<Book[]>('/api/books'),
  book: (id: string) => request<Book>(`/api/books/${id}`),
  coverForColorUrl: (id: string) => `${API_BASE}/api/books/${encodeURIComponent(id)}/cover-for-color`,
  addBook: (title: string, format: BookFormat) =>
    request<Book>('/api/books', {
      method: 'POST',
      body: JSON.stringify({ title, format }),
    }),
  updateBook: (id: string, values: Partial<Book>) =>
    request<Book>(`/api/books/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(values),
    }),
  deleteBook: (id: string) => request<void>(`/api/books/${id}`, { method: 'DELETE' }),
  catalogSearch: (query: string) =>
    request<CatalogMatch[]>(`/api/catalog/search?q=${encodeURIComponent(query)}`),
  catalogDescription: (workId: string) =>
    request<{ synopsis: string | null; title: string | null }>(`/api/catalog/description?work_id=${encodeURIComponent(workId)}`),
  fillDescription: (id: string) =>
    request<Book>(`/api/books/${id}/fill-description`, { method: 'POST' }),
  suggestGenres: (id: string) =>
    request<Book>(`/api/books/${id}/suggest-genres`, { method: 'POST' }),
}
