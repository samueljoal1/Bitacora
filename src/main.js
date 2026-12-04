import './style.css'
import { supabase } from './supabase.js'

const emails = {
  SALO: 'salo@svqzqpwnwwrcjjpywcgj.supabase.co',
  SAMU: 'samu@svqzqpwnwwrcjjpywcgj.supabase.co'
}

const modal = document.getElementById('loginModal')
const modalTitle = document.getElementById('modalTitle')
const codeInput = document.getElementById('userCode')
const loginForm = document.getElementById('loginForm')
const message = document.getElementById('message')
const enterButton = loginForm.querySelector('button[type="submit"]')
const themeButton = document.getElementById('themeToggle')

let selectedUser = null
let saveTimer = null
let saveQueue = Promise.resolve()
let activeEditor = null
let activeBlobUrls = []
let isAuthenticating = false
const attachmentBucket = 'notebook-attachments'

async function invokeEdgeFunction(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body })
  if (!error) return data

  if (error.context?.json) {
    try {
      const responseBody = await error.context.json()
      if (responseBody?.error) throw new Error(responseBody.error)
    } catch (parseError) {
      if (parseError instanceof Error && !(parseError instanceof SyntaxError)) {
        throw parseError
      }
    }
  }

  throw error
}

function setTheme(isDark) {
  document.body.classList.toggle('dark-mode', isDark)
  document.querySelectorAll('.theme-toggle, .notebook-theme-toggle').forEach((button) => {
    button.setAttribute('aria-pressed', String(isDark))
    button.textContent = isDark ? '☀️ Modo claro' : '🌙 Modo oscuro'
  })
  document.querySelector('.notebook-screen')?.classList.toggle('dark-mode', isDark)
}

function toggleTheme() {
  const isDark = !document.body.classList.contains('dark-mode')
  setTheme(isDark)
  try {
    localStorage.setItem('salo-samu-theme', isDark ? 'dark' : 'light')
  } catch (error) {
    console.warn('No se pudo guardar la preferencia de tema:', error)
  }
}

try {
  setTheme(localStorage.getItem('salo-samu-theme') === 'dark')
} catch (error) {
  console.warn('No se pudo leer la preferencia de tema:', error)
  setTheme(false)
}

themeButton.addEventListener('click', toggleTheme)

window.openLogin = function (user) {
  if (!emails[user]) return

  selectedUser = user
  modalTitle.textContent = 'Welcome, ' + user + '!'
  modal.querySelector('.modal-icon').textContent = '🔐'
  modal.querySelector('.modal-icon').classList.remove('unlocking')
  modal.classList.remove('unlock-success')
  modal.querySelector('.close').disabled = false
  enterButton.disabled = false
  enterButton.textContent = 'Open my notebook →'
  modal.classList.add('active')
  codeInput.value = ''
  message.textContent = ''

  setTimeout(() => codeInput.focus(), 200)
}

window.closeLogin = function () {
  if (isAuthenticating) return
  modal.classList.remove('active')
  selectedUser = null
  codeInput.value = ''
  message.textContent = ''
}

function openNotebookDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('salo-samu-notebooks', 3)

    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains('pages')) {
        database.createObjectStore('pages', { keyPath: 'user' })
      }
      if (!database.objectStoreNames.contains('attachments')) {
        const attachments = database.createObjectStore('attachments', { keyPath: 'id' })
        attachments.createIndex('user', 'user', { unique: false })
      }
      if (!database.objectStoreNames.contains('bookPages')) {
        const bookPages = database.createObjectStore('bookPages', { keyPath: 'id' })
        bookPages.createIndex('user', 'user', { unique: false })
        const oldPages = request.transaction.objectStore('pages')
        oldPages.openCursor().onsuccess = (event) => {
          const cursor = event.target.result
          if (!cursor) return
          const oldPage = cursor.value
          bookPages.put({
            id: `${oldPage.user}:1`,
            user: oldPage.user,
            number: 1,
            content: oldPage.content,
            updatedAt: oldPage.updatedAt || Date.now()
          })
          cursor.continue()
        }
      }
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('No se pudo abrir el cuaderno.'))
  })
}

async function readNotebook(userId, pageNumber) {
  const { data, error } = await supabase
    .from('notebook_pages')
    .select('content')
    .eq('user_id', userId)
    .eq('page_number', pageNumber)
    .maybeSingle()
  if (error) throw error
  return data?.content || ''
}

