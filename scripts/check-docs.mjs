import process from 'node:process'
import console from 'node:console'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { delimiter, dirname, resolve } from 'node:path'
import { chromium } from '@playwright/test'

// npm exec adds the pinned parser to PATH. Keep it out of the client and the application lockfile.
const parser = process.env.PATH.split(delimiter)
  .map((dir) => resolve(dir, '../mermaid/dist/mermaid.min.js'))
  .find((file) => existsSync(file))
if (!parser) throw new Error('Use npm run docs:check to load Mermaid')
const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(Boolean)
const paths = new Set(files.map((path) => resolve(path)))
const docs = files.filter((file) => file.endsWith('.md') && existsSync(file))
const slug = (heading) =>
  heading
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replaceAll(' ', '-')
const anchors = new Map()
const diagrams = []
const links = []
for (const file of docs) {
  const source = readFileSync(file, 'utf8').replace(
    /^\x60\x60\x60([^\n]*)\n([\s\S]*?)^\x60\x60\x60\s*$/gm,
    (_, lang, code) => {
      if (lang.trim() === 'mermaid') diagrams.push({ file, code })
      return ''
    },
  )
  anchors.set(
    resolve(file),
    new Set(Array.from(source.matchAll(/^#{1,6} +(.+)$/gm), (m) => slug(m[1]))),
  )
  for (const [, href] of source.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (href) links.push({ file, href })
  }
  for (const [, href] of source.matchAll(/(?:src|href)="([^"]+)"/g))
    links.push({ file, href })
}
const errors = []
for (const { file, href } of links) {
  if (/^(https?:|mailto:)/.test(href)) continue
  const [path, anchor] = decodeURIComponent(href).split('#')
  const target = path ? resolve(dirname(file), path) : resolve(file)
  if (
    !existsSync(target) ||
    (!paths.has(target) &&
      !files.some((f) => resolve(f).startsWith(target + '/'))) ||
    (anchor && !anchors.get(target)?.has(anchor))
  )
    errors.push(file + ' → ' + href)
}
if (!diagrams.length) throw new Error('No Mermaid blocks found')
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  await page.route('**/*', (r) => r.abort())
  await page.addScriptTag({ path: parser })
  for (const [i, { file, code }] of diagrams.entries()) {
    try {
      await page.evaluate(
        async ({ code, i }) => {
          globalThis.mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
          })
          await globalThis.mermaid.render('diagram' + i, code)
        },
        { code, i },
      )
    } catch (error) {
      errors.push(file + ' ' + error.message)
    }
  }
} finally {
  await browser.close()
}
console.log(
  docs.length +
    ' Markdown files, ' +
    links.filter(({ href }) => !/^https?:/.test(href)).length +
    ' local references, ' +
    diagrams.length +
    ' diagrams',
)
if (errors.length) throw new Error(errors.join('\n'))
