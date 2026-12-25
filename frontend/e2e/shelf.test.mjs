import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:5191'
let server, browser
const longSynopsis = 'An unusual story about an old house and the people who discover it. '.repeat(12)
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+iP9kAAAAASUVORK5CYII='

function fixtureBook(index) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, title: `Fixture Book ${index}`, authors: ['Test Author'],
    format: 'physical', status: 'to_read', language: 'en', language_checked_at: '2026-01-01', published_date: '2020',
    page_count: 250 + index, runtime_minutes: null, synopsis: longSynopsis, synopsis_source: 'Open Library',
    synopsis_source_url: null, synopsis_manually_edited: 0, genre_tags: ['Mystery'], genre_source: 'catalog', cover_url: image,
    spine_image: null, spine_color: null, isbn: null, metadata_source: 'Open Library', metadata_id: '/works/OL123W',
    lookup_status: 'found', added_at: `2026-01-${String(index).padStart(2, '0')}`, updated_at: `2026-01-${String(index).padStart(2, '0')}`,
  }
}

before(async () => {
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5191', '--strictPort'], {
    env: { ...process.env, VITE_API_URL: origin, VITE_SUPABASE_URL: '', VITE_SUPABASE_PUBLISHABLE_KEY: '' }, stdio: 'pipe',
  })
  for (let count = 0; count < 100; count++) {
    try { if ((await fetch(origin)).ok) break } catch { /* Waiting for Vite. */ }
    if (server.exitCode !== null) throw new Error('The isolated test server did not start.')
    await new Promise((resolve) => setTimeout(resolve, 100))
    if (count === 99) throw new Error('Timed out starting the isolated test server.')
  }
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const executablePath = process.env.E2E_CHROMIUM_PATH || (existsSync(macChrome) ? macChrome : undefined)
  browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true })
})

after(async () => { await browser?.close(); server?.kill() })

async function makePage(viewport = { width: 1200, height: 850 }) {
  const context = await browser.newContext({ viewport, acceptDownloads: true })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const data = Array.from({ length: 9 }, (_, index) => fixtureBook(index + 1)).reverse()
  const trash = []
  let writes = 0
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const method = request.method()
    let body
    if (url.pathname === '/api/access') body = { can_edit: true, auth_required: false }
    else if (url.pathname === '/api/health') body = { ok: true, features: { isbn_search: true, undecided_format: true, cover_uploads: true, language_sorting: true, reviewed_add: true } }
    else if (url.pathname === '/api/books' && method === 'GET') body = data
    else if (url.pathname === '/api/books' && method === 'POST') {
      const input = request.postDataJSON(); const book = { ...fixtureBook(10), ...input, language_checked_at: null, lookup_status: input.metadata_source ? 'found' : 'edited' }
      data.unshift(book); body = book
    } else if (url.pathname === '/api/catalog/description') body = { title: 'Fixture Book 9', synopsis: null }
    else if (url.pathname === '/api/catalog/covers') body = []
    else if (url.pathname === '/api/catalog/preview') body = { synopsis: 'A mystery about a lost book.', source: 'Literal', url: null, themes: ['Mystery'] }
    else if (url.pathname === '/api/catalog/search') {
      const query = url.searchParams.get('q')
      body = query === '9780061120084'
        ? [{ provider: 'Open Library', provider_id: '/works/OL123W', title: 'The ISBN Story', authors: ['ISBN Author'], published_date: '2022', page_count: 240, synopsis: null, categories: ['Mystery'], cover_url: null, isbn: '9780061120084', query_matches_isbn: true }]
        : query === 'A completely unknown book' ? []
          : [{ provider: 'Open Library', provider_id: '/works/OL123W', title: 'Fixture Book 9', authors: ['Test Author'], published_date: '2024', page_count: 480, synopsis: null, categories: [], cover_url: null, isbn: null }]
    }
    else if (url.pathname === '/api/trash') body = trash
    else if (url.pathname === '/api/backup/restore-book' && method === 'POST') {
      const input = request.postDataJSON(); const index = data.findIndex((book) => book.id === input.book.id)
      if (index >= 0 && input.expected_updated_at !== data[index].updated_at) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'The book changed.' }) })
      if (index >= 0) data[index] = input.book; else data.push(input.book)
      body = input.book
    }
    else {
      const restore = url.pathname.match(/^\/api\/trash\/([^/]+)\/restore$/)
      const match = url.pathname.match(/^\/api\/books\/([^/]+)$/)
      if (restore && method === 'POST') { const entry = trash.find((item) => item.id === restore[1]); data.unshift(entry.book); trash.splice(trash.indexOf(entry), 1); body = entry.book }
      else if (match && method === 'GET') body = data.find((book) => book.id === match[1])
      else if (match && method === 'PATCH') {
        const book = data.find((item) => item.id === match[1]); const changes = request.postDataJSON(); delete changes.expected_updated_at
        Object.assign(book, changes, { updated_at: `2026-02-${String(++writes).padStart(2, '0')}` }); body = book
      } else if (match && method === 'DELETE') {
        const index = data.findIndex((item) => item.id === match[1]); const [book] = data.splice(index, 1); trash.push({ id: book.id, title: book.title, book, deleted_at: '2026-02-01' })
        return route.fulfill({ status: 204 })
      } else return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: 'Fixture route not found' }) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.goto(origin)
  await page.getByRole('button', { name: 'List', exact: true }).waitFor()
  return { page, context, data }
}