async function readPageCount(userId) {
  const { data, error } = await supabase
    .from('notebook_pages')
    .select('page_number')
    .eq('user_id', userId)
    .order('page_number', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw error
  return data?.page_number || 0
}

async function readNotebookPageNumbers(userId) {
  const { data, error } = await supabase
    .from('notebook_pages')
    .select('page_number')
    .eq('user_id', userId)
  if (error) throw error
  return new Set(data.map((row) => row.page_number))
}

async function writeNotebook(userId, pageNumber, content) {
  const { error } = await supabase
    .from('notebook_pages')
    .upsert(
      {
        user_id: userId,
        page_number: pageNumber,
        content,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'user_id,page_number' }
    )
  if (error) throw error
}

function safeAttachmentName(name) {
  return name.normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'archivo'
}

async function writeAttachment(userId, file, existingId) {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  const id = existingId || [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  const path = `${userId}/${id}_${safeAttachmentName(file.name || 'archivo')}`
  const { error } = await supabase.storage
    .from(attachmentBucket)
    .upload(path, file, { upsert: Boolean(existingId), contentType: file.type || undefined })
  if (error) throw error
  return id
}

async function readAttachments(userId, html) {
  const ids = new Set(
    [...html.matchAll(/data-file-id=["']([a-f0-9]{32})["']/gi)].map((match) => match[1])
  )
  if (!ids.size) return []

  const { data: files, error: listError } = await supabase.storage
    .from(attachmentBucket)
    .list(userId, { limit: 1000 })
  if (listError) throw listError

  const matchedFiles = files.filter((file) => {
    const id = /^([a-f0-9]{32})_/i.exec(file.name)?.[1]
    return id && ids.has(id)
  })

  const attachments = await Promise.all(matchedFiles.map(async (file) => {
    const id = /^([a-f0-9]{32})_/i.exec(file.name)[1]
    const { data, error } = await supabase.storage
      .from(attachmentBucket)
      .download(`${userId}/${file.name}`)
    if (error) throw error
    return { id, name: file.name.slice(33), type: data.type, blob: data }
  }))

  if (attachments.length !== ids.size) {
    throw new Error('No se encontraron todos los archivos adjuntos de esta página.')
  }
  return attachments
}

async function readNotebookSettings(userId) {
  const { data, error } = await supabase
    .from('notebook_settings')
    .select('settings')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  return data?.settings || null
}

async function writeNotebookSettings(userId, settings) {
  const { error } = await supabase
    .from('notebook_settings')
    .upsert(
      { user_id: userId, settings, updated_at: new Date().toISOString() },
      { onConflict: 'user_id' }
    )
  if (error) throw error
}

async function readStickyNotes(userId, pageNumber) {
  const { data, error } = await supabase
    .from('notebook_sticky_notes')
    .select('id, content, color, position_x, position_y')
    .eq('user_id', userId)
    .eq('page_number', pageNumber)
    .order('updated_at', { ascending: true })
  if (error) throw error
  return data
}

async function readLegacyPages(username) {
  const database = await openNotebookDatabase()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('bookPages', 'readonly')
    const request = transaction.objectStore('bookPages').index('user').getAll(username)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('No se pudieron leer las páginas locales.'))
    transaction.oncomplete = () => database.close()
    transaction.onerror = () => {
      database.close()
      reject(transaction.error || new Error('No se pudieron leer las páginas locales.'))
    }
  })
}

async function readLegacyAttachments(username) {
  const database = await openNotebookDatabase()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('attachments', 'readonly')
    const request = transaction.objectStore('attachments').index('user').getAll(username)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('No se pudieron leer los adjuntos locales.'))
    transaction.oncomplete = () => database.close()
    transaction.onerror = () => {
      database.close()
      reject(transaction.error || new Error('No se pudieron leer los adjuntos locales.'))
    }
  })
}

