import type { Book } from './types'

type MoodBook = Pick<Book, 'id' | 'status' | 'genre_tags'> & Partial<Pick<Book, 'title'>>
type ThemeDefinition = { key: string; label: string; aliases: string[] }
type MoodDefinition = { key: string; label: string; themes: ThemeDefinition[] }
type ThemeMatch = { mood: string; theme: string }

export type ShelfTheme = { key: string; label: string; count: number }
export type ShelfMood = { key: string; label: string; count: number; themes: ShelfTheme[] }

/** Only curated, understandable themes appear; catalog codes are never displayed. */
const moodDefinitions: MoodDefinition[] = [
  { key: 'fiction', label: 'Fiction & literature', themes: [
    { key: 'general', label: 'General fiction', aliases: ['fiction', 'general fiction', 'form:novel', 'novel', 'novela', 'ficcion', 'ficción', 'fiction francaise', 'french fiction', 'guatemalan fiction', 'novela argentina', 'scotland, fiction'] },
    { key: 'literary', label: 'Literary fiction', aliases: ['literary fiction', 'literary', 'ficcion literaria', 'roman litteraire', 'fiction litteraire'] },
    { key: 'literature', label: 'Literature', aliases: ['american literature', 'english literature', 'literature', 'literatura', 'litterature', 'litterature francaise'] },
    { key: 'contemporary', label: 'Contemporary fiction', aliases: ['contemporary', 'contemporary fiction', 'ficcion contemporanea', 'novela contemporanea', 'literatura contemporanea', 'fiction contemporaine', 'roman contemporain'] },
    { key: 'historical', label: 'Historical fiction', aliases: ['historical fiction', 'historical novel', 'ficcion historica', 'novela historica', 'roman historique', 'fiction historique'] },
    { key: 'short-stories', label: 'Short stories', aliases: ['fiction, short stories (single author)', 'short stories', 'short story', 'cuentos', 'cuentos cortos', 'nouvelles', 'recits courts'] },
    { key: 'children', label: "Children's fiction", aliases: ["children's fiction", 'children fiction', 'childrens fiction', 'juvenile fiction', 'ficcion infantil', 'literatura infantil', 'litterature jeunesse'] },
    { key: 'young-adult', label: 'Young adult fiction', aliases: ['young adult', 'young adult fiction', 'ya fiction', 'ficcion juvenil', 'novela juvenil', 'jeunes adultes'] },
  ] },
  { key: 'fantasy', label: 'Fantasy & folklore', themes: [
    { key: 'fantasy', label: 'Fantasy', aliases: ['fantasy', 'fantasy fiction', 'genre:fantasy', 'fantasia', 'ficcion fantastica', 'fantastique', 'fantasy literature'] },
    { key: 'epic', label: 'Epic fantasy', aliases: ['epic fantasy', 'high fantasy', 'the farseer trilogy', 'the realm of the elderlings', 'fantasia epica', 'fantasy epique'] },
    { key: 'romantasy', label: 'Romantasy', aliases: ['romantasy', 'romantic fantasy', 'fantasy romance', 'fantasia romantica'] },
    { key: 'mythology', label: 'Mythology & folklore', aliases: ['mythology', 'myths', 'folklore', 'mitologia', 'mitos', 'mythologie', 'contes populaires'] },
    { key: 'vampires', label: 'Vampires', aliases: ['vampire', 'vampires', 'vampiro', 'vampiros'] },
    { key: 'magic', label: 'Magic & witches', aliases: ['magic', 'witches', 'witchcraft', 'magia', 'brujas', 'brujeria', 'magie', 'sorcieres', 'sorcellerie'] },
    { key: 'fairies', label: 'Fairies', aliases: ['fairies', 'faeries', 'fae', 'hadas', 'fees'] },
  ] },
  { key: 'horror', label: 'Horror & the supernatural', themes: [
    { key: 'horror', label: 'Horror', aliases: ['horror', 'horror fiction', 'terror', 'ficcion de terror', 'horreur', "roman d'horreur"] },
    { key: 'gothic', label: 'Gothic stories', aliases: ['gothic', 'gothic fiction', 'gothic horror', 'gotico', 'ficcion gotica', 'gothique', 'roman gothique'] },
    { key: 'ghosts', label: 'Ghost stories', aliases: ['ghosts', 'ghost stories', 'fantasmas', 'histoires de fantomes'] },
    { key: 'vampires', label: 'Vampires', aliases: ['vampire', 'vampires', 'vampiro', 'vampiros'] },
    { key: 'supernatural', label: 'Supernatural stories', aliases: ['supernatural', 'supernatural fiction', 'sobrenatural', 'surnaturel'] },
  ] },
  { key: 'mystery', label: 'Mystery & crime', themes: [
    { key: 'mystery', label: 'Mysteries', aliases: ['mystery', 'mysteries', 'mystery fiction', 'crime fiction', 'misterio', 'misterios', 'roman policier', 'romans policiers', 'mystere'] },
    { key: 'murder', label: 'Assassins & murder', aliases: ['assassins', 'assassin', 'assassination', 'murder', 'murder mystery', 'asesinato', 'asesinatos', 'asesinos', 'homicidio', 'assassinat', 'meurtre', 'meurtres'] },
    { key: 'investigation', label: 'Investigations', aliases: ['investigation', 'investigations', 'detective', 'detectives', 'detective fiction', 'investigacion', 'investigaciones', 'enquete', 'enquetes'] },
    { key: 'thriller', label: 'Thrillers & suspense', aliases: ['thriller', 'thrillers', 'suspense', 'fiction, thrillers, suspense', 'suspenso', 'thriller fiction'] },
    { key: 'psychological', label: 'Psychological suspense', aliases: ['psychological thriller', 'psychological suspense', 'thriller psicologico', 'suspenso psicologico', 'thriller psychologique'] },
  ] },
  { key: 'romance', label: 'Romance', themes: [
    { key: 'romance', label: 'Romance', aliases: ['romance', 'romance fiction', 'romantica', 'novela romantica', 'roman sentimental', 'romance contemporaine'] },
    { key: 'romantasy', label: 'Romantasy', aliases: ['romantasy', 'romantic fantasy', 'fantasy romance', 'fantasia romantica'] },
  ] },
  { key: 'life', label: 'Life & relationships', themes: [
    { key: 'family', label: 'Family & friendship', aliases: ['family & friendship', 'family', 'friendship', 'male friendship', 'mothers', 'familia', 'amistad', 'madres', 'famille', 'amitie', 'meres'] },
    { key: 'marriage', label: 'Marriage & relationships', aliases: ['married people, fiction', 'marriage', 'relationships', 'matrimonio', 'relaciones', 'mariage', 'relations'] },
    { key: 'grief', label: 'Grief & loss', aliases: ['death', 'widowers', 'grief', 'loss', 'muerte', 'duelo', 'mort', 'deuil'] },
    { key: 'lgbtq', label: 'LGBTQ+ stories', aliases: ['queer literature', 'sapphic fiction', 'lgbtq fiction', 'lgbtq', 'queer fiction', 'ficcion lesbica', 'literatura queer', 'litterature queer'] },
    { key: 'campus', label: 'Campus life', aliases: ['college students', 'campus life', 'university students', 'estudiantes universitarios', 'etudiants'] },
    { key: 'arts', label: 'Arts & performance', aliases: ['actors', 'acting', 'theater', 'theatre', 'performing arts', 'actores', 'teatro', 'acteurs'] },
    { key: 'books', label: 'Books & reading', aliases: ['booksellers and bookselling', 'booksellers', 'bookshops', 'books and reading', 'librerias', 'libros y lectura', 'librairies'] },
  ] },
  { key: 'history', label: 'History & biography', themes: [
    { key: 'history', label: 'History', aliases: ['history', 'world history', 'historia', 'historia mundial', 'histoire', 'histoire mondiale'] },
    { key: 'biography', label: 'Biography & memoir', aliases: ['biography', 'autobiography', 'memoir', 'memoirs', 'biografia', 'autobiografia', 'memorias', 'biographie', 'autobiographie', 'memoires'] },
    { key: 'industry', label: 'Industry & society', aliases: ['industrial revolution', 'revolucion industrial', 'revolution industrielle'] },
  ] },
  { key: 'society', label: 'Society & ideas', themes: [
    { key: 'nonfiction', label: 'Nonfiction', aliases: ['nonfiction', 'non fiction', 'no ficcion', 'no ficcion literaria', 'documentaire'] },
    { key: 'psychology', label: 'Psychology', aliases: ['psychology', 'psicologia', 'psychologie'] },
    { key: 'feminism', label: 'Feminism', aliases: ['feminism', 'feminismo', 'feminisme'] },
    { key: 'language', label: 'Language & communication', aliases: ['sociolinguistics', 'communication', 'linguistics', 'language', 'sociolinguistica', 'comunicacion', 'linguistica', 'sociolinguistique', 'langage'] },
    { key: 'economics', label: 'Economics & trade', aliases: ['banana trade', 'economic conditions', 'economics', 'trade', 'economia', 'comercio', 'economie', 'commerce'] },
    { key: 'work', label: 'Work & business', aliases: ['business', 'management', 'collective bargaining', 'labor', 'work', 'negocios', 'trabajo', 'gestion', 'travail'] },
  ] },
  { key: 'science-fiction', label: 'Science fiction', themes: [
    { key: 'science-fiction', label: 'Science fiction', aliases: ['science fiction', 'sci fi', 'scifi', 'ciencia ficcion', 'science-fiction'] },
    { key: 'dystopia', label: 'Dystopias', aliases: ['dystopian', 'dystopia', 'dystopian fiction', 'distopia', 'dystopie'] },
    { key: 'space', label: 'Space & exploration', aliases: ['space opera', 'space exploration', 'exploracion espacial', 'exploration spatiale'] },
  ] },
]

