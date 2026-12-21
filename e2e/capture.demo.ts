import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdir, copyFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { instrument, movie } from './transfer-probe'

const assets = resolve('docs/assets')
const desktop = { width: 1280, height: 820 }
const action = (p: Page, name: string) =>
  p.getByRole('button', { name, exact: true })
const snap = async (p: Page, name: string) => {
  await p.mouse.move(0, 0)
  await p.evaluate(() => document.fonts.ready.then(() => true))
  await p.screenshot({
    path: resolve(assets, name + '.jpg'),
    quality: 85,
    animations: 'disabled',
  })
}
const ffmpeg = (args: string[]) =>
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args])
test.use({
  launchOptions: {
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--allow-loopback-in-peer-connection',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
    ],
  },
})
test('capture two disposable sessions', async ({ browser }, info) => {
  test.setTimeout(120000)
  await mkdir(assets, { recursive: true })
  const contexts = await Promise.all(
    [0, 1].map(() =>
      browser.newContext({
        viewport: desktop,
        reducedMotion: 'reduce',
        baseURL: 'http://127.0.0.1:4173',
      }),
    ),
  )
  try {
    const [a, b] = await Promise.all(
      contexts.map(async (c) => {
        await c.grantPermissions(['local-network-access'])
        await c.addInitScript(instrument)
        return c.newPage()
      }),
    )
    await a.goto('/')
    await expect(a).toHaveTitle('Foyer — Watch and listen together')
    await expect(a.getByRole('link', { name: 'Foyer home' })).toHaveText(
      'foyer',
    )
    await expect(action(a, 'Create room')).toBeVisible()
    await a.waitForTimeout(550)
    console.log(
      'Chromium',
      browser.version(),
      'DOMContentLoaded ms',
      await a.evaluate(
        () =>
          (
            performance.getEntriesByType(
              'navigation',
            )[0] as PerformanceNavigationTiming
          ).domContentLoadedEventEnd,
      ),
    )
    await snap(a, 'landing')
    await a.setViewportSize({ width: 1280, height: 640 })
    await snap(a, 'social')
    await a.setViewportSize({ width: 1200, height: 630 })
    await a.screenshot({
      path: resolve('apps/web/public/share.jpg'),
      quality: 85,
      animations: 'disabled',
    })
    await a.setViewportSize(desktop)
    await a.getByLabel('Your name').fill('Rin')
    await expect(action(a, 'Create room')).toBeEnabled()
    await snap(a, 'create')
    await action(a, 'Create room').click()
    await expect(action(a, 'Leave room')).toBeVisible()
    await b.goto(a.url())
    await b.getByLabel('Your name').fill('Kai')
    await expect(action(b, 'Join room')).toBeEnabled()
    await snap(b, 'join')
    await action(b, 'Join room').click()
    await expect(a.locator('.participant-list li')).toHaveCount(2)
    await snap(a, 'room')
    await action(a, 'People in this room').click()
    await snap(a, 'people')
    await a.keyboard.press('Escape')
    const path = await movie(
      info.outputPath('Night train.mp4'),
      12,
      false,
      'apps/web/public/tokyo.mp4',
    )
    const start = Date.now()
    await a.getByLabel('Choose or replace local video').setInputFiles(path)
    await expect(a.locator('.local-readiness strong')).toHaveText('Ready')
    console.log('Selection to ready ms', Date.now() - start)
    await expect(action(b, 'Request video')).toBeVisible()
    await snap(b, 'selection')
    await action(a, 'Share video').click()
    const send = action(a, 'Send video · Night train.mp4')
    await expect(send).toBeEnabled()
    await snap(a, 'sharing')
    await send.click()
    await action(b, 'File transfers').click()
    await expect(action(b, 'Accept')).toBeVisible()
    await snap(b, 'offer')
    await b.evaluate(() => {
      window.rtcTest.delay = 350
    })
    await action(b, 'Accept').click()
    await expect
      .poll(() => b.evaluate(() => window.rtcTest.acks))
      .toBeGreaterThan(3 * 1048576)
    await snap(b, 'active')
    await action(b, 'Pause').click()
    await expect(b.locator('.transfer-row [role=status]')).toHaveText('Paused')
    await snap(b, 'paused')
    await action(b, 'Resume').click()
    await expect(action(b, 'Pause')).toBeVisible()
    await b.evaluate(() => window.rtcTest.channels.at(-1)?.close())
    await expect(b.locator('.transfer-row [role=status]')).toHaveText(
      'Reconnecting',
      { timeout: 4000 },
    )
    await snap(b, 'recovery')
    await expect(b.locator('.transfer-row [role=status]')).toHaveText(
      'Completed',
      { timeout: 30000 },
    )
    await snap(b, 'complete')
    await b
      .locator('.transfer-row')
      .getByRole('button', { name: 'Prepare video' })
      .click()
    await action(a, 'Close transfers').click()
    await expect(a.getByLabel('Video ready', { exact: true })).toHaveCount(2)
    for (const p of [a, b]) {
      const summary = p.getByText('Subtitles & appearance', { exact: true })
      await summary.click()
      await p
        .getByLabel('Choose local subtitle file', { exact: true })
        .setInputFiles('apps/web/public/tokyo.vtt')
      await expect(p.locator('.local-readiness')).toContainText(
        'Subtitles ready',
      )
      if (p === a) {
        await p.locator('.caption-settings').scrollIntoViewIfNeeded()
        await snap(p, 'subtitles')
      }
      await summary.click()
      await p.evaluate(() => window.scrollTo(0, 0))
    }
    const slider = a.getByRole('slider', { name: 'Seek playback' })
    await slider.fill('5')
    await slider.dispatchEvent('pointerup')
    await action(a, 'Play playback').click()
    await expect
      .poll(() =>
        b.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime),
      )
      .toBeGreaterThan(5.3)
    await snap(a, 'watch')
    await action(a, 'Focus mode').click()
    await snap(a, 'expanded')
    await a.keyboard.press('Escape')
    for (const p of [a, b]) {
      await p.setViewportSize({ width: 720, height: 660 })
      await p.mouse.move(0, 0)
    }
    await a.locator('.watch-heading h2').click()
    await a.mouse.move(0, 0)
    const times: number[] = []
    const t0 = Date.now()
    for (let n = 0; n < 36; n++) {
      await new Promise((r) =>
        setTimeout(r, Math.max(0, t0 + (n * 1000) / 6 - Date.now())),
      )
      if (n === 18) {
        await slider.fill('13')
        await slider.dispatchEvent('pointerup')
      }
      const [x, y] = await Promise.all(
        [a, b].map(async (p, i) => {
          const t = await p
            .locator('video')
            .evaluate((v: HTMLVideoElement) => v.currentTime)
          await p.screenshot({
            path: info.outputPath(i + '-' + n + '.jpg'),
            quality: 88,
          })
          return t
        }),
      )
      times.push(Math.abs(x - y))
    }
    console.log(
      'Pair delta median ms',
      Math.round(times.sort((x, y) => x - y)[18] * 1000),
      'max ms',
      Math.round(times.at(-1)! * 1000),
      'capture ms',
      Date.now() - t0,
    )
    const out = resolve(assets, 'together.mp4')
    ffmpeg([
      '-framerate',
      '6',
      '-i',
      info.outputPath('0-%d.jpg'),
      '-framerate',
      '6',
      '-i',
      info.outputPath('1-%d.jpg'),
      '-filter_complex',
      'hstack=inputs=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '24',
      '-movflags',
      '+faststart',
      out,
    ])
    ffmpeg([
      '-i',
      out,
      '-filter_complex',
      'fps=4,scale=864:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer',
      resolve(assets, 'together.gif'),
    ])
    await copyFile(info.outputPath('0-3.jpg'), resolve(assets, 'host.jpg'))
    for (const width of [375, 390, 768, 1024, 1280, 1440, 1920]) {
      await b.setViewportSize({ width, height: width < 500 ? 844 : 900 })
      await b.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolve(true)),
            ),
          ),
      )
      expect(await b.evaluate(() => document.documentElement.scrollWidth)).toBe(
        width,
      )
      if (width === 390) await snap(b, 'mobile')
      else
        await b.screenshot({ path: info.outputPath('watch-' + width + '.jpg') })
    }
  } finally {
    await Promise.all(contexts.map((c) => c.close()))
  }
})
