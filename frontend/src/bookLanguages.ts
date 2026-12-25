import type { BookLanguage } from './types'

export type LanguageGroup = BookLanguage | 'unknown'

export const languageOptions: { id: LanguageGroup; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'es', label: 'Spanish' },
  { id: 'fr', label: 'French' },
  { id: 'other', label: 'Other languages' },
  { id: 'unknown', label: 'Language not set' },
]

export function languageGroup(language: BookLanguage | null | undefined): LanguageGroup {
  return languageOptions.some((option) => option.id === language) ? language as BookLanguage : 'unknown'
}
