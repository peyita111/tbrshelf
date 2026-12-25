import { useState } from 'react'
import { api } from './api'
import type { Book } from './types'

type Entry = { book: Book; image_base64: string | null }
type BackupFile = { app: 'TBR Shelf'; version: 1; exported_at: string; books: Entry[] }
type Removed = { id: string; title: string; deleted_at: string }

function base64FromBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read an uploaded cover.'))
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.readAsDataURL(blob)
  })
}

export default function Backup({ onChanged }: { onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [backup, setBackup] = useState<BackupFile | null>(null)
  const [baseline, setBaseline] = useState<Map<string, string>>(new Map())
  const [removed, setRemoved] = useState<Removed[] | null>(null)

  async function exportBackup() {
    setBusy(true); setStatus('Preparing your backup…')
    try {
      const books = await api.books()
      const entries: Entry[] = []
      for (const book of books) {
        let image_base64: string | null = null
        if (book.cover_url?.startsWith('/api/books/')) {
          const response = await fetch(api.coverUrl(book.cover_url))
          if (!response.ok) throw new Error(`Could not include the uploaded cover for “${book.title}”. Try again before relying on this backup.`)
          image_base64 = await base64FromBlob(await response.blob())
        }
        entries.push({ book, image_base64 })
        setStatus(`Preparing backup: ${entries.length} of ${books.length} books…`)
      }
      const data: BackupFile = { app: 'TBR Shelf', version: 1, exported_at: new Date().toISOString(), books: entries }
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url; link.download = `tbr-shelf-backup-${new Date().toISOString().slice(0, 10)}.json`; link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setStatus(`Backup downloaded with ${books.length} books and their uploaded covers. Keep this file somewhere safe.`)
    } catch (error) { setStatus(error instanceof Error ? error.message : 'The backup could not be downloaded.') }
    finally { setBusy(false) }
  }

  async function inspectFile(file: File | undefined) {
    setBackup(null); setStatus('')
    if (!file) return
    try {
      const data = JSON.parse(await file.text()) as BackupFile
      if (data.app !== 'TBR Shelf' || data.version !== 1 || !Array.isArray(data.books) || data.books.some((entry) => !entry?.book?.id || !entry.book.title || !Array.isArray(entry.book.authors) || !Array.isArray(entry.book.genre_tags) || (entry.book.cover_url?.startsWith('/api/books/') && !entry.image_base64))) throw new Error('This is not a complete TBR Shelf backup.')
      if (new Set(data.books.map((entry) => entry.book.id)).size !== data.books.length) throw new Error('This backup contains duplicate book IDs and cannot be restored.')
      setBaseline(new Map((await api.books()).map((book) => [book.id, book.updated_at])))
      setBackup(data)
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not read this backup.') }
  }

  async function restoreBackup() {
    if (!backup) return
    setBusy(true); setStatus('Checking your current shelf…')
    try {
      const failures: string[] = []
      let completed = 0
      for (const entry of backup.books) {
        try { await api.restoreBook(entry.book, baseline.get(entry.book.id) ?? null, entry.image_base64 ?? null); completed++ }
        catch (error) { failures.push(`${entry.book.title}: ${error instanceof Error ? error.message : 'Could not restore'}`) }
        setStatus(`Restoring: ${completed + failures.length} of ${backup.books.length} books checked…`)
      }
      setStatus(failures.length ? `Restored ${completed} books. ${failures.length} could not be restored: ${failures.join('; ')}` : `Restored ${completed} books. Other books on your shelf were kept.`)
      setBackup(null); onChanged()
    } catch (error) { setStatus(error instanceof Error ? error.message : 'The restore could not be started.') }
    finally { setBusy(false) }
  }

  async function loadRemoved() {
    try { setRemoved(await api.trash()) } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not load removed books.') }
  }
  async function recover(id: string) {
    setBusy(true)
    try { const book = await api.restoreDeletedBook(id); setStatus(`“${book.title}” was restored.`); await loadRemoved(); onChanged() }
    catch (error) { setStatus(error instanceof Error ? error.message : 'The book could not be restored.') }
    finally { setBusy(false) }
  }

  return <section className="backup-section" aria-label="Backup and removed books"><details onToggle={(event) => { if (event.currentTarget.open) void loadRemoved() }}>
    <summary>Backup &amp; removed books</summary>
    <p>Save a copy of your shelf, including uploaded covers. Keep the file outside this website.</p>
    <div className="backup-actions"><button type="button" className="primary-button" onClick={() => void exportBackup()} disabled={busy}>Download backup</button><label className="backup-file">Choose backup to restore<input type="file" accept="application/json,.json" disabled={busy} onChange={(event) => { void inspectFile(event.target.files?.[0]); event.target.value = '' }} /></label></div>
    {backup && <div className="backup-preview"><p>This backup contains {backup.books.length} books, saved {new Date(backup.exported_at).toLocaleDateString()}. Restoring will replace {backup.books.filter((entry) => baseline.has(entry.book.id)).length} matching books with their saved versions and add {backup.books.filter((entry) => !baseline.has(entry.book.id)).length} missing books. Books absent from the file will remain. Books changed after this preview will be skipped.</p><button type="button" className="primary-button" onClick={() => void restoreBackup()} disabled={busy}>Restore these books</button><button type="button" className="text-button" onClick={() => setBackup(null)} disabled={busy}>Cancel</button></div>}
    <p role="status">{status}</p>
    {removed && <div className="removed-books"><p className="section-label">RECENTLY REMOVED</p>{removed.length ? removed.map((book) => <div key={book.id}><span>{book.title}</span><button type="button" className="text-button" onClick={() => void recover(book.id)} disabled={busy}>Restore</button></div>) : <p>No removed books.</p>}</div>}
  </details></section>
}
