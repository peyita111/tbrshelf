import type { Book } from './types'

type MoodBook = Pick<Book, 'status' | 'genre_tags' | 'synopsis'>
export const moodChoices = [
  { key: 'cozy', label: 'Cozy', words: ['cozy', 'cosy', 'acogedor', 'acogedora'], phrase: /\b(?:cozy|cosy)[\w\s,'’–-]{0,45}\b(?:story|novel|romance|mystery|read)\b|\b(?:novela|historia)\s+acogedora\b/i },
  { key: 'haunting', label: 'Haunting', words: ['haunting', 'eerie', 'chilling', 'inquietante', 'perturbadora', 'perturbador', 'troublant', 'troublante'], phrase: /\b(?:haunting|eerie|chilling)[\w\s,'’–-]{0,35}\b(?:story|novel|gothic|horror|read|tale)\b|\b(?:novela|historia|roman)\s+(?:inquietante|perturbadora|troublant|troublante)\b/i },
  { key: 'funny', label: 'Funny', words: ['funny', 'humorous', 'witty', 'divertido', 'divertida', 'drole', 'drôle'], phrase: /\b(?:funny|hilarious|darkly funny)[\w\s,'’–-]{0,35}\b(?:story|novel|comedy|read)\b|\b(?:novela|historia|roman)\s+(?:divertida|divertido|drôle|drole)\b/i },
  { key: 'hopeful', label: 'Hopeful', words: ['hopeful', 'uplifting', 'heartwarming'], phrase: /\b(?:hopeful|uplifting|heartwarming)[\w\s,'’–-]{0,35}\b(?:story|novel|read|tale)\b/i },
  { key: 'reflective', label: 'Reflective', words: ['reflective', 'contemplative'], phrase: /\b(?:reflective|contemplative)[\w\s,'’–-]{0,35}\b(?:story|novel|read|tale)\b/i },
] as const

/** Only use an explicitly supplied mood tag or an editorial description of the book. */
export function bookHasMood(book: MoodBook, key: string) {
  const mood = moodChoices.find((item) => item.key === key)
  if (!mood) return false
  const tags = book.genre_tags.map((tag) => tag.trim().toLocaleLowerCase())
  return mood.words.some((word) => tags.includes(word)) || mood.phrase.test(book.synopsis ?? '')
}

export function availableMoods<T extends MoodBook>(books: readonly T[]) {
  return moodChoices.map((mood) => ({ key: mood.key, label: mood.label, count: books.filter((book) => book.status === 'to_read' && bookHasMood(book, mood.key)).length })).filter((mood) => mood.count > 0)
}