test('ISBN search previews editable details before saving and catches duplicates', async () => {
  const { page, context, data } = await makePage()
  const input = page.getByLabel('Book title, author and ISBN to add')
  await input.fill('9780061120084'); await page.getByRole('button', { name: 'Add', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Add a book' })
  await modal.waitFor()
  await modal.getByText('Details are ready to review.', { exact: false }).waitFor()
  assert.equal(data.length, 9)
  assert.equal(await modal.getByLabel('Title', { exact: true }).inputValue(), 'The ISBN Story')
  assert.equal(await modal.getByLabel('Author', { exact: true }).inputValue(), 'ISBN Author')
  await modal.getByLabel('Pages', { exact: true }).fill('321')
  await modal.locator('.new-book-synopsis textarea').fill('My reviewed description.')
  if (process.env.E2E_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.E2E_SCREENSHOT_DIR}/tbr-add-modal.png` })
  await modal.getByRole('button', { name: 'Save book' }).click()
  await page.getByText('“The ISBN Story” was added to your shelf.').waitFor()
  assert.equal(data[0].authors[0], 'ISBN Author')
  assert.equal(data[0].page_count, 321)
  assert.equal(data[0].synopsis, 'My reviewed description.')
  await input.fill('9780061120084'); await page.getByRole('button', { name: 'Add', exact: true }).click()
  await modal.getByText('Details are ready to review.', { exact: false }).waitFor()
  await modal.getByRole('button', { name: 'Save book' }).click()
  await modal.getByText('may already be on your', { exact: false }).waitFor()
  assert.equal(data.length, 10)
  await modal.getByRole('button', { name: 'Cancel', exact: true }).click()
  await context.close()
})

test('unknown books can be entered manually, and cancel never saves', async () => {
  const { page, context, data } = await makePage({ width: 390, height: 844 })
  const input = page.getByLabel('Book title, author and ISBN to add')
  await input.fill('A completely unknown book'); await page.getByRole('button', { name: 'Add', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Add a book' })
  await modal.getByText('No match found.', { exact: false }).waitFor()
  await modal.getByLabel('Author', { exact: true }).fill('A Writer')
  if (process.env.E2E_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.E2E_SCREENSHOT_DIR}/tbr-add-modal-mobile.png` })
  await modal.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(data.length, 9)
  await input.fill('A completely unknown book'); await page.getByRole('button', { name: 'Add', exact: true }).click()
  await modal.getByText('No match found.', { exact: false }).waitFor()
  await modal.getByLabel('Author', { exact: true }).fill('A Writer')
  await modal.getByRole('button', { name: 'Save book' }).click()
  await page.getByText('“A completely unknown book” was added to your shelf.').waitFor()
  assert.equal(data[0].authors[0], 'A Writer')
  await context.close()
})