export function themeKey(value: string) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ')
}

const matchesByAlias = new Map<string, ThemeMatch[]>()
for (const mood of moodDefinitions) for (const theme of mood.themes) for (const alias of theme.aliases) {
  const key = themeKey(alias)
  const matches = matchesByAlias.get(key) ?? []
  if (!matches.some((match) => match.mood === mood.key && match.theme === theme.key)) matches.push({ mood: mood.key, theme: theme.key })
  matchesByAlias.set(key, matches)
}

/** Show understandable English labels without changing the saved catalog data. */
export function displayBookTags(tags: readonly string[]): string[] {
  const result: string[] = []
  for (const tag of tags) {
    const normalized = themeKey(tag)
    if (!normalized || normalized === 'romance literature' || /^(nyt|oclc|lccn|isbn|award|bestseller|new york times)\b/i.test(tag)) continue
    const match = matchesByAlias.get(normalized)?.[0]
    const theme = match && moodDefinitions.find((mood) => mood.key === match.mood)?.themes.find((item) => item.key === match.theme)
    const label = theme?.label ?? (!/[:=]/.test(tag) && /^[A-Za-z][A-Za-z &+'-]{1,35}$/.test(tag) ? tag : '')
    if (label && !result.some((existing) => themeKey(existing) === themeKey(label))) result.push(label)
  }
  return result
}

function matchesForBook(book: MoodBook) {
  const matches = book.genre_tags.flatMap((tag) => matchesByAlias.get(themeKey(tag)) ?? [])
  // Some catalog titles explicitly state a genre after a colon, such as
  // "A Medieval Horror". Only use a clear genre declaration, not arbitrary title words.
  const suffix = (book.title ?? '').split(/:\s*|\s[–—-]\s/).slice(1).at(-1) ?? ''
  const declaration = themeKey(suffix).match(/^(?:a |an |un |una |une )?(?:(?:medieval|gothic|historical|psychological|romantic|gotico|gotica|historico|historica) ){0,2}(horror|terror|horreur|mystery|misterio|mystere|thriller|romance|fantasy|fantasia)(?: (?:novel|novella|story|tale|novela|roman))?$/)
  if (declaration) matches.push(...(matchesByAlias.get(declaration[1]) ?? []))
  return matches
}

/** Count each unread book once in each category and related theme. */
export function moodsForBooks(books: readonly MoodBook[]): ShelfMood[] {
  const counts = new Map<string, { books: Set<string>; themes: Map<string, Set<string>> }>()
  for (const book of books) {
    if (book.status !== 'to_read') continue
    for (const match of matchesForBook(book)) {
      const mood = counts.get(match.mood) ?? { books: new Set<string>(), themes: new Map<string, Set<string>>() }
      mood.books.add(book.id)
      const themeBooks = mood.themes.get(match.theme) ?? new Set<string>()
      themeBooks.add(book.id)
      mood.themes.set(match.theme, themeBooks)
      counts.set(match.mood, mood)
    }
  }
  return moodDefinitions.flatMap((definition) => {
    const count = counts.get(definition.key)
    if (!count) return []
    const themes = definition.themes.flatMap((theme) => {
      const themeBooks = count.themes.get(theme.key)
      return themeBooks ? [{ key: theme.key, label: theme.label, count: themeBooks.size }] : []
    }).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    return [{ key: definition.key, label: definition.label, count: count.books.size, themes }]
  }).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

export function booksForMood<T extends MoodBook>(books: readonly T[], mood: string, theme: string | null = null): T[] {
  if (!mood) return []
  return books.filter((book) => book.status === 'to_read' && matchesForBook(book).some((match) => match.mood === mood && (!theme || match.theme === theme)))
}

export function booksWithoutMoods<T extends MoodBook>(books: readonly T[]): T[] {
  return books.filter((book) => book.status === 'to_read' && matchesForBook(book).length === 0)
}
