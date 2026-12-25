import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { api, ApiError } from './api'
import { supabase } from './auth'
import BookShelf3D from './BookShelf3D'
import CoverColorPicker from './CoverColorPicker'
import CoverPicker from './CoverPicker'
import { groupBooksByLanguage, languageGroup, languageOptions } from './bookLanguages'
import type { LanguageGroup } from './bookLanguages'
import { matchesShelfSearch } from './bookSearch'
import { isbnVariants, looksLikeIsbn } from './isbn'
import { booksForMood, booksWithoutMoods, moodsForBooks } from './moods'
import { chooseRandomBook } from './recommendation'
import { shelfWrites } from './shelfSync'
import type { Book, BookFormat, BookLanguage, BookStatus, CatalogMatch } from './types'

type ShelfFilter = BookFormat | 'all'

const formats: { id: BookFormat; label: string }[] = [
  { id: 'physical', label: 'Physical' },
  { id: 'epub', label: 'ePub' },
  { id: 'audiobook', label: 'Audiobook' },
  { id: 'undecided', label: 'Undecided' },
]

const filters: { id: ShelfFilter; label: string }[] = [{ id: 'all', label: 'All' }, ...formats]

function displayYear(value: string | null) {
  if (!value) return 'Not listed'
  return value.match(/\d{4}/)?.[0] ?? value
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

function googleCoverPage(coverUrl: string | null) {
  if (!coverUrl) return null
  try {
    const url = new URL(coverUrl)
    const id = url.searchParams.get('id')
    return url.hostname === 'books.google.com' && id ? `https://books.google.com/books?${new URLSearchParams({ id })}` : null
  } catch { return null }
}

export default function App() {
  const [books, setBooks] = useState<Book[]>([])
  const [catalogTitles, setCatalogTitles] = useState<Record<string, string>>({})
  const [activeFormat, setActiveFormat] = useState<ShelfFilter>('all')
  const [activeLanguage, setActiveLanguage] = useState<LanguageGroup | 'all'>('all')
  const [addFormat, setAddFormat] = useState<BookFormat>('physical')
  const [showRead, setShowRead] = useState(false)
  const [viewMode, setViewMode] = useState<'shelf' | 'list'>('shelf')
  const [shelfQuery, setShelfQuery] = useState('')
  const [sortBy, setSortBy] = useState<'recent' | 'title' | 'author' | 'year'>('recent')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [recommendationId, setRecommendationId] = useState<string | null>(null)
  const [brokenRecommendationCover, setBrokenRecommendationCover] = useState<string | null>(null)
  const [selectedMood, setSelectedMood] = useState<string | null>(null)
  const [selectedMoodTheme, setSelectedMoodTheme] = useState<string | null>(null)
  const [showUnthemed, setShowUnthemed] = useState(false)
  const [brokenMoodCovers, setBrokenMoodCovers] = useState<Set<string>>(() => new Set())
  const [title, setTitle] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [movingFormat, setMovingFormat] = useState(false)
  const [moveFormatError, setMoveFormatError] = useState('')
  const [error, setError] = useState('')
  const [canEdit, setCanEdit] = useState(false)
  const [authRequired, setAuthRequired] = useState(false)
  const [signedIn, setSignedIn] = useState(false)
  const [showSignIn, setShowSignIn] = useState(false)
  const [signInEmail, setSignInEmail] = useState('')
  const [signInPassword, setSignInPassword] = useState('')
  const [signInError, setSignInError] = useState('')
  const [signingIn, setSigningIn] = useState(false)
  const [matches, setMatches] = useState<CatalogMatch[]>([])
  const [searching, setSearching] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const [editing, setEditing] = useState(false)
  const [showCoverPicker, setShowCoverPicker] = useState(false)
  const [editingOriginal, setEditingOriginal] = useState<Book | null>(null)
  const [formError, setFormError] = useState('')
  const [editTitle, setEditTitle] = useState('')
  const [editAuthor, setEditAuthor] = useState('')
  const [editYear, setEditYear] = useState('')
  const [editPages, setEditPages] = useState('')
  const [editRuntime, setEditRuntime] = useState('')
  const [editSynopsis, setEditSynopsis] = useState('')
  const [editGenres, setEditGenres] = useState('')
  const [editSpineColor, setEditSpineColor] = useState<string | null>(null)
  const [editSpineOnly, setEditSpineOnly] = useState(false)
  const [editFormat, setEditFormat] = useState<BookFormat>('physical')
  const [editLanguage, setEditLanguage] = useState<LanguageGroup>('unknown')
  const [descriptionLookingId, setDescriptionLookingId] = useState<string | null>(null)
  const [languageLookupError, setLanguageLookupError] = useState('')
  const [languageReady, setLanguageReady] = useState(false)
  const [languageQueueVersion, setLanguageQueueVersion] = useState(0)
  const [savingLanguages, setSavingLanguages] = useState<Set<string>>(() => new Set())
  const attemptedDescriptions = useRef(new Set<string>())
  const activeDescriptionLookups = useRef(new Set<string>())
  const startedEnrichments = useRef(new Set<string>())
  const attemptedLanguages = useRef(new Set<string>())
  const languageRequestInFlight = useRef(false)
  const requestedCatalogTitles = useRef(new Set<string>())
  const editingRef = useRef(false)
  const refreshShelfRef = useRef<() => void>(() => {})
  const shelfRef = useRef<HTMLElement>(null)
  const detailsRef = useRef<HTMLElement>(null)
  const coverPickerRef = useRef<HTMLDivElement>(null)
  const moreActionsRef = useRef<HTMLDetailsElement>(null)
  const sortMenuRef = useRef<HTMLDetailsElement>(null)
  const recommendationRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => { editingRef.current = editing }, [editing])

  function mergeBook(updated: Book) {
    setBooks((current) => current.map((book) =>
      book.id === updated.id && updated.updated_at >= book.updated_at ? updated : book,
    ))
  }

  useEffect(() => {
    let cancelled = false
    let inFlight = false
    const refresh = async () => {
      const snapshot = shelfWrites.snapshot()
      if (inFlight || snapshot === null || editingRef.current) return
      inFlight = true
      try {
        const latest = await api.books()
        if (!cancelled) {
          setBooks((current) => shelfWrites.isCurrent(snapshot) && !editingRef.current ? latest : current)
          setError((current) => current.startsWith('Could not reach your bookshelf:') ? '' : current)
        }
      } catch (reason) {
        if (!cancelled) {
          setError((current) => current || `Could not reach your bookshelf: ${reason instanceof Error ? reason.message : 'Please try again.'}`)
        }
      } finally {
        inFlight = false
        if (!cancelled) setLoading(false)
      }
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    refreshShelfRef.current = () => void refresh()
    void refresh()
    const timer = window.setInterval(refreshWhenVisible, 15000)
    window.addEventListener('focus', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      cancelled = true
      refreshShelfRef.current = () => {}
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshWhenVisible)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [])

  useEffect(() => {
    if (!editing) refreshShelfRef.current()
  }, [editing])

  useEffect(() => {
    const closeSortMenu = (event: PointerEvent) => {
      const menu = sortMenuRef.current
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false
    }
    document.addEventListener('pointerdown', closeSortMenu)
    return () => document.removeEventListener('pointerdown', closeSortMenu)
  }, [])

  useEffect(() => {
    let cancelled = false
    void api.health().then(({ features }) => {
      if (!cancelled) setLanguageReady(Boolean(features?.language_sorting))
    }).catch(() => { /* Keep language changes disabled until the API is ready. */ })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    const updateAccess = () => {
      void api.access().then((access) => {
        if (!cancelled) {
          setCanEdit(access.can_edit)
          setAuthRequired(access.auth_required)
        }
      }).catch(() => {
        if (!cancelled) setCanEdit(false)
      })
    }
    updateAccess()
    const subscription = supabase?.auth.onAuthStateChange((_event, session) => {
      if (cancelled) return
      setSignedIn(Boolean(session))
      if (!session) setCanEdit(false)
      // Supabase auth callbacks hold a lock; query the session after it returns.
      window.setTimeout(updateAccess, 0)
    }).data.subscription
    return () => { cancelled = true; subscription?.unsubscribe() }
  }, [])

  const pendingLookupIds = books.filter((book) => book.lookup_status === 'pending').map((book) => book.id).sort().join(',')
  useEffect(() => {
    if (!authRequired || !canEdit || !pendingLookupIds) return
    for (const id of pendingLookupIds.split(',')) {
      if (startedEnrichments.current.has(id)) continue
      startedEnrichments.current.add(id)
      void api.enrichBook(id).then(mergeBook).catch(() => {
        setError('The book was saved, but its details could not be fetched. Reload to try again.')
      })
    }
  }, [authRequired, canEdit, pendingLookupIds])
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

  useEffect(() => {
    if (!languageReady || !canEdit || editing || selectedId || languageLookupError || languageRequestInFlight.current) return
    const next = books.find((book) => !book.language_checked_at && book.lookup_status !== 'pending' && !attemptedLanguages.current.has(book.id))
    if (!next) return
    languageRequestInFlight.current = true
    attemptedLanguages.current.add(next.id)
    void api.detectLanguage(next.id).then(mergeBook).catch((reason) => {
      setLanguageLookupError(reason instanceof Error ? reason.message : 'Could not look up book languages right now.')
    }).finally(() => {
      // Keep catalog traffic gentle while the owner browses the shelf.
      window.setTimeout(() => {
        languageRequestInFlight.current = false
        setLanguageQueueVersion((version) => version + 1)
      }, 700)
    })
  }, [books, canEdit, editing, selectedId, languageReady, languageLookupError, languageQueueVersion])

  const visibleBooks = useMemo(() => {
    const matching = books.filter((book) =>
      (activeFormat === 'all' || book.format === activeFormat) &&
      (activeLanguage === 'all' || languageGroup(book.language) === activeLanguage) &&
      (showRead ? book.status === 'read' : book.status !== 'read') &&
      matchesShelfSearch(book, shelfQuery),
    )
    matching.sort((a, b) => {
      if (sortBy === 'title') return a.title.localeCompare(b.title)
      if (sortBy === 'author') return (a.authors[0] ?? '').localeCompare(b.authors[0] ?? '') || a.title.localeCompare(b.title)
      if (sortBy === 'year') return (b.published_date ?? '').localeCompare(a.published_date ?? '')
      return b.added_at.localeCompare(a.added_at)
    })
    return groupBooksByLanguage(matching).flatMap((group) => group.books)
  }, [books, activeFormat, activeLanguage, showRead, shelfQuery, sortBy])
  const visibleLanguageGroups = useMemo(() => groupBooksByLanguage(visibleBooks), [visibleBooks])
  const selectedBook = visibleBooks.find((book) => book.id === selectedId) ?? null
  const selectedIndex = selectedBook ? visibleBooks.findIndex((book) => book.id === selectedBook.id) : -1
  const recommendedBook = books.find((book) => book.id === recommendationId && book.status === 'to_read') ?? null
  const hasUnreadBooks = books.some((book) => book.status === 'to_read')
  const moods = useMemo(() => moodsForBooks(books), [books])
  const unthemedBooks = useMemo(() => booksWithoutMoods(books), [books])
  const activeMood = moods.find((mood) => mood.key === selectedMood) ?? null
  const activeTheme = activeMood?.themes.find((theme) => theme.key === selectedMoodTheme) ?? null
  const moodBooks = useMemo(() => showUnthemed ? booksWithoutMoods(books)
    : activeMood ? booksForMood(books, activeMood.key, activeTheme?.key ?? null) : [],
  [books, showUnthemed, activeMood?.key, activeTheme?.key])
  const openBookTitle = selectedBook && selectedBook.metadata_source === 'Open Library' && selectedBook.metadata_id && ['idle', 'found'].includes(selectedBook.lookup_status)
    ? matchingCatalogTitle(selectedBook.title, catalogTitles[selectedBook.metadata_id])
    : selectedBook?.title ?? ''
  const googleSourceLink = googleCoverPage(selectedBook?.cover_url ?? null) || (selectedBook && (selectedBook.metadata_source === 'Google Books' || selectedBook.synopsis_source === 'Google Books')
    ? `https://books.google.com/books?${new URLSearchParams(selectedBook.metadata_source === 'Google Books' && selectedBook.metadata_id ? { id: selectedBook.metadata_id } : { q: [selectedBook.title, ...selectedBook.authors].join(' ') })}` : null)

  useEffect(() => {
    if (selectedId && !selectedBook) { setSelectedId(null); setEditing(false); setMatches([]) }
  }, [selectedBook, selectedId])

  useEffect(() => {
    const book = selectedBook
    if (!canEdit || !book || book.synopsis || book.synopsis_manually_edited || !['idle', 'found', 'edited'].includes(book.lookup_status)) return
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
  }, [selectedBook, canEdit])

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
    setMoveFormatError('')
    setShowCoverPicker(false)
  }

  function closeBook() {
    setSelectedId(null)
    setMatches([])
    setEditing(false)
    setFormError('')
    setShowCoverPicker(false)
  }

  function closeCoverPicker() {
    setShowCoverPicker(false)
    window.requestAnimationFrame(() => detailsRef.current?.scrollTo({ top: 0, behavior: 'auto' }))
  }

  function openCoverPicker() {
    setShowCoverPicker(true)
    window.requestAnimationFrame(() => {
      const details = detailsRef.current
      const picker = coverPickerRef.current
      if (!details || !picker) return
      const top = details.scrollTop + picker.getBoundingClientRect().top - details.getBoundingClientRect().top
      details.scrollTo({ top: Math.max(0, top - 8), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    })
  }

  function chooseForMe() {
    const choice = chooseRandomBook(books, recommendationId)
    setRecommendationId(choice?.id ?? null)
    setBrokenRecommendationCover(null)
    if (choice) window.requestAnimationFrame(() => {
      recommendationRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' })
    })
  }

  function openDiscoveryBook(book: Book) {
    if (editing) return
    setShowRead(false)
    setActiveFormat('all')
    setActiveLanguage('all')
    setShelfQuery('')
    selectBook(book, false)
    window.requestAnimationFrame(() => {
      const target = detailsRef.current ?? shelfRef.current
      target?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center', inline: 'center' })
      target?.focus({ preventScroll: true })
    })
  }

  function chooseMood(key: string) {
    setSelectedMood((current) => current === key && !showUnthemed ? null : key)
    setSelectedMoodTheme(null)
    setShowUnthemed(false)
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
    if (event.target instanceof Element && event.target.classList.contains('shelf-row-viewport')) return
    if (event.key === 'ArrowRight') { event.preventDefault(); moveSelection(1) }
    if (event.key === 'ArrowLeft') { event.preventDefault(); moveSelection(-1) }
  }

  function changeFilter(filter: ShelfFilter) {
    setActiveFormat(filter)
    if (filter !== 'all') setAddFormat(filter)
    setSelectedId(null)
    setMatches([])
    setEditing(false)
    setShowCoverPicker(false)
  }

  async function signIn(event: FormEvent) {
    event.preventDefault()
    if (!supabase) {
      setSignInError('Owner sign-in is not configured yet.')
      return
    }
    setSigningIn(true)
    setSignInError('')
    const { error: authError } = await supabase.auth.signInWithPassword({ email: signInEmail.trim(), password: signInPassword })
    setSigningIn(false)
    if (authError) {
      setSignInError('Could not sign in. Check your email and password and try again.')
    } else {
      setSignInPassword('')
      setShowSignIn(false)
    }
  }

  async function signOut() {
    setCanEdit(false)
    setEditing(false)
    setMatches([])
    await supabase?.auth.signOut()
  }

  async function addBook(event: FormEvent) {
    event.preventDefault()
    const nextTitle = title.trim()
    if (!nextTitle || saving) return
    const requestedIsbns = isbnVariants(nextTitle)
    if (looksLikeIsbn(nextTitle) && !requestedIsbns.length) {
      setError('That ISBN looks invalid. Check the digits and try again.')
      return
    }
    setSaving(true)
    setError('')
    try {
      if (requestedIsbns.length || addFormat === 'undecided') {
        const features = (await api.health()).features
        if (requestedIsbns.length && !features?.isbn_search) throw new Error('ISBN search is still updating. Please refresh the page and try again shortly.')
        if (addFormat === 'undecided' && !features?.undecided_format) throw new Error('The Undecided shelf is still updating. Please refresh the page and try again shortly.')
      }
      const created = await api.addBook(nextTitle, addFormat)
      const createdIsbns = isbnVariants(created.isbn)
      const alreadySaved = books.some((book) => book.format === addFormat && (
        book.title.trim().toLocaleLowerCase() === created.title.trim().toLocaleLowerCase() ||
        isbnVariants(book.isbn).some((isbn) => createdIsbns.includes(isbn))
      ))
      setBooks((current) => [created, ...current])
      setSelectedId(null)
      setTitle('')
      setShowRead(false)
      setShelfQuery('')
      setActiveLanguage('all')
      setActiveFormat((current) => current === 'all' ? 'all' : addFormat)
      setEditing(false)
      setMatches([])
      if (alreadySaved) setError('A book with this title or ISBN is already in this format. Another copy was added.')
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
      const found = await api.catalogSearch(selectedBook.lookup_status === 'not_found' && selectedBook.isbn ? selectedBook.isbn : selectedBook.title)
      setMatches(found)
      if (!found.length) setError('No catalog matches found. You can add the details yourself.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Book lookup is unavailable right now.')
    } finally {
      setSearching(false)
    }
  }

  function startEditing(book: Book, focusSpine = false) {
    setShowCoverPicker(false)
    setEditingOriginal(book)
    setEditTitle(book.title)
    setEditAuthor(book.authors.join(', '))
    setEditYear(book.published_date ?? '')
    setEditPages(book.page_count?.toString() ?? '')
    setEditRuntime(book.runtime_minutes?.toString() ?? '')
    setEditSynopsis(book.synopsis ?? '')
    setEditGenres(book.genre_tags.join(', '))
    setEditSpineColor(book.spine_color ?? null)
    setEditFormat(book.format)
    setEditLanguage(languageGroup(book.language))
    setEditSpineOnly(focusSpine)
    setFormError('')
    setEditing(true)
    setMatches([])
    if (focusSpine) window.requestAnimationFrame(() => detailsRef.current?.scrollTo({ top: 0, behavior: 'auto' }))
  }

  async function saveDetails(event: FormEvent) {
    event.preventDefault()
    if (!selectedBook || !editingOriginal) return
    setFormError('')
    const updates: Partial<Book> = {}
    const nextTitle = editTitle.trim() || editingOriginal.title
    const nextAuthors = editAuthor.split(',').map((value) => value.trim()).filter(Boolean)
    const nextYear = editYear.trim() || null
    const nextPages = editPages ? Number(editPages) : null
    const nextRuntime = editRuntime ? Number(editRuntime) : null
    const nextSynopsis = editSynopsis.trim() || null
    const nextGenres = editGenres.split(',').map((value) => value.trim()).filter(Boolean).slice(0, 3)
    if (!editSpineOnly) {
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
      if (editLanguage !== languageGroup(editingOriginal.language)) updates.language = editLanguage === 'unknown' ? null : editLanguage as BookLanguage
    }
    if (editSpineColor !== (editingOriginal.spine_color ?? null)) updates.spine_color = editSpineColor
    if (!Object.keys(updates).length) { setEditing(false); return }
    try {
      const updated = await api.updateBook(selectedBook.id, updates, editingOriginal.updated_at)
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
        ...(match.query_matches_title_and_author || match.query_matches_isbn ? { title: match.title } : {}),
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
      }, selectedBook.updated_at)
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
    try { mergeBook(await api.updateBook(selectedBook.id, { status }, selectedBook.updated_at)) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Status could not be saved.') }
  }

  async function assignLanguage(book: Book, language: BookLanguage) {
    if (savingLanguages.has(book.id)) return
    setSavingLanguages((current) => new Set(current).add(book.id))
    try {
      mergeBook(await api.updateBook(book.id, { language }, book.updated_at))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The language could not be saved.')
    } finally {
      setSavingLanguages((current) => {
        const next = new Set(current)
        next.delete(book.id)
        return next
      })
    }
  }

  async function moveToFormat(format: BookFormat) {
    const book = selectedBook
    if (!book || book.format !== 'undecided' || format === 'undecided' || movingFormat) return
    setMovingFormat(true)
    setMoveFormatError('')
    try {
      let updated: Book
      try {
        updated = await api.updateBook(book.id, { format }, book.updated_at)
      } catch (reason) {
        if (!(reason instanceof ApiError) || reason.status !== 409) throw reason
        // A background lookup can update the book while the owner is choosing a format.
        const latest = await api.book(book.id)
        mergeBook(latest)
        if (latest.format !== 'undecided') {
          setError(`The format of “${book.title}” changed in another window. Check its current format before moving it again.`)
          return
        }
        updated = await api.updateBook(latest.id, { format }, latest.updated_at)
      }
      mergeBook(updated)
      const label = formats.find((item) => item.id === format)?.label ?? format
      setError(`Moved “${book.title}” to ${label}.`)
    } catch (reason) {
      setMoveFormatError(reason instanceof Error ? reason.message : 'The format could not be changed.')
    } finally {
      setMovingFormat(false)
    }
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
          {editing ? <form onSubmit={saveDetails} className={`edit-form${editSpineOnly ? ' edit-form--color' : ''}`}>
            {editSpineOnly ? <>
              <CoverColorPicker book={editingOriginal ?? selectedBook} value={editSpineColor} onChange={setEditSpineColor} compact actions={<div className="color-edit-actions"><button className="primary-button" type="submit">Save</button><button type="button" className="text-button" onClick={() => setEditing(false)}>Cancel</button></div>} />
              {formError && <p className="form-error" role="alert">{formError}</p>}
            </> : <>
              <div className="edit-heading"><div><p className="detail-script">make it yours</p><h2>Edit book details</h2></div><button type="button" className="close-edit" onClick={() => setEditing(false)}>Cancel edit ×</button></div>
              <div className="edit-grid">
                <label>Title<input value={editTitle} onChange={(event) => setEditTitle(event.target.value)} required /></label>
                <label>Author<input value={editAuthor} onChange={(event) => setEditAuthor(event.target.value)} placeholder="Separate authors with commas" /></label>
                <label>Format<select value={editFormat} onChange={(event) => setEditFormat(event.target.value as BookFormat)}>{formats.map((format) => <option key={format.id} value={format.id}>{format.label}</option>)}</select></label>
                <label>Language<select value={editLanguage} disabled={!languageReady} onChange={(event) => setEditLanguage(event.target.value as LanguageGroup)}>{languageOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
                <label>Published<input value={editYear} onChange={(event) => setEditYear(event.target.value)} placeholder="Year or full date" /></label>
                {editFormat === 'audiobook' ? <label>Runtime in minutes<input type="number" min="0" value={editRuntime} onChange={(event) => setEditRuntime(event.target.value)} /></label> : <label>Pages<input type="number" min="0" value={editPages} onChange={(event) => setEditPages(event.target.value)} /></label>}
                <label>Genres<input value={editGenres} onChange={(event) => setEditGenres(event.target.value)} placeholder="Horror, mystery, psychological" /></label>
                <label className="edit-wide">Synopsis<textarea rows={5} value={editSynopsis} onChange={(event) => setEditSynopsis(event.target.value)} /></label>
                <div className="edit-wide"><CoverColorPicker book={editingOriginal ?? selectedBook} value={editSpineColor} onChange={setEditSpineColor} /></div>
              </div>
              {formError && <p className="form-error" role="alert">{formError}</p>}
              <div className="edit-actions"><button className="primary-button" type="submit">Save changes</button><button type="button" className="text-button" onClick={() => setEditing(false)}>Cancel</button></div>
            </>}
          </form> : <>
            <div className="detail-heading">
              <div>
                <p className="detail-script">{selectedBook.status === 'read' ? 'a story finished' : selectedBook.status === 'reading' ? 'currently reading' : 'on your list'}</p>
                <h2>{capitalizeTitleWords(openBookTitle)}</h2>
                <p className="author-line">{selectedBook.authors.length ? `by ${selectedBook.authors.join(', ')}` : 'Author to be added'}</p>
                {googleSourceLink && <a className="cover-attribution" href={googleSourceLink} target="_blank" rel="noreferrer" aria-label="View this book on Google Books"><img src="https://books.google.com/googlebooks/images/poweredby.png" width="62" height="30" alt="Powered by Google" /></a>}
              </div>
              <div className="book-facts">
                <div><span>Published</span><strong>{displayYear(selectedBook.published_date)}</strong></div>
                {selectedBook.format !== 'audiobook' && <div><span>Length</span><strong>{selectedBook.page_count ? `${selectedBook.page_count} pages` : 'Not listed'}</strong></div>}
                <div><span>Format</span><strong>{formats.find((format) => format.id === selectedBook.format)?.label}</strong></div>
              </div>
            </div>
            {canEdit && showCoverPicker && <div ref={coverPickerRef}><CoverPicker key={selectedBook.id} book={selectedBook} onUpdated={mergeBook} onClose={closeCoverPicker} /></div>}
            {canEdit && selectedBook.format === 'undecided' && <div className="format-move">
              <label>Ready to choose a format?
                <select aria-label={`Move ${selectedBook.title} to a format`} value="" disabled={movingFormat} onChange={(event) => void moveToFormat(event.target.value as BookFormat)}>
                  <option value="" disabled>{movingFormat ? 'Moving…' : 'Move to…'}</option>
                  {formats.filter((format) => format.id !== 'undecided').map((format) => <option key={format.id} value={format.id}>{format.label}</option>)}
                </select>
              </label>
              {moveFormatError && <p className="form-error" role="alert">{moveFormatError}</p>}
            </div>}
            {selectedBook.lookup_status === 'pending' && <p className="lookup-note" role="status">Finding the cover and book details…</p>}
            {selectedBook.lookup_status === 'not_found' && <p className="lookup-note" role="status">No clear match found.{canEdit && ' You can search for a match or add details yourself.'}</p>}
            {selectedBook.lookup_status === 'unavailable' && <p className="lookup-note" role="status">Book details aren’t available right now.{canEdit && ' You can try the search below.'}</p>}
            {selectedBook.genre_tags.length > 0 && <div className="genre-list" aria-label="Genres">{selectedBook.genre_tags.slice(0, 3).map((genre, index) => <span key={`${genre}-${index}`}>{genre}</span>)}</div>}
            <div className="synopsis-block"><p className="section-label">ABOUT THE BOOK</p><p className="synopsis">{selectedBook.synopsis || (selectedBook.lookup_status === 'pending' || descriptionLookingId === selectedBook.id ? 'Looking for a synopsis…' : canEdit ? 'A description isn’t available yet. You can add one in Edit details.' : 'A description isn’t available yet.')}</p></div>
            {matches.length > 0 && <div className="match-list"><p className="section-label">CHOOSE A MATCH</p>{matches.map((match, index) => <button key={`${match.provider}-${match.provider_id}-${index}`} className="match-row" onClick={() => void applyMatch(match)} disabled={searching}>{match.cover_url && <img src={match.cover_url} alt="" />}<span><strong>{match.title}</strong><small>{match.authors.join(', ') || 'Author unknown'} · {displayYear(match.published_date)} · {match.provider}</small></span></button>)}</div>}
            {canEdit && <div className="detail-actions">
              <button className="primary-button" onClick={() => startEditing(selectedBook)} disabled={selectedBook.lookup_status === 'pending'}>Edit details</button>
              <button className="text-button" onClick={() => void findDetails()} disabled={searching || selectedBook.lookup_status === 'pending'}>{searching ? 'Searching…' : selectedBook.metadata_source ? 'Change match' : 'Find details'}</button>
              <details ref={moreActionsRef} className="more-actions"><summary>More</summary><div>
                <button aria-expanded={showCoverPicker} onClick={() => {
                  if (moreActionsRef.current) moreActionsRef.current.open = false
                  if (showCoverPicker) closeCoverPicker()
                  else openCoverPicker()
                }}>{selectedBook.cover_url ? 'Change cover' : 'Add a cover'}</button>
                <button onClick={() => startEditing(selectedBook, true)} disabled={selectedBook.lookup_status === 'pending'}>Spine color</button>
                <button onClick={() => void changeStatus(selectedBook.status === 'read' ? 'to_read' : 'read')}>{selectedBook.status === 'read' ? 'Move to TBR' : 'Mark as read'}</button>
                <button onClick={() => void suggestGenres()} disabled={suggesting}>{suggesting ? 'Suggesting…' : 'Suggest genres'}</button>
                <button className="delete-button" onClick={() => void removeBook()}>Remove book</button>
              </div></details>
            </div>}
          </>}
        </article>
  ) : null

  return (
    <main className="app-shell" id="top">
      <header className="site-header">
        <a href="#top" className="brand-mark" aria-label="TBR Shelf home">tbr shelf<span>✳</span></a>
        <span className="header-caption">A HOME FOR THE STORIES AHEAD</span>
        <div className="header-actions"><button className="archive-button" onClick={() => { setShowRead((value) => !value); closeBook() }}>
          {showRead ? 'Back to shelf' : `Read shelf ${books.filter((book) => book.status === 'read').length}`}
        </button>{authRequired && <button className="owner-button" onClick={() => signedIn ? void signOut() : setShowSignIn((current) => !current)}>{signedIn ? 'Sign out' : 'Owner sign in'}</button>}</div>
      </header>

      {showSignIn && <form className="owner-sign-in" onSubmit={signIn} aria-label="Owner sign in">
        <p>Sign in to edit your shelf</p>
        <label>Email<input type="email" value={signInEmail} onChange={(event) => setSignInEmail(event.target.value)} autoComplete="username" required /></label>
        <label>Password<input type="password" value={signInPassword} onChange={(event) => setSignInPassword(event.target.value)} autoComplete="current-password" required /></label>
        {signInError && <p role="alert">{signInError}</p>}
        <div><button className="primary-button" disabled={signingIn}>{signingIn ? 'Signing in…' : 'Sign in'}</button><button type="button" className="text-button" onClick={() => setShowSignIn(false)}>Cancel</button></div>
      </form>}

      <section className="hero" aria-labelledby="page-title">
        <p className="hero-label">{showRead ? 'A LITTLE COLLECTION OF FINISHED STORIES' : 'A PERSONAL COLLECTION OF STORIES TO COME'}</p>
        <h1 id="page-title">{showRead ? 'Read Shelf' : 'TBR Shelf'}</h1>
        <p className="hero-script">{showRead ? 'stories that stayed with you' : 'for the books you can’t wait to read'}</p>
        {canEdit && <form onSubmit={addBook} className="quick-add">
          <span aria-hidden="true" className="add-plus">+</span>
          <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Title, author, ISBN" aria-label="Book title, author and ISBN to add" maxLength={300} />
          <select value={addFormat} onChange={(event) => setAddFormat(event.target.value as BookFormat)} aria-label="Format for the new book">
            {formats.map((format) => <option key={format.id} value={format.id}>{format.label}</option>)}
          </select>
          <button type="submit" disabled={!title.trim() || saving}>{saving ? 'Adding…' : 'Add'}</button>
        </form>}
      </section>

      <section className="library" aria-label={showRead ? 'Read books' : 'To be read books'}>
        <div className="format-filter" role="group" aria-label="Filter books by format">
          {filters.map((filter) => <button key={filter.id} type="button" className={activeFormat === filter.id ? 'active' : ''} aria-pressed={activeFormat === filter.id} onClick={() => changeFilter(filter.id)}>{filter.label}</button>)}
        </div>
        <div className="shelf-tools">
          <label className="shelf-search"><span aria-hidden="true">⌕</span><input value={shelfQuery} onChange={(event) => setShelfQuery(event.target.value)} placeholder="Search your shelf" aria-label="Search books on this shelf by title, author or ISBN" /></label>
          <div className="shelf-tools-right">
            <details ref={sortMenuRef} className="sort-menu" onKeyDown={(event) => {
              if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() }
            }}>
              <summary>Sort <span>{({ recent: 'Recently added', title: 'Title', author: 'Author', year: 'Publication year' })[sortBy]}{activeLanguage !== 'all' ? ` · ${languageOptions.find((option) => option.id === activeLanguage)?.label}` : ''}</span></summary>
              <div className="sort-menu-panel">
                <label>Sort by <select aria-label="Sort books within each language" value={sortBy} onChange={(event) => setSortBy(event.target.value as typeof sortBy)}><option value="recent">Recently added</option><option value="title">Title</option><option value="author">Author</option><option value="year">Publication year</option></select></label>
                <label>Language <select aria-label="Filter books by language" value={activeLanguage} onChange={(event) => { setActiveLanguage(event.target.value as LanguageGroup | 'all'); closeBook() }}><option value="all">All languages</option>{languageOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
              </div>
            </details>
            <div className="view-toggle" role="group" aria-label="Shelf view"><button className={viewMode === 'shelf' ? 'selected' : ''} aria-pressed={viewMode === 'shelf'} onClick={() => setViewMode('shelf')}>Shelf</button><button className={viewMode === 'list' ? 'selected' : ''} aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}>List</button></div>
          </div>
        </div>
        {error && <p className="status-message" role="status">{error}<button onClick={() => setError('')} aria-label="Dismiss message">×</button></p>}
        {canEdit && languageLookupError && <p className="language-status" role="status">{languageLookupError} <button type="button" onClick={() => { attemptedLanguages.current.clear(); setLanguageLookupError(''); setLanguageQueueVersion((version) => version + 1) }}>Try again</button></p>}
        {languageReady && canEdit && !languageLookupError && !selectedId && books.some((book) => !book.language_checked_at && book.lookup_status !== 'pending' && !attemptedLanguages.current.has(book.id)) && <p className="language-status" role="status">Finding languages for your books…</p>}

        <section ref={shelfRef} className="shelf-stage" tabIndex={0} onKeyDown={handleShelfKey} aria-label="Bookshelf. Use left and right arrow keys to browse.">
          {loading ? <div className="empty-shelf"><p>Gathering your books…</p></div> : visibleBooks.length ? (
            visibleLanguageGroups.map((group) => <section key={group.id} className="language-section" aria-labelledby={`language-${group.id}`}>
              <h2 id={`language-${group.id}`} className="language-heading">{group.label}</h2>
              {group.id === 'unknown' && canEdit && <details className="language-organizer">
                <summary>Set languages for these books</summary>
                <p>Choose a language to move each book onto its shelf.</p>
                <div className="language-organizer-list">{group.books.map((book) => <label key={book.id}>
                  <span>{book.title}</span>
                  <select aria-label={`Set language for ${book.title}`} value="" disabled={!languageReady || editing || savingLanguages.has(book.id)} onChange={(event) => void assignLanguage(book, event.target.value as BookLanguage)}>
                    <option value="" disabled>{savingLanguages.has(book.id) ? 'Saving…' : 'Choose language'}</option>
                    {languageOptions.filter((option) => option.id !== 'unknown').map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </select>
                </label>)}</div>
              </details>}
              {viewMode === 'shelf' ? <BookShelf3D books={group.books} selectedId={selectedBook?.id ?? null} details={bookDetails} onSelect={selectBook} /> :
                <div className="book-list-view">{group.books.map((book) => <button key={book.id} className={selectedBook?.id === book.id ? 'book-list-row selected' : 'book-list-row'} onClick={() => selectBook(book)}><span>{book.title}</span><small>{book.authors.join(', ') || 'Author to be added'}</small><small>{displayYear(book.published_date)}</small></button>)}</div>}
            </section>)
          ) : <div className="empty-shelf"><span>✳</span><p>{shelfQuery ? 'No books match that search.' : activeLanguage !== 'all' ? 'No books in this language yet.' : activeFormat === 'undecided' ? 'No undecided books here yet.' : showRead ? 'Finished books will find a home here.' : 'Your next read belongs here.'}</p><small>{shelfQuery ? 'Try another title or author.' : activeLanguage !== 'all' ? 'Try another language or format.' : activeFormat === 'undecided' ? (canEdit ? 'Choose Undecided when adding a book, or change its format in Edit details.' : 'Books without a chosen format will appear here.') : canEdit ? 'Add a title above to begin.' : ''}</small></div>}
        </section>

        {visibleBooks.length > 0 && <div className="shelf-nav"><button onClick={() => moveSelection(-1)} disabled={selectedIndex === 0} aria-label="Previous book">Previous</button><span>{selectedIndex < 0 ? 'CHOOSE A BOOK' : <>{String(selectedIndex + 1).padStart(2, '0')} <i>/</i> {String(visibleBooks.length).padStart(2, '0')}</>}</span><button onClick={() => moveSelection(1)} disabled={selectedIndex === visibleBooks.length - 1} aria-label="Next book">Next</button></div>}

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
                ? <img src={api.coverUrl(recommendedBook.cover_url)} alt="" onError={() => setBrokenRecommendationCover(recommendedBook.cover_url)} />
                : <span aria-hidden="true">✳</span>}
            </div>
            <div className="recommendation-copy">
              <p className="section-label">YOUR NEXT READ</p>
              <h3>{capitalizeTitleWords(recommendedBook.title)}</h3>
              <p className="recommendation-author">{recommendedBook.authors.length ? `by ${recommendedBook.authors.join(', ')}` : 'Author to be added'}</p>
              <p className="recommendation-format">{formats.find((format) => format.id === recommendedBook.format)?.label}</p>
              <button className="recommendation-open" type="button" onClick={() => openDiscoveryBook(recommendedBook)} disabled={editing}>Open on shelf</button>
              {editing && <p className="choose-empty">Save or cancel your edits before opening this book.</p>}
            </div>
          </div>}
        </div>
      </section>}
      {!showRead && <section className="mood-section" aria-labelledby="mood-heading">
        <p className="section-label">FIND A STORY FOR RIGHT NOW</p>
        <h2 id="mood-heading">What are you in the mood for?</h2>
        <p className="mood-note">Pick a category to explore themes and books on your TBR.</p>
        {moods.length > 0 && <div className="mood-categories" role="group" aria-label="Choose a category">
          {moods.map((mood) => <button type="button" key={mood.key} className={activeMood?.key === mood.key && !showUnthemed ? 'active' : ''}
            aria-pressed={activeMood?.key === mood.key && !showUnthemed} onClick={() => chooseMood(mood.key)}>{mood.label}<span>{mood.count}</span></button>)}
        </div>}
        {!loading && !moods.length && <p className="choose-empty">Add genres to your unread books to explore them by mood.</p>}
        {unthemedBooks.length > 0 && <div className="mood-actions"><button type="button" className="text-button" aria-pressed={showUnthemed} onClick={() => {
          setSelectedMood(null); setSelectedMoodTheme(null); setShowUnthemed((current) => !current)
        }}>{showUnthemed ? 'Hide books without themes' : `Books without themes (${unthemedBooks.length})`}</button></div>}
        {activeMood && !showUnthemed && <div className="mood-explore">
          <p className="mood-subheading">Explore {activeMood.label}</p>
          <div className="mood-themes" role="group" aria-label={`Themes in ${activeMood.label}`}>
            <button type="button" className={!activeTheme ? 'active' : ''} aria-pressed={!activeTheme} onClick={() => setSelectedMoodTheme(null)}>All <span>{activeMood.count}</span></button>
            {activeMood.themes.map((theme) => <button type="button" key={theme.key} className={activeTheme?.key === theme.key ? 'active' : ''}
              aria-pressed={activeTheme?.key === theme.key} onClick={() => setSelectedMoodTheme(theme.key)}>{theme.label}<span>{theme.count}</span></button>)}
          </div>
        </div>}
        <div className="mood-results" aria-live="polite">
          {(activeMood || showUnthemed) && <>
            <p className="mood-result-count">{showUnthemed ? `These books don’t have a clear theme yet.${canEdit ? ' Add a genre such as Horror or Romance in Edit details to include them.' : ''}`
              : `${moodBooks.length} ${moodBooks.length === 1 ? 'book' : 'books'}${activeTheme ? ` · ${activeTheme.label}` : ''}`}</p>
            {editing && <p className="choose-empty">Save or cancel your edits before opening a book.</p>}
            {moodBooks.length > 0 && <div className="mood-book-grid">{moodBooks.map((book) => <button type="button" className="mood-book" key={book.id} onClick={() => openDiscoveryBook(book)} disabled={editing}>
              <span className="mood-book-cover">{book.cover_url && !brokenMoodCovers.has(book.cover_url) ? <img src={api.coverUrl(book.cover_url)} alt="" onError={() => setBrokenMoodCovers((current) => new Set(current).add(book.cover_url!))} /> : <span aria-hidden="true">✳</span>}</span>
              <span className="mood-book-copy"><strong>{capitalizeTitleWords(book.title)}</strong><small>{book.authors.join(', ') || 'Author to be added'}</small></span>
            </button>)}</div>}
          </>}
        </div>
      </section>}
      <footer className="page-footer"><span>✳</span> a little shelf, just for you <span>✳</span></footer>
    </main>
  )
}
