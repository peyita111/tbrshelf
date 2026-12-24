export function looksLikeIsbn(value: string | null | undefined) {
  if (!value) return false
  const input = value.replace(/^\s*ISBN(?:-1[03])?\s*:?\s*/i, '')
  return /^[\dXx\s-]+$/.test(input) && [10, 13].includes(input.replace(/[\s-]/g, '').length)
}

/** Normalize and validate an ISBN-10 or ISBN-13, including formatted input. */
export function normalizeIsbn(value: string | null | undefined): string | null {
  if (!value) return null
  const input = value.replace(/^\s*ISBN(?:-1[03])?\s*:?\s*/i, '')
  if (!looksLikeIsbn(value)) return null
  const isbn = input.replace(/[\s-]/g, '').toUpperCase()
  if (/^\d{9}[\dX]$/.test(isbn)) {
    const sum = [...isbn].reduce((total, char, index) => total + (10 - index) * (char === 'X' ? 10 : Number(char)), 0)
    return sum % 11 === 0 ? isbn : null
  }
  if (/^\d{13}$/.test(isbn)) {
    const sum = [...isbn].reduce((total, char, index) => total + Number(char) * (index % 2 ? 3 : 1), 0)
    return sum % 10 === 0 ? isbn : null
  }
  return null
}

export function isbnVariants(value: string | null | undefined): string[] {
  const isbn = normalizeIsbn(value)
  if (!isbn) return []
  if (isbn.length === 10) {
    const stem = `978${isbn.slice(0, 9)}`
    const sum = [...stem].reduce((total, char, index) => total + Number(char) * (index % 2 ? 3 : 1), 0)
    return [isbn, `${stem}${(10 - sum % 10) % 10}`]
  }
  if (isbn.startsWith('978')) {
    const stem = isbn.slice(3, 12)
    const sum = [...stem].reduce((total, char, index) => total + (10 - index) * Number(char), 0)
    const check = (11 - sum % 11) % 11
    return [isbn, `${stem}${check === 10 ? 'X' : check}`]
  }
  return [isbn]
}
