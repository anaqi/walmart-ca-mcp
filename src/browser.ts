// One long-lived Chrome on a persistent profile, shared by all tool calls.
//
// Why this shape:
// - rebrowser-puppeteer-core patches the CDP "Runtime.enable" leak that bot checks look for. With stock puppeteer,
//   Walmart.ca answers the first search with a "Press & Hold" challenge; with the patch it does not.
// - A persistent profile keeps cookies (including the bot-check ones) between calls and restarts, so the site sees
//   one returning browser instead of a new one per request.
// - Chrome is closed after a quiet period to free memory and relaunched on demand with the same profile.

import './env.js' // sets the rebrowser patch mode before the library loads
import fs from 'fs'
import path from 'path'
import puppeteer, { type Browser, type Page } from 'rebrowser-puppeteer-core'
import { CHROME_PATH, DEBUG_DIR, HEADLESS, IDLE_CLOSE_MS, NAV_TIMEOUT_MS, PROFILE_DIR } from './config.js'

export class ChallengeError extends Error {
  constructor(url: string) {
    super(
      `Walmart.ca showed its "Press & Hold" bot check on ${url}. ` +
        'Open the same profile in a visible browser (npm run login) and complete it once, then retry. ' +
        'Making fewer requests in a short time also helps.'
    )
    this.name = 'ChallengeError'
  }
}

let shared: Promise<Browser> | null = null
let closing: Promise<void> | null = null
let lastUsed = Date.now()
let openPages = 0
let idleTimer: NodeJS.Timeout | null = null
const LEAKED_PAGE_MS = 30 * 60 * 1000

function findChrome(): string {
  if (CHROME_PATH) return CHROME_PATH
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ]
  const found = candidates.find(p => fs.existsSync(p))
  if (!found) throw new Error('Chrome not found. Set CHROME_PATH to a Chrome or Chromium binary.')
  return found
}

export async function launchBrowser(): Promise<Browser> {
  fs.mkdirSync(PROFILE_DIR, { recursive: true, mode: 0o700 })
  // Leftover lock files from a crash stop Chrome from opening the profile.
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try {
      fs.rmSync(path.join(PROFILE_DIR, f), { force: true })
    } catch {}
  }
  const browser = await puppeteer.launch({
    headless: HEADLESS,
    executablePath: findChrome(),
    userDataDir: PROFILE_DIR,
    defaultViewport: null,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--password-store=basic', '--window-size=1366,900'],
    ignoreDefaultArgs: ['--enable-automation'],
  })
  browser.on('disconnected', () => {
    if (closing) return
    shared = null
    openPages = 0
    console.error('[walmart] Chrome disconnected; it will relaunch on the next request')
  })
  return browser
}

async function closeShared(reason: string) {
  const pending = shared
  if (!pending) return
  shared = null
  openPages = 0
  closing = (async () => {
    try {
      await (await pending).close() // graceful, so cookies are written to the profile
      console.error(`[walmart] Closed Chrome (${reason})`)
    } catch (e: any) {
      console.error(`[walmart] Closing Chrome failed: ${e?.message || e}`)
    } finally {
      closing = null
    }
  })()
  await closing
}

function watchIdle() {
  if (idleTimer || !(IDLE_CLOSE_MS > 0)) return
  idleTimer = setInterval(() => {
    if (!shared || closing) return
    const idle = Date.now() - lastUsed
    if ((openPages === 0 && idle >= IDLE_CLOSE_MS) || idle >= Math.max(LEAKED_PAGE_MS, IDLE_CLOSE_MS)) {
      void closeShared(`idle ${Math.round(idle / 60000)} min`)
    }
  }, Math.min(60 * 1000, IDLE_CLOSE_MS))
  idleTimer.unref()
}

async function getBrowser(): Promise<Browser> {
  lastUsed = Date.now()
  // Never start a second Chrome on the profile while the previous one is still closing.
  while (closing) await closing
  if (!shared) {
    shared = launchBrowser().catch(e => {
      shared = null
      throw e
    })
    watchIdle()
  }
  return shared
}

/** Run fn with a fresh tab in the shared browser; the tab is always closed afterwards. */
export async function withPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
  const browser = await getBrowser()
  const page = await browser.newPage()
  openPages++
  try {
    page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS)
    return await fn(page)
  } finally {
    openPages = Math.max(0, openPages - 1)
    lastUsed = Date.now()
    await page.close().catch(() => {})
  }
}

export async function shutdown() {
  if (idleTimer) clearInterval(idleTimer)
  await closeShared('shutdown')
}

/** True when the page is Walmart's HUMAN / PerimeterX "Press & Hold" challenge. */
export async function isChallenge(page: Page): Promise<boolean> {
  return page
    .evaluate(() => {
      if (document.querySelector('#px-captcha, iframe[src*="px-cdn"], iframe[src*="px-cloud"]')) return true
      const text = document.body?.innerText || ''
      return /robot or human|press (&|and) hold|like real shoppers, not robots/i.test(text)
    })
    .catch(() => false)
}

export async function saveDebug(page: Page, label: string) {
  if (!DEBUG_DIR) return
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true, mode: 0o700 })
    const base = path.join(DEBUG_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-${label}`)
    await page.screenshot({ path: `${base}.png` })
    fs.writeFileSync(`${base}.html`, await page.content(), { mode: 0o600 })
  } catch {}
}

/**
 * Open url and return the page's embedded Next.js data. Throws ChallengeError on the bot check.
 * Waits a moment after load, as a person would, which also lets the bot-check script settle.
 */
export async function loadNextData(page: Page, url: string): Promise<any> {
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  for (let i = 0; i < 20; i++) {
    if (await isChallenge(page)) {
      await saveDebug(page, 'challenge')
      throw new ChallengeError(url)
    }
    const raw = await page.evaluate(() => document.getElementById('__NEXT_DATA__')?.textContent || null).catch(() => null)
    if (raw) {
      await new Promise(r => setTimeout(r, 800 + Math.random() * 1200))
      return JSON.parse(raw)
    }
    await new Promise(r => setTimeout(r, 500))
  }
  await saveDebug(page, 'no-data')
  throw new Error(`No page data found on ${page.url()} (the page layout may have changed)`)
}