test('shelf stacks form pyramids and small ornaments sit in front of books', async () => {
  const { page, context } = await makePage()
  await page.locator('.shelf-stack').first().waitFor()
  await page.locator('.shelf-foreground-ornament--yarn').first().waitFor()
  await page.locator('.shelf-ornament--kettle').first().waitFor()
  assert.equal(await page.locator('.format-heading').count(), 0)
  assert.equal(await page.locator('.shelf-foreground-ornament--yarn').first().evaluate((node) => getComputedStyle(node).pointerEvents), 'none')
  const stackWidths = await page.locator('.shelf-stack').evaluateAll((stacks) => stacks.map((stack) => Array.from(stack.querySelectorAll('.stack-book'), (book) => book.getBoundingClientRect().width)))
  assert.ok(stackWidths.every((widths) => widths.every((width, index) => !index || width >= widths[index - 1] - 0.1)))
  if (process.env.E2E_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.E2E_SCREENSHOT_DIR}/tbr-shelf-layout.png`, fullPage: true })
  await context.close()
})

test('list selection, cancel edit, and reviewed catalog changes stay with the selected row', async () => {
  const { page, context, data } = await makePage()
  await page.getByRole('button', { name: 'List', exact: true }).click()
  const row = page.getByRole('button', { name: /Fixture Book 9/ }).first()
  await row.click()
  assert.equal(await page.locator('.book-list-row.selected + .book-details').count(), 1)
  await page.getByRole('button', { name: 'Edit details' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Unsaved title')
  await page.getByRole('button', { name: 'Cancel edit ×' }).click()
  assert.equal(data[0].title, 'Fixture Book 9')
  await page.getByRole('button', { name: 'Change match' }).click()
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.locator('.match-row').first().click()
  await page.getByText('REVIEW THIS MATCH').waitFor()
  assert.equal(await page.locator('.match-review input:checked').count(), 0)
  await page.locator('.match-review label').filter({ hasText: 'Pages' }).locator('input').check()
  await page.getByRole('button', { name: 'Apply selected details' }).click()
  await page.getByText('480 pages').waitFor()
  assert.equal(data[0].synopsis, longSynopsis)
  assert.equal(data[0].cover_url, image)
  await context.close()
})

test('cover change and reversible removal work', async () => {
  const { page, context, data } = await makePage()
  await page.getByRole('button', { name: 'List', exact: true }).click()
  await page.getByRole('button', { name: /Fixture Book 9/ }).first().click()
  if (process.env.E2E_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.E2E_SCREENSHOT_DIR}/tbr-list-preview.png`, fullPage: true })
  await page.locator('.more-actions summary').click()
  await page.getByRole('button', { name: 'Change cover' }).click()
  await page.getByLabel('Or paste an image link').fill('https://example.com/new-cover.jpg')
  await page.getByRole('button', { name: 'Use image link' }).click()
  await page.waitForFunction(() => !document.querySelector('.cover-picker'))
  assert.equal(data[0].cover_url, 'https://example.com/new-cover.jpg')
  page.once('dialog', (dialog) => dialog.accept())
  await page.locator('.more-actions summary').click()
  await page.getByRole('button', { name: 'Remove book' }).click()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  assert.equal(data.length, 9)
  await context.close()
})

test('opening one stacked book leaves other books horizontal', async () => {
  const { page, context } = await makePage()
  const stack = page.locator('.shelf-stack').first()
  await stack.waitFor()
  const count = await page.locator('.stack-book').count()
  await stack.locator('.stack-book').first().click()
  await page.locator('.shelf-book.selected').waitFor()
  assert.equal(await page.locator('.stack-book').count(), count - 1)
  await context.close()
})

test('on a narrow screen the full synopsis opens below the shelf', async () => {
  const { page, context } = await makePage({ width: 390, height: 844 })
  await page.locator('.shelf-book').first().click()
  await page.getByRole('button', { name: 'Read full synopsis' }).click()
  if (process.env.E2E_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.E2E_SCREENSHOT_DIR}/tbr-mobile-preview.png`, fullPage: true })
  assert.equal(await page.locator('.expanded-synopsis').isVisible(), true)
  assert.ok((await page.locator('.expanded-synopsis').innerText()).includes('An unusual story'))
  await context.close()
})

test('the owner can download a backup and preview a restore', async () => {
  const { page, context, data } = await makePage()
  await page.locator('.backup-section summary').click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download backup' }).click()])
  const backup = JSON.parse(await readFile(await download.path(), 'utf8'))
  assert.equal(backup.app, 'TBR Shelf')
  assert.equal(backup.books.length, 9)
  backup.books = [backup.books[0]]
  backup.books[0].book.title = 'Restored from backup'
  await page.locator('.backup-file input').setInputFiles({ name: 'shelf.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) })
  await page.getByText(/replace 1 matching books/).waitFor()
  await page.getByRole('button', { name: 'Restore these books' }).click()
  await page.getByText('Restored 1 books. Other books on your shelf were kept.').waitFor()
  assert.equal(data.length, 9)
  assert.equal(data[0].title, 'Restored from backup')
  await context.close()
})
