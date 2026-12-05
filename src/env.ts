// Imported first so it runs before rebrowser-puppeteer-core is loaded (ES module imports are evaluated in order).
process.env.REBROWSER_PATCHES_RUNTIME_FIX_MODE ??= 'addBinding'
export {}