async function migrateLegacyNotebook(username, userId) {
  const [pages, attachments] = await Promise.all([
    readLegacyPages(username),
    readLegacyAttachments(username)
  ])
  if (!pages.length) return false

  const existingPages = await readNotebookPageNumbers(userId)
  const attachmentsById = new Map(attachments.map((attachment) => [attachment.id, attachment]))
  for (const page of pages.sort((left, right) => left.number - right.number)) {
    if (existingPages.has(page.number)) continue
    const content = page.content || ''
    const referencedIds = new Set(
      [...content.matchAll(/data-file-id=["']([a-f0-9]{32})["']/gi)].map((match) => match[1])
    )
    for (const attachmentId of referencedIds) {
      const attachment = attachmentsById.get(attachmentId)
      if (attachment) await writeAttachment(userId, attachment.blob, attachmentId)
    }
    await writeNotebook(userId, page.number, content)
    existingPages.add(page.number)
  }
  return true
}

function cleanEditorHtml(html) {
  const allowedTags = new Set([
    'A', 'B', 'BLOCKQUOTE', 'BR', 'DIV', 'EM', 'H1', 'H2', 'HR', 'I', 'IMG',
    'LI', 'OL', 'P', 'S', 'SPAN', 'STRONG', 'U', 'UL'
  ])
  const parser = new DOMParser()
  const parsed = parser.parseFromString(html, 'text/html')
  const dangerousTags = new Set(['IFRAME', 'OBJECT', 'SCRIPT', 'STYLE', 'SVG', 'VIDEO', 'AUDIO'])

  function clean(parent) {
    for (const node of [...parent.childNodes]) {
      if (node.nodeType !== Node.ELEMENT_NODE) {
        if (node.nodeType !== Node.TEXT_NODE) node.remove()
        continue
      }

      const element = node
      if (dangerousTags.has(element.tagName)) {
        element.remove()
        continue
      }

      clean(element)
      if (!allowedTags.has(element.tagName)) {
        element.replaceWith(...element.childNodes)
        continue
      }

      for (const attribute of [...element.attributes]) {
        const name = attribute.name.toLowerCase()
        const value = attribute.value.trim()
        if (name === 'style') {
          const safeStyles = []
          for (const property of ['color', 'background-color', 'font-family', 'font-size', 'text-align']) {
            const styleValue = element.style.getPropertyValue(property)
            if (styleValue && !/url|expression|javascript/i.test(styleValue)) {
              safeStyles.push(`${property}: ${styleValue}`)
            }
          }
          if (safeStyles.length) element.setAttribute('style', safeStyles.join('; '))
          else element.removeAttribute('style')
        } else if (element.tagName === 'A' && name === 'href') {
          const isSafeWebUrl = /^(https?:|mailto:)/i.test(value)
          if (!isSafeWebUrl) element.removeAttribute(attribute.name)
        } else if (element.tagName === 'IMG' && name === 'src') {
          if (!/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(value) && !value.startsWith('blob:')) {
            element.removeAttribute(attribute.name)
          }
        } else if (!['A:href', 'A:download', 'A:title', 'A:data-file-id', 'IMG:src', 'IMG:alt', 'IMG:title', 'IMG:data-file-id'].includes(`${element.tagName}:${name}`) && name !== 'style') {
          element.removeAttribute(attribute.name)
        }
      }
    }
  }

  clean(parsed.body)
  return parsed.body.innerHTML
}

function showNotebook(user, userId) {
  activeBlobUrls.forEach((url) => URL.revokeObjectURL(url))
  activeBlobUrls = []
  document.querySelector('.notebook-screen')?.remove()
  const isSalo = user === 'SALO'
  const screen = document.createElement('section')
  screen.className = `notebook-screen ${isSalo ? 'salo-theme' : 'samu-theme'}`
  screen.classList.toggle('dark-mode', document.body.classList.contains('dark-mode'))
  screen.setAttribute('aria-label', isSalo ? 'Bitácora de Salo' : 'Bitácora de Samu')
  screen.innerHTML = `
    <header class="notebook-header">
      <a class="notebook-brand" href="#" aria-label="Cuaderno">${isSalo ? '✿' : '✦'} <span>${isSalo ? 'mi diario' : 'my notebook'}</span></a>
      <div class="notebook-header-actions">
        <span class="save-status" role="status" aria-live="polite">
          <span class="status-spinner" aria-hidden="true"></span>
          <span class="save-status-text">Abriendo tu cuaderno...</span>
        </span>
        <button type="button" class="notebook-theme-toggle" aria-pressed="${document.body.classList.contains('dark-mode')}">${document.body.classList.contains('dark-mode') ? '☀️ Modo claro' : '🌙 Modo oscuro'}</button>
        <button type="button" class="notebook-customize-open">Personalizar</button>
        <button type="button" class="notebook-code-open">Cambiar código</button>
        <button type="button" class="notebook-logout">Cerrar sesión</button>
      </div>
    </header>
    <main class="notebook-workspace">
      <div class="book-scene">
        <div class="physical-book">
          <div class="book-cover-panel" aria-hidden="true">
            <span class="cover-emblem">${isSalo ? '❀' : '✦'}</span>
            <span class="cover-title">${isSalo ? 'Salo' : 'Samu'}</span>
            <span class="cover-subtitle">${isSalo ? 'mi diario personal' : 'personal journal'}</span>
          </div>
          <div class="book-spread">
            <aside class="inside-cover">
              <span class="inside-emblem">${isSalo ? '❀' : '✦'}</span>
              <p class="inside-kicker">${isSalo ? 'ESTE CUADERNO PERTENECE A' : 'THIS NOTEBOOK BELONGS TO'}</p>
              <h1>${isSalo ? 'Salo' : 'Samu'}</h1>
              <div class="inside-rule"></div>
              <p class="inside-note">${isSalo ? 'Un lugar para guardar momentos bonitos, ideas y sueños.' : 'A space for big ideas, sketches, memories and plans.'}</p>
              <div class="inside-doodle">${isSalo ? '♡  ✿  ♡' : '★  ✦  ★'}</div>
              <p class="inside-prompt">${isSalo ? 'Cada página guarda un pedacito de ti.' : 'Make a mark. Make it yours.'}</p>
            </aside>
            <div class="book-gutter" aria-hidden="true"></div>
            <section class="book-right-page" aria-label="Páginas de la bitácora">
              <div class="page-toolbar-header">
                <div class="page-edition">
                  <span>${isSalo ? 'PÁGINAS DE SALO' : 'SAMU’S PAGES'}</span>
                  <span class="page-count">Página 1 de 1</span>
                </div>
                <div class="editor-toolbar" role="toolbar" aria-label="Herramientas de texto">
                  <button type="button" data-command="bold" aria-label="Negrita"><strong>B</strong></button>
                  <button type="button" data-command="italic" aria-label="Cursiva"><em>I</em></button>
                  <button type="button" data-command="underline" aria-label="Subrayado"><u>U</u></button>
                  <label class="editor-color" title="Color del texto">A <input type="color" aria-label="Color del texto" value="${isSalo ? '#72566a' : '#244f8c'}"></label>
                  <select class="editor-font" aria-label="Estilo de letra">
                    <option value="${isSalo ? 'Caveat' : 'Permanent Marker'}">${isSalo ? 'Manuscrita' : 'Grafiti'}</option>
                    <option value="Georgia">Serif</option>
                    <option value="Arial">Sencilla</option>
                    <option value="Caveat">Cursiva</option>
                  </select>
                  <select class="editor-size" aria-label="Tamaño de letra">
                    <option value="3">Normal</option>
                    <option value="4">Grande</option>
                    <option value="5">Más grande</option>
                  </select>
                  <button type="button" class="toolbar-action" data-action="link" aria-label="Añadir enlace">🔗</button>
                  <button type="button" class="toolbar-action" data-action="image" aria-label="Añadir imagen">🖼️</button>
                  <button type="button" class="toolbar-action" data-action="file" aria-label="Añadir archivo">📎</button>
                  <button type="button" class="toolbar-action" data-action="sticky" aria-label="Añadir nota adhesiva">🗒️</button>
                  <input class="editor-file-input" type="file" accept="image/*" hidden>
                  <input class="editor-attachment-input" type="file" hidden>
                </div>
              </div>
              <div class="notebook-page">
                <div class="page-date">${new Intl.DateTimeFormat('es', { dateStyle: 'full' }).format(new Date())}</div>
                <div class="notebook-editor" contenteditable="true" role="textbox" aria-label="Escribe aquí tu bitácora" aria-multiline="true" spellcheck="true" data-placeholder="${isSalo ? 'Querido diario... escribe aquí tus ideas, recuerdos y sueños ✿' : 'Drop your thoughts here... start writing ✦'}"></div>
                <div class="sticky-layer" aria-label="Notas adhesivas en esta página"></div>
                <div class="page-navigation" aria-label="Navegación de páginas">
                  <button type="button" class="page-turn-button" data-page-direction="-1" aria-label="Página anterior" disabled>‹ Anterior</button>
                  <span class="page-number">1</span>
                  <button type="button" class="page-turn-button" data-page-direction="1" aria-label="Página siguiente">Siguiente ›</button>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
      <p class="editor-hint">Tus cambios se guardan en tu cuaderno en línea y aparecen en tus otros dispositivos.</p>
    </main>
    <dialog class="customize-dialog" aria-labelledby="customize-title">
      <form class="customize-form">
        <div class="customize-heading">
          <div>
            <p>DISEÑO DEL CUADERNO</p>
            <h2 id="customize-title">Personalizar portada y páginas</h2>
          </div>
          <button type="button" class="customize-close" aria-label="Cerrar personalización">×</button>
        </div>
        <label>Texto de la portada<input name="coverTitle" maxlength="35" required></label>
        <label>Subtítulo<input name="coverSubtitle" maxlength="60"></label>
        <div class="customize-colors">
          <label>Color de portada<input name="coverColor" type="color"></label>
          <label>Color de página<input name="paperColor" type="color"></label>
          <label>Color de detalles<input name="accentColor" type="color"></label>
        </div>
        <label>Estilo de letra
          <select name="fontStyle">
            <option value="script">Cursiva</option>
            <option value="graffiti">Grafiti</option>
            <option value="serif">Serif elegante</option>
            <option value="classic">Sencilla</option>
          </select>
        </label>
        <p class="customize-status" role="status" aria-live="polite"></p>
        <button type="submit" class="customize-save">Guardar diseño</button>
      </form>
    </dialog>
    <dialog class="customize-dialog code-dialog" aria-labelledby="code-title">
      <form class="customize-form code-form">
        <div class="customize-heading">
          <div>
            <p>SEGURIDAD DE TU BITÁCORA</p>
            <h2 id="code-title">Cambiar código de acceso</h2>
          </div>
          <button type="button" class="code-close customize-close" aria-label="Cerrar cambio de código">×</button>
        </div>
        <label>Código actual<input name="currentCode" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="current-password" required></label>
        <label>Nuevo código<input name="newCode" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" required></label>
        <label>Confirmar nuevo código<input name="confirmCode" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" required></label>
        <p class="code-status customize-status" role="status" aria-live="polite"></p>
        <button type="submit" class="customize-save code-submit">Guardar nuevo código</button>
      </form>
    </dialog>
  `

  document.body.appendChild(screen)
  const cover = screen.querySelector('.book-cover-panel')
  cover.addEventListener('animationend', () => cover.remove(), { once: true })
  activeEditor = screen.querySelector('.notebook-editor')
  activeEditor.contentEditable = 'false'
  const status = screen.querySelector('.save-status')
  const colorInput = screen.querySelector('.editor-color input')
  const fontSelect = screen.querySelector('.editor-font')
  const sizeSelect = screen.querySelector('.editor-size')
  const imageInput = screen.querySelector('.editor-file-input')
  const attachmentInput = screen.querySelector('.editor-attachment-input')
  const toolbar = screen.querySelector('.editor-toolbar')
  const pageSurface = screen.querySelector('.notebook-page')
  const pageNumberLabel = screen.querySelector('.page-number')
  const pageCountLabel = screen.querySelector('.page-count')
  const pageButtons = [...screen.querySelectorAll('[data-page-direction]')]
  const stickyLayer = screen.querySelector('.sticky-layer')
  const customizeDialog = screen.querySelector('.customize-dialog')
  const customizeForm = screen.querySelector('.customize-form')
  const customizeStatus = screen.querySelector('.customize-status')
  const codeDialog = screen.querySelector('.code-dialog')
  const codeForm = screen.querySelector('.code-form')
  const codeStatus = screen.querySelector('.code-status')
  let currentPage = 1
  let pageCount = 1
  let isLoadingPages = true
  let isChangingPage = false
  let attachmentsById = new Map()
  let stickyNotesById = new Map()
  let bookSettings = {
    coverTitle: isSalo ? 'Salo' : 'Samu',
    coverSubtitle: isSalo ? 'mi diario personal' : 'personal journal',
    coverColor: isSalo ? '#a56c83' : '#24476b',
    paperColor: isSalo ? '#fffaf3' : '#fffdf5',
    accentColor: isSalo ? '#87546f' : '#315d85',
    fontStyle: isSalo ? 'script' : 'graffiti'
  }
  let savedRange = null

  function setStatus(text, isLoading = false) {
    status.querySelector('.save-status-text').textContent = text
    status.querySelector('.status-spinner').hidden = !isLoading
  }

  function updatePageNavigation() {
    pageNumberLabel.textContent = String(currentPage)
    pageCountLabel.textContent = `Página ${currentPage} de ${pageCount}`
    pageButtons[0].disabled = isLoadingPages || isChangingPage || currentPage <= 1
    pageButtons[1].disabled = isLoadingPages || isChangingPage
  }

  updatePageNavigation()

  function restoreAttachments(container) {
    activeBlobUrls.forEach((url) => URL.revokeObjectURL(url))
    activeBlobUrls = []
    container.querySelectorAll('[data-file-id]').forEach((element) => {
      const attachment = attachmentsById.get(element.dataset.fileId)
      if (!attachment) {
        element.remove()
        return
      }
      const url = URL.createObjectURL(attachment.blob)
      activeBlobUrls.push(url)
      if (element.tagName === 'IMG') element.src = url
      else element.href = url
    })
  }

  function normalizeSettings(value = {}) {
    if (!value || typeof value !== 'object') value = {}
    const defaults = {
      coverTitle: isSalo ? 'Salo' : 'Samu',
      coverSubtitle: isSalo ? 'mi diario personal' : 'personal journal',
      coverColor: isSalo ? '#a56c83' : '#24476b',
      paperColor: isSalo ? '#fffaf3' : '#fffdf5',
      accentColor: isSalo ? '#87546f' : '#315d85',
      fontStyle: isSalo ? 'script' : 'graffiti'
    }
    const color = (candidate, fallback) =>
      typeof candidate === 'string' && /^#[\da-f]{6}$/i.test(candidate) ? candidate : fallback
    const text = (candidate, fallback, limit) =>
      typeof candidate === 'string' && candidate.trim() ? candidate.trim().slice(0, limit) : fallback
    const fontStyle = ['script', 'graffiti', 'serif', 'classic'].includes(value.fontStyle)
      ? value.fontStyle
      : defaults.fontStyle

    return {
      coverTitle: text(value.coverTitle, defaults.coverTitle, 35),
      coverSubtitle: typeof value.coverSubtitle === 'string' ? value.coverSubtitle.trim().slice(0, 60) : defaults.coverSubtitle,
      coverColor: color(value.coverColor, defaults.coverColor),
      paperColor: color(value.paperColor, defaults.paperColor),
      accentColor: color(value.accentColor, defaults.accentColor),
      fontStyle
    }
  }

  function applyBookSettings(value) {
    bookSettings = normalizeSettings(value)
    screen.style.setProperty('--custom-cover-color', bookSettings.coverColor)
    screen.style.setProperty('--custom-paper-color', bookSettings.paperColor)
    screen.style.setProperty('--custom-accent-color', bookSettings.accentColor)
    screen.classList.remove('book-style-script', 'book-style-graffiti', 'book-style-serif', 'book-style-classic')
    screen.classList.add(`book-style-${bookSettings.fontStyle}`)
    screen.querySelector('.cover-title').textContent = bookSettings.coverTitle
    screen.querySelector('.inside-cover h1').textContent = bookSettings.coverTitle
    screen.querySelector('.cover-subtitle').textContent = bookSettings.coverSubtitle
    for (const [name, value] of Object.entries(bookSettings)) {
      const input = customizeForm.elements.namedItem(name)
      if (input) input.value = value
    }
  }

  applyBookSettings(bookSettings)

  function queueStickySave(note) {
    clearTimeout(note.saveTimer)
    note.saveTimer = setTimeout(() => {
      note.savePromise = (note.savePromise || Promise.resolve())
        .catch(() => undefined)
        .then(async () => {
          const { error } = await supabase
            .from('notebook_sticky_notes')
            .update({
              content: note.content,
              color: note.color,
              position_x: note.position_x,
              position_y: note.position_y,
              updated_at: new Date().toISOString()
            })
            .eq('id', note.id)
            .eq('user_id', userId)
          if (error) throw error
          setStatus('Nota adhesiva guardada')
        })
        .catch((error) => {
          console.error('Error guardando la nota adhesiva:', error)
          setStatus('No se pudo guardar una nota adhesiva.')
        })
    }, 500)
  }

  async function flushStickyNotes() {
    const pending = [...stickyNotesById.values()]
    pending.forEach((note) => clearTimeout(note.saveTimer))
    await Promise.all(pending.map(async (note) => {
      await note.savePromise?.catch(() => undefined)
      const { error } = await supabase
        .from('notebook_sticky_notes')
        .update({
          content: note.content,
          color: note.color,
          position_x: note.position_x,
          position_y: note.position_y,
          updated_at: new Date().toISOString()
        })
        .eq('id', note.id)
        .eq('user_id', userId)
      if (error) throw error
    }))
  }

  function renderStickyNote(note) {
    const card = document.createElement('article')
    card.className = 'sticky-note'
    card.dataset.color = note.color
    card.style.left = `${note.position_x}%`
    card.style.top = `${note.position_y}%`

    const header = document.createElement('header')
    header.className = 'sticky-note-header'
    const dragHandle = document.createElement('button')
    dragHandle.type = 'button'
    dragHandle.className = 'sticky-note-grip'
    dragHandle.setAttribute('aria-label', 'Mover nota adhesiva')
    dragHandle.textContent = '⠿'
    const colorPicker = document.createElement('select')
    colorPicker.setAttribute('aria-label', 'Color de la nota adhesiva')
    for (const [color, label] of [['yellow', 'Amarillo'], ['pink', 'Rosa'], ['blue', 'Azul'], ['mint', 'Menta']]) {
      const option = document.createElement('option')
      option.value = color
      option.textContent = label
      colorPicker.append(option)
    }
    colorPicker.value = note.color
    const removeButton = document.createElement('button')
    removeButton.type = 'button'
    removeButton.className = 'sticky-note-remove'
    removeButton.setAttribute('aria-label', 'Eliminar nota adhesiva')
    removeButton.textContent = '×'
    header.append(dragHandle, colorPicker, removeButton)

    const content = document.createElement('div')
    content.className = 'sticky-note-content'
    content.contentEditable = 'true'
    content.setAttribute('role', 'textbox')
    content.setAttribute('aria-label', 'Texto de la nota adhesiva')
    content.setAttribute('aria-multiline', 'true')
    content.textContent = note.content
    card.append(header, content)

    content.addEventListener('input', () => {
      note.content = content.innerText.slice(0, 1000)
      queueStickySave(note)
    })

    colorPicker.addEventListener('change', () => {
      note.color = colorPicker.value
      card.dataset.color = note.color
      queueStickySave(note)
    })

    dragHandle.addEventListener('pointerdown', (event) => {
      event.preventDefault()
      dragHandle.setPointerCapture(event.pointerId)
      note.dragOrigin = {
        x: event.clientX,
        y: event.clientY,
        left: note.position_x,
        top: note.position_y,
        width: stickyLayer.clientWidth,
        height: stickyLayer.clientHeight
      }
    })
    dragHandle.addEventListener('pointermove', (event) => {
      if (!note.dragOrigin || !dragHandle.hasPointerCapture(event.pointerId)) return
      note.position_x = Math.max(0, Math.min(80, note.dragOrigin.left + (event.clientX - note.dragOrigin.x) / note.dragOrigin.width * 100))
      note.position_y = Math.max(0, Math.min(85, note.dragOrigin.top + (event.clientY - note.dragOrigin.y) / note.dragOrigin.height * 100))
      card.style.left = `${note.position_x}%`
      card.style.top = `${note.position_y}%`
    })
    dragHandle.addEventListener('pointerup', (event) => {
      if (dragHandle.hasPointerCapture(event.pointerId)) dragHandle.releasePointerCapture(event.pointerId)
      if (!note.dragOrigin) return
      note.dragOrigin = null
      queueStickySave(note)
    })
    dragHandle.addEventListener('pointercancel', () => {
      note.dragOrigin = null
      queueStickySave(note)
    })

    removeButton.addEventListener('click', async () => {
      if (!window.confirm('¿Eliminar esta nota adhesiva?')) return
      removeButton.disabled = true
      try {
        clearTimeout(note.saveTimer)
        await note.savePromise?.catch(() => undefined)
        const { error } = await supabase
          .from('notebook_sticky_notes')
          .delete()
          .eq('id', note.id)
          .eq('user_id', userId)
        if (error) throw error
        stickyNotesById.delete(note.id)
        card.remove()
      } catch (error) {
        console.error('Error eliminando la nota adhesiva:', error)
        setStatus('No se pudo eliminar la nota adhesiva.')
        removeButton.disabled = false
      }
    })
    return card
  }

  async function loadStickyNotes(pageNumber) {
    const notes = await readStickyNotes(userId, pageNumber)
    stickyNotesById = new Map(notes.map((note) => [note.id, note]))
    stickyLayer.replaceChildren(...notes.map(renderStickyNote))
  }

  function persist() {
    const content = cleanEditorHtml(activeEditor.innerHTML)
    saveQueue = saveQueue
      .catch(() => undefined)
      .then(() => writeNotebook(userId, currentPage, content))
    return saveQueue
  }

  function save() {
    if (isChangingPage) return
    clearTimeout(saveTimer)
    setStatus('Guardando...', true)
    saveTimer = setTimeout(() => {
      persist().then(() => {
          if (!screen.isConnected) return
          setStatus('Guardado')
        })
        .catch((error) => {
          console.error('Error guardando la bitácora:', error)
          setStatus('No se pudo guardar. Revisa el almacenamiento del navegador.')
        })
    }, 350)
  }

  async function insertFile(file, isImage) {
    try {
      setStatus(`Guardando ${file.name}...`, true)
      const attachmentId = await writeAttachment(userId, file)
      attachmentsById.set(attachmentId, { id: attachmentId, name: file.name, type: file.type, blob: file })
      const safeName = file.name.replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      })[character])
      const snippet = isImage
        ? `<p><img data-file-id="${attachmentId}" alt="${safeName}" title="${safeName}"></p>`
        : `<p><a data-file-id="${attachmentId}" download="${safeName}">📎 ${safeName}</a></p>`
      activeEditor.focus()
      if (savedRange) {
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(savedRange)
      }
      document.execCommand('insertHTML', false, snippet)
      save()
    } catch (error) {
      console.error('Error guardando archivo adjunto:', error)
      setStatus(`No se pudo guardar ${file.name}.`)
    }
  }

  async function turnPage(nextPage) {
    if (isLoadingPages || isChangingPage || nextPage < 1) return

    isChangingPage = true
    updatePageNavigation()
    setStatus('Pasando página...', true)
    clearTimeout(saveTimer)
    try {
      await flushStickyNotes()
      await persist()
      if (nextPage > pageCount) {
        await writeNotebook(userId, nextPage, '')
        pageCount = nextPage
      }

      const direction = nextPage > currentPage ? 'forward' : 'backward'
      pageSurface.classList.add(`page-turn-out-${direction}`)
      await new Promise((resolve) => setTimeout(resolve, 270))

      const content = await readNotebook(userId, nextPage)
      const attachments = await readAttachments(userId, content)
      activeEditor.innerHTML = cleanEditorHtml(content)
      attachmentsById = new Map(attachments.map((attachment) => [attachment.id, attachment]))
      restoreAttachments(activeEditor)
      currentPage = nextPage
      await loadStickyNotes(currentPage)
      pageSurface.classList.remove(`page-turn-out-${direction}`)
      pageSurface.classList.add(`page-turn-in-${direction}`)
      updatePageNavigation()
      await new Promise((resolve) => setTimeout(resolve, 270))
      pageSurface.classList.remove(`page-turn-in-${direction}`)
      setStatus('Página sincronizada')
    } catch (error) {
      console.error('Error cambiando de página:', error)
      pageSurface.classList.remove('page-turn-out-forward', 'page-turn-out-backward')
      setStatus('No se pudo abrir la página. Inténtalo de nuevo.')
    } finally {
      isChangingPage = false
      updatePageNavigation()
    }
  }

  toolbar.addEventListener('mousedown', (event) => {
    if (event.target.closest('button')) event.preventDefault()
  })

  function rememberSelection() {
    const selection = window.getSelection()
    if (selection?.rangeCount && activeEditor.contains(selection.anchorNode)) {
      savedRange = selection.getRangeAt(0).cloneRange()
    }
  }

  activeEditor.addEventListener('keyup', rememberSelection)
  activeEditor.addEventListener('mouseup', rememberSelection)

  screen.querySelectorAll('[data-command]').forEach((button) => {
    button.addEventListener('click', () => {
      activeEditor.focus()
      document.execCommand(button.dataset.command, false)
      save()
    })
  })

  colorInput.addEventListener('input', () => {
    activeEditor.focus()
    document.execCommand('foreColor', false, colorInput.value)
    save()
  })

  fontSelect.addEventListener('change', () => {
    activeEditor.focus()
    document.execCommand('fontName', false, fontSelect.value)
    save()
  })

  sizeSelect.addEventListener('change', () => {
    activeEditor.focus()
    document.execCommand('fontSize', false, sizeSelect.value)
    save()
  })

  screen.querySelector('[data-action="link"]').addEventListener('click', () => {
    rememberSelection()
    const enteredUrl = window.prompt('Pega la dirección del enlace (https://...)')
    if (!enteredUrl) return
    try {
      const url = new URL(enteredUrl)
      if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) throw new Error('Protocolo no permitido.')
      activeEditor.focus()
      const selection = window.getSelection()
      if (savedRange) {
        selection.removeAllRanges()
        selection.addRange(savedRange)
      }
      if (selection.rangeCount && activeEditor.contains(selection.anchorNode) && !selection.isCollapsed) {
        document.execCommand('createLink', false, url.href)
      } else {
        const range = selection.rangeCount && activeEditor.contains(selection.anchorNode)
          ? selection.getRangeAt(0)
          : document.createRange()
        if (!selection.rangeCount || !activeEditor.contains(selection.anchorNode)) {
          range.selectNodeContents(activeEditor)
          range.collapse(false)
        }
        const link = document.createElement('a')
        link.href = url.href
        link.textContent = url.href
        range.insertNode(link)
        range.setStartAfter(link)
        range.collapse(true)
        selection.removeAllRanges()
        selection.addRange(range)
      }
      save()
    } catch (error) {
      setStatus('Escribe un enlace válido que empiece con https://')
    }
  })

  pageButtons.forEach((button) => {
    button.addEventListener('click', () => turnPage(currentPage + Number(button.dataset.pageDirection)))
  })

  screen.querySelector('[data-action="sticky"]').addEventListener('click', async () => {
    setStatus('Añadiendo nota adhesiva...', true)
    const offset = stickyNotesById.size
    try {
      const { data, error } = await supabase
        .from('notebook_sticky_notes')
        .insert({
          user_id: userId,
          page_number: currentPage,
          content: 'Escribe aquí tu recordatorio...',
          color: 'yellow',
          position_x: 6 + (offset * 13) % 62,
          position_y: 5 + (offset * 17) % 68
        })
        .select('id, content, color, position_x, position_y')
        .single()
      if (error) throw error
      stickyNotesById.set(data.id, data)
      stickyLayer.append(renderStickyNote(data))
      stickyLayer.querySelector(`[aria-label="Texto de la nota adhesiva"]`)?.focus()
      setStatus('Nota adhesiva añadida')
    } catch (error) {
      console.error('Error creando la nota adhesiva:', error)
      setStatus('No se pudo añadir la nota adhesiva.')
    }
  })

  screen.querySelector('.notebook-theme-toggle').addEventListener('click', toggleTheme)
  screen.querySelector('.notebook-customize-open').addEventListener('click', () => {
    customizeStatus.textContent = ''
    customizeDialog.showModal()
  })
  screen.querySelector('.customize-close').addEventListener('click', () => customizeDialog.close())
  customizeDialog.addEventListener('click', (event) => {
    if (event.target === customizeDialog) customizeDialog.close()
  })
  customizeForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(customizeForm).entries())
    const nextSettings = normalizeSettings(values)
    if (!nextSettings.coverTitle.trim()) {
      customizeStatus.textContent = 'Escribe un nombre para la portada.'
      return
    }
    const submitButton = customizeForm.querySelector('.customize-save')
    submitButton.disabled = true
    customizeStatus.textContent = 'Guardando diseño...'
    setStatus('Sincronizando personalización...', true)
    try {
      await writeNotebookSettings(userId, nextSettings)
      applyBookSettings(nextSettings)
      customizeStatus.textContent = 'Diseño guardado en tu cuenta.'
      setStatus('Diseño sincronizado')
    } catch (error) {
      console.error('Error guardando la personalización:', error)
      customizeStatus.textContent = 'No se pudo guardar el diseño. Inténtalo de nuevo.'
      setStatus('No se pudo sincronizar el diseño.')
    } finally {
      submitButton.disabled = false
    }
  })

  screen.querySelector('.notebook-code-open').addEventListener('click', () => {
    codeForm.reset()
    codeStatus.textContent = ''
    codeDialog.showModal()
  })
  screen.querySelector('.code-close').addEventListener('click', () => codeDialog.close())
  codeDialog.addEventListener('click', (event) => {
    if (event.target === codeDialog) codeDialog.close()
  })
  codeForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(codeForm).entries())
    const currentCode = String(values.currentCode || '')
    const newCode = String(values.newCode || '')
    const confirmCode = String(values.confirmCode || '')
    if (!/^\d{4}$/.test(currentCode) || !/^\d{4}$/.test(newCode)) {
      codeStatus.textContent = 'Los códigos deben tener exactamente 4 números.'
      return
    }
    if (newCode !== confirmCode) {
      codeStatus.textContent = 'La confirmación no coincide con el nuevo código.'
      return
    }

    const submitButton = codeForm.querySelector('.code-submit')
    submitButton.disabled = true
    codeStatus.innerHTML = '<span class="loading-spinner" aria-hidden="true"></span> Verificando y actualizando...'
    setStatus('Actualizando código de acceso...', true)
    try {
      const data = await invokeEdgeFunction('clever-handler', {
        action: 'change_access_code',
        current_code: currentCode,
        new_code: newCode
      })
      if (!data?.success) throw new Error(data?.error || 'No se pudo actualizar el código.')
      codeForm.reset()
      codeStatus.textContent = 'Código actualizado. Úsalo la próxima vez que ingreses.'
      setStatus('Código de acceso actualizado')
    } catch (error) {
      console.error('Error actualizando el código de acceso:', error)
      codeStatus.textContent = error.message || 'No se pudo actualizar el código.'
      setStatus('No se pudo cambiar el código.')
    } finally {
      submitButton.disabled = false
    }
  })

  screen.querySelector('[data-action="image"]').addEventListener('click', () => imageInput.click())
  screen.querySelector('[data-action="file"]').addEventListener('click', () => attachmentInput.click())
  imageInput.addEventListener('change', () => {
    for (const file of imageInput.files || []) insertFile(file, true)
    imageInput.value = ''
  })
  attachmentInput.addEventListener('change', () => {
    for (const file of attachmentInput.files || []) insertFile(file, false)
    attachmentInput.value = ''
  })

  activeEditor.addEventListener('input', save)
  activeEditor.addEventListener('paste', (event) => {
    const items = [...(event.clipboardData?.items || [])]
    const image = items.find((item) => item.type.startsWith('image/'))
    if (image) {
      const file = image.getAsFile()
      if (file) {
        event.preventDefault()
        insertFile(file, true)
      }
      return
    }

    const html = event.clipboardData?.getData('text/html')
    if (html) {
      event.preventDefault()
      document.execCommand('insertHTML', false, cleanEditorHtml(html))
      save()
    }
  })

  activeEditor.addEventListener('drop', (event) => {
    const files = [...(event.dataTransfer?.files || [])]
    if (!files.length) return
    event.preventDefault()
    for (const file of files) insertFile(file, file.type.startsWith('image/'))
  })

  screen.querySelector('.notebook-logout').addEventListener('click', async () => {
    setStatus('Cerrando sesión...', true)
    clearTimeout(saveTimer)
    try {
      await flushStickyNotes()
      await persist()
    } catch (error) {
      console.error('Error guardando antes de cerrar sesión:', error)
      setStatus('No se pudo guardar. No se cerró la sesión.')
      return
    }
    try {
      const { error } = await supabase.auth.signOut()
      if (error) throw error
    } catch (error) {
      console.error('Error cerrando sesión:', error)
      setStatus('No se pudo cerrar sesión. Inténtalo de nuevo.')
      return
    }
    screen.remove()
    activeEditor = null
    activeBlobUrls.forEach((url) => URL.revokeObjectURL(url))
    activeBlobUrls = []
  })

  async function loadNotebook() {
    let migrationWarning = ''
    try {
      await migrateLegacyNotebook(user, userId)
    } catch (error) {
      console.error('No se pudieron migrar las notas de este dispositivo:', error)
      migrationWarning = 'No se pudieron importar todas las notas locales.'
    }

    try {
      const [content, storedPageCount, settings] = await Promise.all([
        readNotebook(userId, currentPage),
        readPageCount(userId),
        readNotebookSettings(userId)
      ])
      const attachments = await readAttachments(userId, content)
      activeEditor.innerHTML = cleanEditorHtml(content)
      attachmentsById = new Map(attachments.map((attachment) => [attachment.id, attachment]))
      restoreAttachments(activeEditor)
      pageCount = Math.max(1, storedPageCount)
      applyBookSettings(settings || bookSettings)
      activeEditor.contentEditable = 'true'
      isLoadingPages = false
      updatePageNavigation()

      try {
        await loadStickyNotes(currentPage)
      } catch (error) {
        console.error('No se pudieron cargar las notas adhesivas:', error)
        setStatus('Cuaderno sincronizado; no se pudieron cargar las notas adhesivas.')
        return
      }

      setStatus(migrationWarning || 'Sincronizado con tu cuaderno en línea')
    } catch (error) {
      console.error('Error cargando la bitácora desde Supabase:', error)
      activeEditor.contentEditable = 'true'
      isLoadingPages = false
      updatePageNavigation()
      const detail = typeof error?.message === 'string' ? error.message : 'Error desconocido'
      setStatus(`No se pudo sincronizar: ${detail}`)
    }
  }

  loadNotebook()
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault()

  const user = selectedUser
  const code = codeInput.value.trim()

  if (!user || !/^\d{4}$/.test(code)) {
    message.textContent = 'Escribe tu código de 4 números.'
    return
  }

  isAuthenticating = true
  enterButton.disabled = true
  modal.querySelector('.close').disabled = true
  enterButton.innerHTML = '<span class="loading-spinner" aria-hidden="true"></span> Abriendo cuaderno...'
  message.innerHTML = '<span class="loading-spinner" aria-hidden="true"></span> Verificando tu acceso...'

  try {
    const data = await invokeEdgeFunction('clever-handler', {
      usuario: user,
      codigo: code
    })
    if (!data?.success || !data?.token_hash) {
      throw new Error(data?.error || 'No se pudo validar el acceso.')
    }

    const { data: authData, error: authError } = await supabase.auth.verifyOtp({
      token_hash: data.token_hash,
      type: 'magiclink'
    })

    if (authError) throw authError
    if (!authData.session) throw new Error('No se pudo crear la sesión.')

    const lockIcon = modal.querySelector('.modal-icon')
    lockIcon.textContent = '🔓'
    lockIcon.classList.add('unlocking')
    modal.classList.add('unlock-success')
    await new Promise((resolve) => setTimeout(resolve, 650))
    modal.classList.remove('active')
    codeInput.value = ''
    message.textContent = ''
    showNotebook(user, authData.session.user.id)
  } catch (error) {
    console.error('Error de acceso:', error)
    message.textContent = error.message || 'Ocurrió un error.'
  } finally {
    isAuthenticating = false
    enterButton.disabled = false
    enterButton.textContent = 'Open my notebook →'
    modal.querySelector('.close').disabled = false
    modal.classList.remove('unlock-success')
  }
})

modal.addEventListener('click', (event) => {
  if (event.target === modal) window.closeLogin()
})

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.closeLogin()
})
