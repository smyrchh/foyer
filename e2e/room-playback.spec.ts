import { silentWav } from './quiet'
import {
  test as base,
  expect,
  type Page,
  type BrowserContext,
} from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { io } from 'socket.io-client'
import type {
  FeatureAck,
  RoomAck,
  PlaybackSyncResponse,
} from '@foyer/contracts'

const videoFile = resolve('e2e/fixtures/sample.webm')
const captionsFile = resolve('e2e/fixtures/captions.srt')

const test = base.extend<{
  participants: (count?: number, touch?: boolean) => Promise<Page[]>
}>({
  participants: async ({ browser }, use, testInfo) => {
    const contexts: BrowserContext[] = []
    const pageErrors: string[] = []
    await use(async (count = 2, touch = false) => {
      const pages: Page[] = []
      for (let i = 0; i < count; i++) {
        const context = await browser.newContext({
          baseURL: 'http://127.0.0.1:4173',
          reducedMotion: 'reduce',
          hasTouch: touch,
          isMobile: touch,
        })
        contexts.push(context)
        const page = await context.newPage()
        page.on('pageerror', (error) => pageErrors.push(error.message))
        pages.push(page)
      }
      return pages
    })
    try {
      if (testInfo.status !== testInfo.expectedStatus) {
        for (const [index, context] of contexts.entries()) {
          const page = context.pages()[0]
          if (page && !page.isClosed())
            await testInfo.attach(`participant-${index + 1}`, {
              body: await page.screenshot(),
              contentType: 'image/png',
            })
        }
      }
      expect(pageErrors, 'uncaught browser errors').toEqual([])
    } finally {
      await Promise.all(contexts.map((context) => context.close()))
    }
  },
})
async function create(host: Page) {
  await host.goto('/')
  await host.getByLabel('Your name').fill('Host')
  await host.getByRole('button', { name: 'Create room', exact: true }).click()
  await expect(host.getByRole('button', { name: 'Leave room' })).toBeVisible()
  return host.url()
}
async function join(page: Page, url: string, name = 'Viewer') {
  await page.goto(url)
  await page.getByLabel('Your name').fill(name)
  await page.getByRole('button', { name: 'Join room', exact: true }).click()
}
async function ready(page: Page) {
  await expect(page.locator('.local-readiness strong')).toHaveText('Ready')
}
async function load(host: Page, viewer: Page) {
  await host
    .getByLabel('Choose or replace local video')
    .setInputFiles(videoFile)
  await ready(host)
  await viewer.getByLabel('Choose your local copy').setInputFiles(videoFile)
  await ready(viewer)
  await expect(host.getByLabel('Video ready', { exact: true })).toHaveCount(2)
}
const position = (page: Page) =>
  page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)
async function seek(host: Page, seconds: number) {
  const slider = host.getByRole('slider', { name: 'Seek playback' })
  await slider.fill(String(seconds))
  await slider.dispatchEvent('pointerup')
}
async function seekAcrossSync(host: Page, seconds: number) {
  const slider = host.getByRole('slider', { name: 'Seek playback' })
  await slider.dispatchEvent('pointerdown', {
    pointerId: 1,
    pointerType: 'mouse',
  })
  await slider.fill(String(seconds))
  // The room sends periodic playback snapshots every five seconds.
  await host.waitForTimeout(5500)
  await slider.dispatchEvent('pointerup', {
    pointerId: 1,
    pointerType: 'mouse',
  })
}

test('temporary network loss reconnects and preserves the selected local file', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  const source = await viewer.locator('video').getAttribute('src')
  await viewer.context().setOffline(true)
  try {
    await expect(viewer.locator('.lobby-actions')).toContainText(
      'Reconnecting',
      { timeout: 40_000 },
    )
    await seek(host, 16)
  } finally {
    await viewer.context().setOffline(false)
  }
  await expect(viewer.locator('.lobby-actions')).toContainText('Connected', {
    timeout: 15_000,
  })
  await ready(viewer)
  await expect(viewer.locator('video')).toHaveAttribute('src', source!)
  await expect
    .poll(async () => Math.abs((await position(viewer)) - 16))
    .toBeLessThan(0.5)
})

test('two independent users match files and synchronize play, pause, seek and unchanged-revision drift', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  await expect(
    viewer.getByRole('slider', { name: 'Seek playback' }),
  ).toBeDisabled()
  await expect(
    viewer.getByRole('button', { name: 'Play playback', exact: true }),
  ).toHaveCount(0)
  await host.getByRole('button', { name: 'Play playback', exact: true }).click()
  for (const page of [host, viewer]) {
    await expect
      .poll(() =>
        page
          .locator('video')
          .evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0.5),
      )
      .toBe(true)
  }
  await viewer.locator('video').evaluate((v: HTMLVideoElement) => {
    v.currentTime += 4
  })
  await expect
    .poll(
      async () => Math.abs((await position(host)) - (await position(viewer))),
      { timeout: 12_000 },
    )
    .toBeLessThan(1)
  await host
    .getByRole('button', { name: 'Pause playback', exact: true })
    .click()
  for (const page of [host, viewer])
    await expect
      .poll(() =>
        page.locator('video').evaluate((v: HTMLVideoElement) => v.paused),
      )
      .toBe(true)
  await seek(host, 18)
  for (const page of [host, viewer])
    await expect
      .poll(async () => Math.abs((await position(page)) - 18))
      .toBeLessThan(0.5)
  await seekAcrossSync(host, 27)
  for (const page of [host, viewer])
    await expect
      .poll(async () => Math.abs((await position(page)) - 27))
      .toBeLessThan(0.5)
  await seekAcrossSync(host, 3)
  for (const page of [host, viewer])
    await expect
      .poll(async () => Math.abs((await position(page)) - 3))
      .toBeLessThan(0.5)
})

test('missing, unsupported, mismatched and corrupt files do not become ready; matching renamed copy recovers', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await host
    .getByLabel('Choose or replace local video')
    .setInputFiles(videoFile)
  await ready(host)
  await expect(viewer.locator('.local-readiness strong')).not.toHaveText(
    'Ready',
  )
  await expect(viewer.locator('video')).toHaveCount(0)
  const input = viewer.getByLabel('Choose your local copy')
  await input.setInputFiles({
    name: 'wrong.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('not video'),
  })
  await expect(viewer.locator('.local-readiness strong')).toHaveText(
    'Unsupported media',
  )
  await expect(
    viewer.getByText('Unsupported video container.', { exact: false }),
  ).toBeVisible()
  const bytes = await readFile(videoFile)
  await input.setInputFiles({
    name: 'different.webm',
    mimeType: 'video/webm',
    buffer: Buffer.concat([bytes, Buffer.from('different')]),
  })
  await expect(viewer.locator('.local-readiness strong')).toHaveText(
    'File mismatch',
  )
  await expect(
    viewer.getByText('File sizes differ.', { exact: false }),
  ).toBeVisible()
  await input.setInputFiles({
    name: 'broken.webm',
    mimeType: 'video/webm',
    buffer: Buffer.from('broken container'),
  })
  await expect(viewer.locator('.local-readiness strong')).toHaveText(
    'Unsupported media',
  )
  await expect(
    viewer.getByText('Cannot read the media container.', { exact: false }),
  ).toBeVisible()
  await input.setInputFiles({
    name: 'renamed.webm',
    mimeType: 'video/webm',
    buffer: bytes,
  })
  await ready(viewer)
})

test('invalid subtitles stay outside fullscreen and clear on dismissal, timeout or retry', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  for (const page of [host, viewer])
    await page.getByText('Subtitles & appearance', { exact: true }).click()
  const picker = (p: Page) =>
    p.getByLabel('Choose local subtitle file', { exact: true })
  await picker(host).setInputFiles(captionsFile)
  await expect(viewer.locator('.subtitle-heading')).toContainText(
    'captions.srt',
  )
  const wrong = {
    name: 'invalid.srt',
    mimeType: 'text/plain',
    buffer: Buffer.from('bad'),
  }
  const problem = viewer.getByText(/without a cue timestamp/)
  await picker(viewer).setInputFiles(wrong)
  await expect(problem).toBeVisible()
  await expect(viewer.locator('.film-shell [role=alert]')).toHaveCount(0)
  await viewer.getByRole('button', { name: 'Dismiss subtitle error' }).click()
  await expect(problem).toHaveCount(0)
  await picker(viewer).setInputFiles(wrong)
  await expect(problem).toBeVisible()
  await viewer.getByRole('button', { name: 'Fullscreen', exact: true }).click()
  await expect(viewer.locator('.film-shell:fullscreen')).toBeVisible()
  await expect(viewer.locator(':fullscreen [role=alert]')).toHaveCount(0)
  await expect(problem).toHaveCount(0, { timeout: 8000 })
  await viewer.evaluate(() => document.exitFullscreen())
  await picker(viewer).setInputFiles(wrong)
  await expect(problem).toBeVisible()
  await picker(viewer).setInputFiles(captionsFile)
  await expect(viewer.locator('.local-readiness')).toContainText(
    'Subtitles ready',
  )
  await expect(problem).toHaveCount(0)
})

test('native subtitle cues match on both decoders and mismatch is recoverable', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  for (const page of [host, viewer])
    await page.getByText('Subtitles & appearance', { exact: true }).click()
  await host
    .getByLabel('Choose local subtitle file', { exact: true })
    .setInputFiles(captionsFile)
  await expect(host.locator('.local-readiness')).toContainText(
    'Subtitles ready',
  )
  await viewer
    .getByLabel('Choose local subtitle file', { exact: true })
    .setInputFiles({
      name: 'wrong.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from('1\n00:00:00,000 --> 00:00:14,000\nWrong words\n'),
    })
  await expect(viewer.locator('.local-readiness')).toContainText(
    'Subtitles mismatch',
  )
  const mismatch = viewer.getByText(/Subtitle files differ/)
  await expect(mismatch).toBeVisible()
  await expect(viewer.locator('.film-shell [role=alert]')).toHaveCount(0)
  await viewer.getByRole('button', { name: 'Dismiss subtitle error' }).click()
  await expect(mismatch).toHaveCount(0)
  await viewer
    .getByLabel('Choose local subtitle file', { exact: true })
    .setInputFiles(captionsFile)
  await expect(viewer.locator('.local-readiness')).toContainText(
    'Subtitles ready',
  )
  const captions = viewer.getByRole('button', { name: 'Toggle captions' })
  await expect(captions).toHaveAttribute('aria-pressed', 'true')
  await captions.click()
  await expect(captions).toHaveAttribute('aria-pressed', 'false')
  await expect(
    host.getByRole('button', { name: 'Toggle captions' }),
  ).toHaveAttribute('aria-pressed', 'true')
  await captions.click()
  await viewer.locator('.film-shell').focus()
  await viewer.keyboard.press('c')
  await expect
    .poll(() =>
      viewer
        .locator('video')
        .evaluate((v: HTMLVideoElement) => v.textTracks[0]?.mode),
    )
    .toBe('disabled')
  await viewer.keyboard.press('c')
  await viewer.keyboard.press(']')
  await expect(viewer.locator('.subtitle-offset strong')).toHaveText('+0.25 s')
  await viewer.keyboard.press('[')
  await expect(viewer.locator('.subtitle-offset strong')).toHaveText('0 s')
  for (const [seconds, cue] of [
    [3, 'first cue'],
    [18, 'second cue'],
  ] as const) {
    await seek(host, seconds)
    for (const page of [host, viewer]) {
      await expect
        .poll(() =>
          page.locator('video').evaluate((v: HTMLVideoElement) =>
            Array.from(v.textTracks[0]?.activeCues ?? [])
              .map((c) => (c as VTTCue).text)
              .join(' '),
          ),
        )
        .toContain(cue)
    }
  }
})

test('refresh reconnects the same identity, requires local reselection, transfers host and closes an empty room', async ({
  participants,
}) => {
  const [host, viewer, outsider] = await participants(3)
  const url = await create(host)
  await join(viewer, url)
  await load(host, viewer)
  await seek(host, 12)
  await viewer.reload()
  await expect(viewer.getByRole('button', { name: 'Leave room' })).toBeVisible()
  await expect(viewer.locator('.participant-list li')).toHaveCount(2)
  await expect(viewer.locator('video')).toHaveCount(0)
  await viewer.getByLabel('Choose your local copy').setInputFiles(videoFile)
  await ready(viewer)
  await expect
    .poll(async () => Math.abs((await position(viewer)) - 12))
    .toBeLessThan(0.5)
  await host.getByRole('button', { name: 'Leave room' }).click()
  await expect(viewer.locator('.participant-list li')).toHaveCount(1)
  await expect(
    viewer.getByRole('button', { name: 'Play playback', exact: true }),
  ).toBeEnabled()
  await viewer
    .getByRole('button', { name: 'Play playback', exact: true })
    .click()
  await expect
    .poll(() =>
      viewer.locator('video').evaluate((v: HTMLVideoElement) => !v.paused),
    )
    .toBe(true)
  await viewer.getByRole('button', { name: 'Leave room' }).click()
  await expect(viewer.locator('video')).toHaveCount(0)
  await join(outsider, url, 'Late')
  await expect(outsider.getByRole('alert')).toContainText('closed')
})

test('three seats are enforced and unknown rooms fail clearly', async ({
  participants,
}) => {
  const [host, viewer, third, fourth] = await participants(4)
  const url = await create(host)
  await join(viewer, url)
  await join(third, url, 'Third')
  await expect(host.locator('.participant-list li')).toHaveCount(3)
  await join(fourth, url, 'Fourth')
  await expect(fourth.getByRole('alert')).toContainText('full')
  await expect(fourth.getByRole('button', { name: 'Leave room' })).toHaveCount(
    0,
  )
  await fourth.goto('/room/00000000-0000-4000-8000-000000000001')
  await fourth.getByLabel('Your name').fill('Fourth')
  await fourth.getByRole('button', { name: 'Join room', exact: true }).click()
  await expect(fourth.getByRole('alert')).toContainText('could not be found')
})

test('server rejects unauthenticated, outside-room and non-host commands', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  const url = await create(host)
  await join(viewer, url)
  await load(host, viewer)
  const roomId = new URL(url).pathname.split('/')[2]
  const token = await viewer.evaluate(() => {
    const key = Object.keys(localStorage).find((k) =>
      /^sb-.*-auth-token$/.test(k),
    )!
    return JSON.parse(localStorage.getItem(key)!).access_token as string
  })
  const invalid = io('http://127.0.0.1:4311', {
    auth: { token: 'invalid-e2e-token' },
    reconnection: false,
  })
  try {
    const message = await new Promise<string>((resolve) =>
      invalid.once('connect_error', (error) => resolve(error.message)),
    )
    expect(message).toBe('UNAUTHENTICATED')
  } finally {
    invalid.disconnect()
  }
  const socket = io('http://127.0.0.1:4311', {
    auth: { token },
    reconnection: false,
  })
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('connect_error', reject)
    })
    const rejected: FeatureAck<unknown> = await socket
      .timeout(5000)
      .emitWithAck('playback:command', {
        roomId,
        mediaId: '00000000-0000-4000-8000-000000000001',
        expectedRevision: 1,
        action: 'pause',
        positionSeconds: 0,
      })
    expect(rejected).toMatchObject({
      ok: false,
      error: { code: 'NOT_IN_ROOM' },
    })
    const joined: RoomAck = await socket
      .timeout(5000)
      .emitWithAck('room:join', { roomId, username: 'Viewer' })
    expect(joined.ok).toBe(true)
    const response = new Promise<PlaybackSyncResponse>((resolve) =>
      socket.once('playback:sync-response', resolve),
    )
    socket.emit('playback:sync', { roomId, clientSentAt: Date.now() })
    const { playback } = await response
    const denied: FeatureAck<unknown> = await socket
      .timeout(5000)
      .emitWithAck('playback:command', {
        roomId,
        mediaId: playback.mediaId,
        expectedRevision: playback.revision,
        action: 'play',
        positionSeconds: 0,
      })
    expect(denied).toMatchObject({ ok: false, error: { code: 'NOT_HOST' } })
    await expect
      .poll(() =>
        host.locator('video').evaluate((v: HTMLVideoElement) => v.paused),
      )
      .toBe(true)
  } finally {
    socket.disconnect()
  }
})

test('matching original MKV files and captions survive a backend crash', async ({
  participants,
  request,
}) => {
  const [host, viewer] = await participants()
  await withoutNativeMkv(viewer)
  await join(viewer, await create(host))
  const mkv = resolve('e2e/fixtures/sample.mkv')
  await host.getByLabel('Choose or replace local video').setInputFiles(mkv)
  await ready(host)
  await viewer.getByLabel('Choose your local copy').setInputFiles(mkv)
  await ready(viewer)
  for (const page of [host, viewer]) {
    await page.getByText('Subtitles & appearance', { exact: true }).click()
    await page
      .getByLabel('Choose local subtitle file', { exact: true })
      .setInputFiles(captionsFile)
    await expect(page.locator('.local-readiness')).toContainText(
      'Subtitles ready',
    )
  }
  const urls = await Promise.all(
    [host, viewer].map((page) => page.locator('video').getAttribute('src')),
  )
  await seek(host, 16)
  await host.getByRole('button', { name: 'Play playback', exact: true }).click()
  await expect.poll(() => position(viewer)).toBeGreaterThan(16.5)
  expect((await request.post('http://127.0.0.1:4312/restart')).ok()).toBe(true)
  for (const [index, page] of [host, viewer].entries()) {
    await expect(page.locator('.lobby-actions')).toContainText('Connected', {
      timeout: 20000,
    })
    await ready(page)
    await expect(page.locator('video')).toHaveAttribute('src', urls[index]!)
    await expect.poll(() => position(page)).toBeGreaterThan(17)
    await expect
      .poll(() =>
        page.locator('video').evaluate((v: HTMLVideoElement) =>
          Array.from(v.textTracks[0]?.activeCues ?? [])
            .map((c) => (c as VTTCue).text)
            .join(' '),
        ),
      )
      .toContain('second cue')
  }
  await expect
    .poll(async () =>
      Math.abs((await position(host)) - (await position(viewer))),
    )
    .toBeLessThan(1)
  await host
    .getByRole('button', { name: 'Pause playback', exact: true })
    .click()
  await expect
    .poll(() =>
      viewer.locator('video').evaluate((v: HTMLVideoElement) => v.paused),
    )
    .toBe(true)
  await seek(host, 5)
  await expect.poll(() => position(viewer)).toBeCloseTo(5, 0)
  // Refresh loses browser file handles, but matching reselection must not replace
  // the recovered room media or reset its canonical position.
  await host.reload()
  await expect(host.locator('.lobby-actions')).toContainText('Connected')
  await host.getByLabel('Choose or replace local video').setInputFiles(mkv)
  await ready(host)
  await expect.poll(() => position(host)).toBeCloseTo(5, 0)
  await expect.poll(() => position(viewer)).toBeCloseTo(5, 0)
})

for (const format of ['mp4', 'mkv', 'streamed mkv']) {
  test(`two local ${format} decoders produce frames after multi-minute seeks`, async ({
    participants,
  }) => {
    const [host, viewer] = await participants()
    if (format === 'streamed mkv') await withoutNativeMkv(viewer)
    await join(viewer, await create(host))
    const file = resolve(
      `e2e/fixtures/seek-six-minutes.${format === 'streamed mkv' ? 'mkv' : format}`,
    )
    await host.getByLabel('Choose or replace local video').setInputFiles(file)
    await ready(host)
    await viewer.getByLabel('Choose your local copy').setInputFiles(file)
    await ready(viewer)
    await host
      .getByRole('button', { name: 'Play playback', exact: true })
      .click()
    for (const target of [310, 12]) {
      // Arm observers before the command. currentTime changes before decode has finished.
      await Promise.all(
        [host, viewer].map((page) =>
          page.locator('video').evaluate((v: HTMLVideoElement) => {
            delete v.dataset.seekFrame
            v.addEventListener(
              'seeked',
              () => {
                v.requestVideoFrameCallback((_, frame) => {
                  v.dataset.seekFrame = String(frame.mediaTime)
                })
              },
              { once: true },
            )
          }),
        ),
      )
      const slider = host.getByRole('slider', { name: 'Seek playback' })
      await slider.hover()
      const bounds = (await slider.boundingBox())!
      await host.mouse.move(
        bounds.x + bounds.width * (target / 360),
        bounds.y + bounds.height / 2,
      )
      await host.mouse.down()
      const requested = Number(await slider.inputValue())
      await host.mouse.up()
      // Native range thumbs reduce the usable track width slightly.
      expect(Math.abs(requested - target)).toBeLessThan(10)
      for (const page of [host, viewer]) {
        await expect
          .poll(() =>
            page
              .locator('video')
              .evaluate(
                (v: HTMLVideoElement, t) =>
                  !v.seeking &&
                  !v.paused &&
                  Math.abs(Number(v.dataset.seekFrame) - t) < 3,
                requested,
              ),
          )
          .toBe(true)
      }
    }
  })
}

test('a two-minute timeline seek moves both players even if the initiator is waiting', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  const movie = resolve('e2e/fixtures/seek-six-minutes.mp4')
  await host.getByLabel('Choose or replace local video').setInputFiles(movie)
  await ready(host)
  await viewer.getByLabel('Choose your local copy').setInputFiles(movie)
  await ready(viewer)
  await expect(host.getByLabel('Video ready', { exact: true })).toHaveCount(2)
  const slider = host.getByRole('slider', { name: 'Seek playback' })
  const box = await slider.boundingBox()
  await slider.click({ position: { x: box!.width / 3, y: box!.height / 2 } })
  for (const page of [viewer, host])
    await expect.poll(() => position(page)).toBeGreaterThan(110)
  await host.getByRole('button', { name: 'Play playback', exact: true }).click()
  await expect
    .poll(() =>
      host
        .locator('video')
        .evaluate(
          (el: HTMLVideoElement) =>
            !el.paused && !el.seeking && el.readyState >= 3,
        ),
    )
    .toBe(true)
  // Old position has metadata but no more frames. Only a new seek can
  // trigger data delivery. Keep the actual native decoder for the new target.
  await host.locator('video').evaluate((el: HTMLVideoElement) => {
    Object.defineProperty(el, 'readyState', {
      configurable: true,
      get: () => 1,
    })
    el.addEventListener(
      'seeking',
      () => Reflect.deleteProperty(el, 'readyState'),
      { once: true },
    )
    el.dispatchEvent(new Event('waiting'))
  })
  await slider.click({
    position: { x: (box!.width * 2) / 3, y: box!.height / 2 },
  })
  for (const page of [viewer, host]) {
    await expect
      .poll(() => position(page), { timeout: 3500 })
      .toBeGreaterThan(230)
    const at = await position(page)
    await expect.poll(() => position(page)).toBeGreaterThan(at + 0.25)
  }
})

test('same-revision sync and canplay readiness do not restart a busy viewer seek', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  await seek(host, 18)
  await expect.poll(() => position(viewer)).toBeCloseTo(18, 0)
  // Model the reported slow decoder: the hardware has not delivered the target
  // frame yet. Real Socket.IO requests and readiness ACKs still reach the player.
  await viewer.locator('video').evaluate((v: HTMLVideoElement) => {
    const native = Object.getOwnPropertyDescriptor(
      HTMLMediaElement.prototype,
      'currentTime',
    )!
    v.dataset.writes = '0'
    Object.defineProperties(v, {
      seeking: { configurable: true, get: () => true },
      readyState: { configurable: true, get: () => 1 },
      currentTime: {
        configurable: true,
        get: () => 4,
        set(value: number) {
          v.dataset.writes = String(Number(v.dataset.writes) + 1)
          native.set!.call(v, value)
        },
      },
    })
    v.dispatchEvent(new Event('canplay'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await viewer.waitForTimeout(5500)
  expect(await viewer.locator('video').getAttribute('data-writes')).toBe('0')
})

test('solo host defers correction until its decoder has data again', async ({
  participants,
}) => {
  const [host] = await participants(1)
  const connected = host.waitForEvent('websocket', {
    predicate: (ws) => ws.url().includes('/socket.io/'),
  })
  await create(host)
  const socket = await connected
  await host
    .getByLabel('Choose or replace local video')
    .setInputFiles(videoFile)
  await ready(host)
  await seek(host, 18)
  await expect.poll(() => position(host)).toBeCloseTo(18, 0)
  const video = host.locator('video')
  // currentTime reflects the requested position before the browser finishes
  // the room seek. Wait for it to settle before simulating a second seek.
  await expect
    .poll(() =>
      video.evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 2),
    )
    .toBe(true)
  await video.evaluate(async (v: HTMLVideoElement) => {
    // The player's seeked listener runs before the test's promise resolves.
    // It must already see the simulated buffering state at that point.
    const completed = new Promise<void>((resolve) =>
      v.addEventListener('seeked', () => resolve(), { once: true }),
    )
    Object.defineProperty(v, 'readyState', { configurable: true, get: () => 1 })
    v.currentTime = 4
    await completed
    v.dispatchEvent(new Event('waiting'))
  })
  expect(await position(host)).toBeCloseTo(4, 0)
  const sync = async () => {
    const received = socket.waitForEvent('framereceived', {
      predicate: (frame) =>
        String(frame.payload).includes('"playback:sync-response"'),
    })
    await host.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange')),
    )
    await received
  }
  await sync()
  await sync()
  expect(await position(host)).toBeCloseTo(4, 0)
  await video.evaluate((v: HTMLVideoElement) => {
    Reflect.deleteProperty(v, 'readyState')
    v.dispatchEvent(new Event('canplay'))
  })
  await sync()
  await expect.poll(() => position(host)).toBeCloseTo(18, 0)
})

test('three decoders isolate buffering, recover without a canplay event and follow the latest command', async ({
  participants,
}) => {
  const [host, slow, peer] = await participants(3)
  const url = await create(host)
  await join(slow, url, 'Slow')
  await join(peer, url, 'Peer')
  await load(host, slow)
  await peer.getByLabel('Choose your local copy').setInputFiles(videoFile)
  await ready(peer)
  await expect(host.getByLabel('Video ready', { exact: true })).toHaveCount(3)
  await host.getByLabel('Play playback', { exact: true }).click()
  await expect.poll(() => position(slow)).toBeGreaterThan(0.3)
  const video = slow.locator('video')
  await video.evaluate((v: HTMLVideoElement) => {
    v.pause()
    Object.defineProperty(v, 'readyState', { configurable: true, get: () => 1 })
    v.dispatchEvent(new Event('waiting'))
  })
  await expect(slow.getByText('Buffering locally')).toBeVisible()
  await seek(host, 16)
  await expect.poll(() => position(peer)).toBeGreaterThan(16.3)
  await expect.poll(() => position(host)).toBeGreaterThan(16.3)
  expect(await position(slow)).toBeLessThan(10)
  await video.evaluate((v: HTMLVideoElement) => {
    Reflect.deleteProperty(v, 'readyState')
    v.dispatchEvent(new Event('loadeddata'))
  })
  await expect
    .poll(async () => Math.abs((await position(peer)) - (await position(slow))))
    .toBeLessThan(1)
  await expect
    .poll(() =>
      video.evaluate((v: HTMLVideoElement) => !v.paused && !v.seeking),
    )
    .toBe(true)
  await video.evaluate((v: HTMLVideoElement) => {
    v.dispatchEvent(new Event('stalled'))
    v.dispatchEvent(new Event('timeupdate'))
  })
  await expect(slow.getByText('Buffering locally')).toHaveCount(0)
  await host.getByLabel('Pause playback', { exact: true }).click()
  for (const page of [host, peer, slow])
    await expect
      .poll(() =>
        page.locator('video').evaluate((v: HTMLVideoElement) => v.paused),
      )
      .toBe(true)
})

test('rapid play, pause and successive seeks preserve the last host intent', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  await host.locator('.film-shell').evaluate((shell) => {
    const key = (key: string) =>
      shell.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    key(' ')
    key(' ')
    key('ArrowRight')
    key('ArrowRight')
    key('ArrowRight')
  })
  for (const page of [host, viewer]) {
    await expect
      .poll(() =>
        page
          .locator('video')
          .evaluate(
            (v: HTMLVideoElement) =>
              v.paused && !v.seeking && Math.abs(v.currentTime - 15) < 0.5,
          ),
      )
      .toBe(true)
    await expect(page.getByText(/Room playback changed/)).toHaveCount(0)
  }
})

test('an interrupted play is retried, a denied play waits for a local gesture', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  await viewer.locator('video').evaluate((v: HTMLVideoElement) => {
    const play = v.play.bind(v)
    let attempts = 0
    v.play = () => {
      v.dataset.attempts = String(++attempts)
      if (attempts === 1)
        return Promise.reject(new DOMException('Interrupted', 'AbortError'))
      if (attempts === 2)
        return Promise.reject(
          new DOMException('Gesture required', 'NotAllowedError'),
        )
      return play()
    }
  })
  await host.getByLabel('Play playback', { exact: true }).click()
  const enable = viewer.getByRole('button', { name: 'Enable playback' })
  await expect(enable).toBeVisible()
  await viewer.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  )
  await viewer.waitForTimeout(600)
  expect(await viewer.locator('video').getAttribute('data-attempts')).toBe('2')
  await enable.click()
  await expect.poll(() => position(viewer)).toBeGreaterThan(0.3)
  await expect(enable).toHaveCount(0)
})

test('a new host target can supersede a stuck decoder seek without periodic rewrites', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  const video = viewer.locator('video')
  await video.evaluate((v: HTMLVideoElement) => {
    const time = Object.getOwnPropertyDescriptor(
      HTMLMediaElement.prototype,
      'currentTime',
    )!
    Object.defineProperty(v, 'currentTime', {
      configurable: true,
      get: () => time.get!.call(v),
      set(target: number) {
        // Simulate a decoder that never delivers the first requested frame.
        v.dataset.writes = String(Number(v.dataset.writes ?? 0) + 1)
        if (v.dataset.writes === '1') {
          Object.defineProperties(v, {
            seeking: { configurable: true, value: true },
            readyState: { configurable: true, value: 1 },
          })
          v.dispatchEvent(new Event('seeking'))
          return
        }
        Reflect.deleteProperty(v, 'seeking')
        Reflect.deleteProperty(v, 'readyState')
        time.set!.call(v, target)
      },
    })
  })
  await seek(host, 19)
  await expect(viewer.getByText('Buffering locally')).toBeVisible()
  await viewer.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  )
  await seek(host, 6)
  await expect.poll(() => position(viewer)).toBeCloseTo(6, 1)
  await expect(video).toHaveAttribute('data-writes', '2')
  await expect(viewer.getByText('Buffering locally')).toHaveCount(0)
})

test('room controls keep the same decoder in focus and fullscreen and isolate keyboard input', async ({
  participants,
}) => {
  const [host] = await participants(1)
  await create(host)
  await host
    .getByLabel('Choose or replace local video')
    .setInputFiles(videoFile)
  await ready(host)
  const video = host.locator('video')
  await video.evaluate((v) => (v.dataset.original = 'yes'))
  await expect(
    host.getByRole('button', { name: 'Play playback', exact: true }),
  ).toBeInViewport({ ratio: 1 })
  const bounds = await video.boundingBox()
  const shell = await host.locator('.film-shell').boundingBox()
  expect(
    Math.abs(bounds!.x + bounds!.width / 2 - shell!.x - shell!.width / 2),
  ).toBeLessThan(1)
  await host.locator('.film-shell').focus()
  await host.keyboard.press('Control+k')
  const search = host.getByRole('combobox')
  await search.pressSequentially('fm c')
  expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(false)
  await search.fill('focus')
  await search.press('Enter')
  const stage = host.locator('.film-window')
  await expect.poll(() => stage.evaluate((n) => n.matches(':modal'))).toBe(true)
  expect(
    await host.evaluate(
      () => document.elementFromPoint(20, 20)?.closest('.film-shell') !== null,
    ),
  ).toBe(true)
  expect(
    await host.evaluate(
      () => getComputedStyle(document.documentElement).overflow,
    ),
  ).toBe('hidden')
  await host.keyboard.press('Control+k')
  await search.press('ArrowDown')
  await expect(search).toHaveAttribute('aria-activedescendant', 'command-1')
  await search.press('Escape')
  await expect(search).toHaveCount(0)
  await expect(host.locator('.film-shell')).toHaveClass(/cinema/)
  await host.keyboard.press('m')
  await expect(host.getByRole('button', { name: 'Unmute' })).toBeVisible()
  await host.getByRole('button', { name: 'Fullscreen', exact: true }).click()
  await expect
    .poll(() => host.evaluate(() => !!document.fullscreenElement))
    .toBe(true)
  await host.keyboard.press('?')
  await expect(
    host.getByRole('dialog', { name: 'Keyboard shortcuts' }),
  ).toBeVisible()
  await host.getByLabel('Close', { exact: true }).click()
  await host.getByRole('button', { name: 'Fullscreen', exact: true }).click()
  await expect
    .poll(() => host.evaluate(() => !!document.fullscreenElement))
    .toBe(false)
  await host.keyboard.press('Escape')
  await expect(host.locator('.film-shell')).not.toHaveClass(/cinema/)
  await expect(video).toHaveAttribute('data-original', 'yes')
  await host.getByRole('slider', { name: 'Local volume' }).focus()
  await host.keyboard.press('ArrowLeft')
  expect(await position(host)).toBe(0)
})

test('viewer resync corrects local drift without a host command or revision change', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  await seek(host, 15)
  await expect.poll(() => position(viewer)).toBeCloseTo(15, 1)
  await viewer.keyboard.press('Control+k')
  await expect(
    viewer.getByRole('option', { name: /Seek forward/ }),
  ).toHaveCount(0)
  await viewer.getByRole('combobox').fill('sync insights')
  await viewer.keyboard.press('Enter')
  const panel = viewer.getByRole('dialog', { name: 'Sync insights' })
  const revision = panel
    .locator('div')
    .filter({ hasText: /^Revision\d+$/ })
    .last()
  const before = await revision.innerText()
  await viewer.locator('video').evaluate((v: HTMLVideoElement) => {
    v.currentTime = 2
  })
  await panel.getByText('Sync now').click()
  await expect(panel.getByText('Playback synchronized.')).toBeVisible()
  expect(await position(viewer)).toBeCloseTo(15, 1)
  expect(await position(host)).toBeCloseTo(15, 1)
  expect(await revision.innerText()).toBe(before)
})

test('compact invitation joins and a returning viewer can rejoin, reselect and forget', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  const url = await create(host)
  await expect(host.getByRole('link', { name: 'Foyer home' })).toBeVisible()
  await host.getByRole('button', { name: 'People in this room' }).click()
  await expect(host.getByText('Foyer · Temporary room')).toBeVisible()
  await host.keyboard.press('Escape')
  await host.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await host.getByRole('button', { name: 'Invite', exact: true }).click()
  await host.getByText('Copy room ID').click()
  await expect(host.getByText('Room ID copied.')).toBeVisible()
  expect(await host.evaluate(() => navigator.clipboard.readText())).toBe(
    url.split('/').pop(),
  )
  await host.getByText('Copy invitation link').click()
  await expect(host.getByText('Invitation link copied.')).toBeVisible()
  const compact = await host.evaluate(() => navigator.clipboard.readText())
  expect(compact).toMatch(/\/r\/[\w-]{22}$/)
  await host.keyboard.press('Escape')
  await join(viewer, compact)
  await load(host, viewer)
  await seek(host, 13)
  await viewer.getByRole('button', { name: 'Leave room' }).click()
  await viewer.getByText('Rejoin room', { exact: true }).click()
  await expect(viewer.locator('.participant-list li')).toHaveCount(2)
  await expect(viewer.locator('video')).toHaveCount(0)
  await viewer.getByLabel('Choose your local copy').setInputFiles(videoFile)
  await ready(viewer)
  await expect.poll(() => position(viewer)).toBeCloseTo(13, 1)
  await viewer.getByText('← Back to Foyer').click()
  await viewer.getByText('Forget room').click()
  await viewer.reload()
  await expect(viewer.getByText('Continue where you left off')).toHaveCount(0)
})

test('mobile controls, panels and music queue fit the viewport', async ({
  participants,
}) => {
  const [host] = await participants(1, true)
  await host.setViewportSize({ width: 360, height: 740 })
  await create(host)
  const fits = () =>
    host.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        Array.from(
          document.querySelectorAll(
            '.player-controls button,.player-controls input,.queue button,.record-controls button,.room-panel',
          ),
        ).every((el) => {
          const rect = el.getBoundingClientRect()
          return (
            !rect.width ||
            (rect.left >= 0 &&
              rect.right <= innerWidth &&
              rect.right <=
                (el
                  .closest('.film-shell,.listening-room')
                  ?.getBoundingClientRect().right ?? innerWidth))
          )
        }),
    )
  expect(await fits()).toBeTruthy()
  await host
    .getByLabel('Choose or replace local video')
    .setInputFiles(videoFile)
  await ready(host)
  await host.getByLabel('Focus mode', { exact: true }).tap()
  await host.getByLabel('Sync insights', { exact: true }).tap()
  await expect(host.getByText('Estimated drift')).toBeVisible()
  expect(await fits()).toBeTruthy()
  await host.getByLabel('Close', { exact: true }).tap()
  await host.setViewportSize({ width: 740, height: 360 })
  expect(await fits()).toBeTruthy()
  await host.getByLabel('Focus mode', { exact: true }).tap()
  await host.setViewportSize({ width: 360, height: 740 })
  await host.getByRole('link', { name: 'Music', exact: true }).tap()
  await expect(
    host.getByRole('heading', { name: 'Shared queue' }),
  ).toBeVisible()
  expect(await fits()).toBeTruthy()
  await host.keyboard.press('Control+k')
  await expect(host.getByRole('option', { name: 'Focus mode' })).toHaveCount(0)
  await expect(host.getByRole('option', { name: 'Leave room' })).toBeVisible()
})

test('manual sync waits for local data and follows the newest host revision while blocked', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  const video = viewer.locator('video')
  await video.evaluate((v: HTMLVideoElement) => {
    Object.defineProperty(v, 'readyState', { configurable: true, value: 1 })
    v.dispatchEvent(new Event('waiting'))
  })
  await viewer.getByRole('button', { name: 'Open sync insights' }).click()
  const sync = viewer.getByRole('button', { name: 'Sync now' })
  await sync.click()
  await expect(sync).toBeDisabled()
  await expect(viewer.getByText(/Waiting for local playback/)).toBeVisible()
  await seek(host, 12)
  await expect.poll(() => position(host)).toBeCloseTo(12, 1)
  expect(await position(viewer)).toBeLessThan(1)
  await expect(viewer.getByText('Playback synchronized.')).toHaveCount(0)
  await video.evaluate((v: HTMLVideoElement) => {
    Reflect.deleteProperty(v, 'readyState')
    v.dispatchEvent(new Event('canplay'))
  })
  await expect(viewer.getByText('Playback synchronized.')).toBeVisible()
  await expect.poll(() => position(viewer)).toBeCloseTo(12, 1)
  await expect(sync).toBeEnabled()
})

test('a local decoder reload recovers the same paused target without replacing room media', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  await seek(host, 18)
  await expect.poll(() => position(viewer)).toBeCloseTo(18, 1)
  const video = viewer.locator('video')
  const original = await video.getAttribute('src')
  await video.evaluate((v: HTMLVideoElement) => {
    Object.defineProperty(v, 'seeking', { configurable: true, value: true })
    v.dispatchEvent(new Event('seeking'))
    v.addEventListener('emptied', () => Reflect.deleteProperty(v, 'seeking'), {
      once: true,
    })
  })
  await viewer.getByRole('button', { name: 'Reload local video' }).click()
  await expect(viewer.getByText('Buffering locally')).toHaveCount(0)
  await expect
    .poll(() =>
      video.evaluate(
        (v: HTMLVideoElement) =>
          v.readyState >= 2 &&
          !v.seeking &&
          v.paused &&
          Math.abs(v.currentTime - 18) < 0.1,
      ),
    )
    .toBe(true)
  await expect(video).toHaveAttribute('src', original!)
  expect(await position(host)).toBeCloseTo(18, 1)
})

// Exercise MSE on Chromium builds which can otherwise play Matroska natively.
// Only disable the container claim. The decoders and streaming APIs stay real.
async function withoutNativeMkv(page: Page) {
  await page.addInitScript(() => {
    const probe = HTMLMediaElement.prototype.canPlayType
    HTMLMediaElement.prototype.canPlayType = function (mime) {
      return mime.includes('matroska') ? '' : probe.call(this, mime)
    }
  })
}

async function decodedAt(page: Page, seconds: number) {
  await expect
    .poll(() =>
      page
        .locator('video')
        .evaluate(
          (v: HTMLVideoElement, t) =>
            v.readyState >= 2 &&
            !v.seeking &&
            Math.abs(v.currentTime - t) < 0.6,
          seconds,
        ),
    )
    .toBe(true)
}

test('local audio switch, embedded captions and out-of-buffer seeks follow one room timeline', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  const file = resolve('e2e/fixtures/tracks.mkv')
  for (const page of [host, viewer]) {
    await page
      .getByLabel(
        page === host
          ? 'Choose or replace local video'
          : 'Choose your local copy',
      )
      .setInputFiles(file)
    await ready(page)
    await expect(page.locator('.local-tracks')).toContainText('Remuxing to MP4')
    await expect(
      page.getByLabel('Local audio track').locator('option'),
    ).toHaveCount(2)
    await page.getByText('Subtitles & appearance', { exact: true }).click()
    await page.getByLabel('Embedded subtitles').selectOption({ index: 1 })
    await expect(page.locator('.local-readiness')).toContainText(
      'Subtitles ready',
    )
  }
  await seek(host, 17)
  await decodedAt(viewer, 17)
  const track = viewer.getByLabel('Local audio track')
  await track.selectOption({ index: 1 })
  await expect(viewer.locator('.local-tracks')).toContainText(
    'Transcoding audio',
  )
  await ready(viewer)
  await decodedAt(viewer, 17)
  await expect(host.getByLabel('Local audio track')).toHaveValue('2')
  await expect(track).toHaveValue('3')
  await host.getByRole('button', { name: 'Play playback', exact: true }).click()
  await expect.poll(() => position(viewer)).toBeGreaterThan(17.6)
  await host
    .getByRole('button', { name: 'Pause playback', exact: true })
    .click()
  await expect
    .poll(() =>
      viewer.locator('video').evaluate((v: HTMLVideoElement) => v.paused),
    )
    .toBe(true)
  for (const t of [58, 3, 67, 9, 55, 18]) {
    await seek(host, t)
    if (t !== 67 && t !== 9)
      await Promise.all([decodedAt(host, t), decodedAt(viewer, t)])
  }
  for (const page of [host, viewer]) {
    await expect
      .poll(() =>
        page.locator('video').evaluate((v: HTMLVideoElement) =>
          Array.from(v.textTracks[0]?.activeCues ?? [])
            .map((c) => (c instanceof VTTCue ? c.text : ''))
            .join(' '),
        ),
      )
      .toContain('second cue')
  }
  await host.getByRole('button', { name: 'Play playback', exact: true }).click()
  await expect.poll(() => position(viewer)).toBeGreaterThan(18.5)
  await track.selectOption({ index: 0 })
  await expect(viewer.locator('.local-tracks')).toContainText('Remuxing')
  await ready(viewer)
  await expect.poll(() => position(viewer)).toBeGreaterThan(19)
  await expect
    .poll(async () =>
      Math.abs((await position(viewer)) - (await position(host))),
    )
    .toBeLessThan(1)
})

test('streamed VP8 with Vorbis plays, seeks and releases its URL on leave', async ({
  participants,
}) => {
  const [host] = await participants(1)
  await withoutNativeMkv(host)
  await create(host)
  await host.evaluate(() => {
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL = (url: string) => {
      if (url === document.body.dataset.mediaUrl)
        document.body.dataset.released = 'true'
      revoke(url)
    }
  })
  await host
    .getByLabel('Choose or replace local video')
    .setInputFiles(resolve('e2e/fixtures/vp8-vorbis.mkv'))
  await ready(host)
  await expect(host.locator('.local-tracks')).toContainText('Remuxing to WEBM')
  await expect(host.locator('.local-tracks')).toContainText('VORBIS')
  await host.locator('video').evaluate((v: HTMLVideoElement) => {
    document.body.dataset.mediaUrl = v.src
  })
  await seek(host, 4)
  await decodedAt(host, 4)
  await host.getByRole('button', { name: 'Play playback', exact: true }).click()
  await expect.poll(() => position(host)).toBeGreaterThan(4.5)
  await host.getByRole('button', { name: 'Leave room' }).click()
  await expect(host.locator('body')).toHaveAttribute('data-released', 'true')
})

test('MPEG-2 without a decoder gives an actionable error and allows a retry', async ({
  participants,
}) => {
  const [host] = await participants(1)
  await withoutNativeMkv(host)
  await create(host)
  const pick = host.getByLabel('Choose or replace local video')
  await pick.setInputFiles(resolve('e2e/fixtures/unsupported.mkv'))
  await expect(host.locator('.watch-error')).toContainText(/MPEG2.*decoder/i)
  await pick.setInputFiles(resolve('e2e/fixtures/h264-aac.mkv'))
  await ready(host)
  await expect(host.locator('.local-tracks')).toContainText('Remuxing to MP4')
  await seek(host, 3)
  await decodedAt(host, 3)
})

test('a decoder without VP8 container playback encodes video locally while a native peer stays in sync', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await viewer.addInitScript(() => {
    const native = HTMLMediaElement.prototype.canPlayType
    HTMLMediaElement.prototype.canPlayType = function (type) {
      return type.includes('vp8') ? '' : native.call(this, type)
    }
    const mse = MediaSource.isTypeSupported.bind(MediaSource)
    MediaSource.isTypeSupported = (type) => !type.includes('vp8') && mse(type)
  })
  await join(viewer, await create(host))
  await load(host, viewer)
  await expect(host.locator('.local-tracks')).toContainText('Direct playback')
  await expect(viewer.locator('.local-tracks')).toContainText(
    'Transcoding video',
  )
  await seek(host, 25)
  await decodedAt(viewer, 25)
  await host.getByRole('button', { name: 'Play playback', exact: true }).click()
  await expect.poll(() => position(viewer)).toBeGreaterThan(25.5)
  await seek(host, 4)
  await expect
    .poll(async () =>
      Math.abs((await position(viewer)) - (await position(host))),
    )
    .toBeLessThan(1)
})

test('a cancelled worker cannot overwrite a replacement MP4 and local VTT captions', async ({
  participants,
}) => {
  const [host] = await participants(1)
  await withoutNativeMkv(host)
  await create(host)
  const picker = host.getByLabel('Choose or replace local video')
  await host.route('**/convert.worker.ts*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500))
    await route.continue().catch(() => {})
  })
  await picker.setInputFiles(resolve('e2e/fixtures/tracks.mkv'))
  await expect(host.locator('.local-tracks')).toContainText('Remuxing')
  await host.getByRole('button', { name: 'Cancel processing' }).click()
  await expect(host.locator('video')).toHaveCount(0)
  await picker.setInputFiles(resolve('e2e/fixtures/seek-six-minutes.mp4'))
  await ready(host)
  await expect(host.locator('.local-tracks')).toContainText('Direct playback')
  await host.getByText('Subtitles & appearance', { exact: true }).click()
  await host
    .getByLabel('Choose local subtitle file', { exact: true })
    .setInputFiles({
      name: 'local.en.vtt',
      mimeType: 'text/vtt',
      buffer: Buffer.from(
        'WEBVTT\n\n00:00:09.000 --> 00:00:14.000\nLocal WebVTT cue\n',
      ),
    })
  await seek(host, 11)
  await decodedAt(host, 11)
  await expect
    .poll(() =>
      host
        .locator('video')
        .evaluate((v: HTMLVideoElement) => v.textTracks[0]?.activeCues?.length),
    )
    .toBe(1)
  await expect(host.locator('.watch-error')).toHaveCount(0)
})

const removeShared = (page: Page) =>
  page.getByRole('button', { name: 'Remove video from room', exact: true })
async function expectEmpty(page: Page) {
  await expect(page.locator('.video-empty-state')).toBeVisible()
  await expect(page.locator('.watch-heading h2')).toHaveText(
    'Choose a film to begin',
  )
  await expect(
    page.locator('video, track, .local-tracks, .ready-check'),
  ).toHaveCount(0)
  await expect(page.locator('.caption-settings')).toBeHidden()
  await expect(page.locator('.player-controls input')).toHaveCount(0)
  await expect(removeShared(page)).toHaveCount(0)
}

test('video removal releases a paused solo host copy in focus and fullscreen and allows immediate reuse', async ({
  participants,
}) => {
  const [host] = await participants(1, true)
  await host.setViewportSize({ width: 375, height: 812 })
  await create(host)
  const pick = host.getByLabel('Choose or replace local video')
  for (const mode of ['Focus mode', 'Fullscreen']) {
    await pick.setInputFiles(videoFile)
    await ready(host)
    const original = await host.locator('video').getAttribute('src')
    const toggle = host.getByRole('button', { name: mode, exact: true })
    await toggle.tap()
    const frame = host.locator(
      mode === 'Fullscreen' ? '.film-shell:fullscreen' : '.film-shell.cinema',
    )
    await expect(frame).toBeVisible()
    await removeShared(host).tap()
    await expectEmpty(host)
    await expect(frame).toBeVisible()
    await expect
      .poll(() =>
        host.evaluate(async (url) => {
          try {
            return (await fetch(url!)).ok
          } catch {
            return false
          }
        }, original),
      )
      .toBe(false)
    await toggle.tap()
    await expect(frame).toHaveCount(0)
  }
})

test('video removal distinguishes a local release from clearing playback and captions across a restart', async ({
  participants,
  request,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  await load(host, viewer)
  for (const page of [host, viewer]) {
    await page.getByText('Subtitles & appearance', { exact: true }).click()
    await page
      .getByLabel('Choose local subtitle file', { exact: true })
      .setInputFiles(captionsFile)
    await expect(page.locator('.local-readiness')).toContainText(
      'Subtitles ready',
    )
  }
  await expect(removeShared(viewer)).toHaveCount(0)
  await seek(host, 12)
  await host.getByRole('button', { name: 'Play playback', exact: true }).click()
  await expect.poll(() => position(viewer)).toBeGreaterThan(12)
  await viewer.getByRole('button', { name: 'Remove local video' }).click()
  await expect(viewer.locator('video, track')).toHaveCount(0)
  await expect(viewer.locator('.video-empty-state')).toContainText(
    'sample.webm',
  )
  await expect(host.locator('.ready-check')).toHaveCount(1)
  await expect(host.locator('video')).toHaveJSProperty('paused', false)
  await viewer.getByLabel('Choose your local copy').setInputFiles(videoFile)
  await ready(viewer)
  await expect
    .poll(async () =>
      Math.abs((await position(host)) - (await position(viewer))),
    )
    .toBeLessThan(1)
  await expect(viewer.locator('.caption-settings')).toContainText(
    'Select your local subtitle file',
  )
  await host.getByLabel('Focus mode', { exact: true }).click()
  await removeShared(host).click()
  await host.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(host.locator('video')).toHaveCount(1)
  await removeShared(host).click()
  await host.getByRole('button', { name: 'Remove for everyone' }).click()
  for (const page of [host, viewer]) await expectEmpty(page)
  await host.getByLabel('Focus mode', { exact: true }).click()
  expect((await request.post('http://127.0.0.1:4312/restart')).ok()).toBe(true)
  for (const page of [host, viewer]) {
    await expect(page.locator('.lobby-actions')).toContainText('Connected', {
      timeout: 20000,
    })
    await page.reload()
    await expect(page.locator('.sync-summary')).toContainText(
      /No video selected|Waiting for the host/,
      { timeout: 20000 },
    )
    await expectEmpty(page)
  }
  await load(host, viewer)
  await expect(host.locator('video')).toHaveJSProperty('paused', true)
  await expect(host.locator('track')).toHaveCount(0)
  expect(await position(viewer)).toBeLessThan(0.5)
})

test('video removal during MKV preparation invalidates the viewer worker and a pending host seek', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await withoutNativeMkv(viewer)
  await join(viewer, await create(host))
  const movie = resolve('e2e/fixtures/tracks.mkv')
  await host.getByLabel('Choose or replace local video').setInputFiles(movie)
  await ready(host)
  let release!: () => void
  const blocked = new Promise<void>((done) => {
    release = done
  })
  await viewer.route('**/convert.worker.ts*', async (route) => {
    await blocked
    await route.continue().catch(() => {})
  })
  try {
    await viewer.getByLabel('Choose your local copy').setInputFiles(movie)
    await expect(
      viewer.getByRole('button', { name: 'Cancel processing' }),
    ).toBeVisible()
    await removeShared(host).click()
    await host.getByRole('button', { name: 'Remove for everyone' }).click()
    await expectEmpty(viewer)
  } finally {
    release()
  }
  await load(host, viewer)
  await host.evaluate(() => {
    const video = document.querySelector('video')!
    Object.defineProperty(video, 'seeking', {
      configurable: true,
      get: () => true,
    })
    video.dispatchEvent(new Event('seeking'))
  })
  await expect(host.locator('.player-status')).toContainText('Seeking')
  await removeShared(host).click()
  await host.getByRole('button', { name: 'Remove for everyone' }).click()
  await expectEmpty(host)
  await expectEmpty(viewer)
})

test('video removal leaves local music playing and the shared queue intact', async ({
  participants,
}) => {
  const [host] = await participants(1)
  await create(host)
  await host
    .getByLabel('Choose or replace local video')
    .setInputFiles(videoFile)
  await ready(host)
  await host.getByRole('link', { name: 'Music', exact: true }).click()
  await expect(host.getByRole('button', { name: 'Add tracks' })).toBeEnabled()
  const buffer = silentWav()
  await host
    .locator('input[accept^="audio"]')
    .setInputFiles({ name: 'quiet.wav', mimeType: 'audio/wav', buffer })
  await host
    .locator('.record-controls')
    .getByRole('button', { name: 'Play playback' })
    .click()
  await expect(host.locator('audio')).toHaveJSProperty('paused', false)
  const url = await host.locator('audio').getAttribute('src')
  await host.getByRole('link', { name: 'Watch', exact: true }).click()
  await host.setViewportSize({ width: 375, height: 812 })
  await expect(host.locator('.mini-player')).toBeVisible()
  const mini = await host.locator('.mini-player').boundingBox()
  const videoStage = await host.locator('.film-window').boundingBox()
  expect(mini!.y + mini!.height).toBeLessThanOrEqual(videoStage!.y)
  await removeShared(host).click()
  await expectEmpty(host)
  await expect(host.locator('audio')).toHaveAttribute('src', url!)
  await expect(host.locator('audio')).toHaveJSProperty('paused', false)
  await expect(host.locator('.mini-player')).toContainText('quiet.wav')
  await host.getByRole('link', { name: 'Music', exact: true }).click()
  await expect(host.locator('.queue li')).toHaveCount(1)
})

test('invalid invitations offer a return path and no history does not show a broken rejoin action', async ({
  participants,
}) => {
  const [page] = await participants(1)
  for (const path of ['/r/bad', '/room/bad']) {
    await page.goto(path)
    await expect(page.getByRole('alert')).toContainText(
      'Invalid invitation link',
    )
    await page.getByRole('link', { name: 'Back to Foyer' }).click()
    await expect(page.getByLabel('Your name')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Rejoin room' })).toHaveCount(
      0,
    )
  }
})

test('a delayed initial connection and long filenames remain usable on a narrow screen', async ({
  participants,
}) => {
  const [host] = await participants(1, true)
  await host.setViewportSize({ width: 360, height: 740 })
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await host.route(
    '**/socket.io/**',
    async (route) => {
      await pending
      await route.continue()
    },
    { times: 1 },
  )
  await host.goto('/')
  await host.getByLabel('Your name').fill('W'.repeat(32))
  await host.getByRole('button', { name: 'Create room', exact: true }).click()
  try {
    await expect(host.getByText(/Waking the room server/)).toBeVisible()
    await expect(host.getByRole('alert')).toHaveCount(0)
  } finally {
    release()
  }
  await expect(host.locator('.video-empty-state')).toBeVisible()
  await host.getByLabel('Choose or replace local video').setInputFiles({
    name: 'W'.repeat(200) + '.webm',
    mimeType: 'video/webm',
    buffer: await readFile(videoFile),
  })
  await ready(host)
  expect(
    await host.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  expect(
    await host.locator('.watch-heading h2').evaluate((el) => el.clientHeight),
  ).toBeLessThan(70)
  await expect(removeShared(host)).toBeInViewport()
})

test('persistent membership, private invitation and paused recovery survive leaving', async ({
  participants,
}) => {
  const [host, guest, stranger] = await participants(3)
  await host.goto('/')
  await host.getByLabel('Your name').fill('Ada')
  await host.getByText('Room options', { exact: false }).click()
  await host.getByLabel('Room name').fill('Midnight')
  await host.getByRole('checkbox', { name: 'Persistent room' }).check()
  await host.getByRole('button', { name: 'Create room', exact: true }).click()
  await host.getByRole('button', { name: 'Invite', exact: true }).click()
  const link = await host.locator('.invite-field code').first().innerText()
  expect(link).toContain('#invite=')
  await host.getByRole('button', { name: 'Close', exact: true }).click()
  await join(stranger, host.url(), 'Eve')
  await expect(stranger.getByText(/current invitation/)).toBeVisible()
  await join(guest, link, 'Lin')
  await expect(guest.getByLabel('Leave room')).toBeVisible()
  await load(host, guest)
  await host.getByLabel('Room settings').click()
  await host.getByLabel('Playback permissions').selectOption('all')
  await host.getByRole('button', { name: 'Save changes' }).click()
  await guest.getByLabel('Play playback', { exact: true }).click()
  await expect.poll(() => position(host)).toBeGreaterThan(1)
  await host.getByLabel('Leave room').click()
  await guest.getByLabel('Room settings').click()
  await expect(guest.getByText('Delete room')).toHaveCount(0)
  await guest.getByRole('button', { name: 'Close', exact: true }).click()
  await guest.getByLabel('Leave room').click()
  await host.reload()
  await expect(host.getByLabel('Your name')).toHaveValue('Ada')
  await host.locator('.room-visit').filter({ hasText: 'Midnight' }).click()
  await host
    .getByLabel('Choose or replace local video')
    .setInputFiles(videoFile)
  await ready(host)
  await expect.poll(() => position(host)).toBeGreaterThan(1)
  await expect(host.getByLabel('Play playback', { exact: true })).toBeVisible()
})
test('sustained decoder stall pauses together and recovers unless intentionally paused', async ({
  participants,
}) => {
  const [host, guest] = await participants()
  await join(guest, await create(host))
  await load(host, guest)
  await host.getByLabel('Play playback', { exact: true }).click()
  await expect.poll(() => position(guest)).toBeGreaterThan(0.3)
  for (const deliberate of [false, true]) {
    await guest.locator('video').evaluate((v: HTMLVideoElement) => {
      v.pause()
      Object.defineProperty(v, 'readyState', {
        configurable: true,
        get: () => 1,
      })
      v.dispatchEvent(new Event('waiting'))
    })
    await expect(host.getByText('Stay paused')).toBeVisible()
    if (deliberate) await host.getByText('Stay paused').click()
    await guest.locator('video').evaluate((v: HTMLVideoElement) => {
      Reflect.deleteProperty(v, 'readyState')
      v.dispatchEvent(new Event('canplay'))
    })
    await expect(host.getByText('Stay paused')).toHaveCount(0)
    await expect(
      host.getByLabel(deliberate ? 'Play playback' : 'Pause playback', {
        exact: true,
      }),
    ).toBeVisible()
    if (deliberate) {
      await host.waitForTimeout(1800)
      expect(
        await host.locator('video').evaluate((v: HTMLVideoElement) => v.paused),
      ).toBe(true)
    }
  }
})

test('persistent queue restores order and repeat without restoring browser readiness', async ({
  participants,
}) => {
  const [page] = await participants(1)
  await page.goto('/')
  await page.getByLabel('Your name').fill('Mara')
  await page.getByText('Room options', { exact: false }).click()
  await page.getByRole('checkbox', { name: 'Persistent room' }).check()
  await page.getByRole('button', { name: 'Create room', exact: true }).click()
  const music = page.getByRole('link', { name: 'Music', exact: true })
  await music.click()
  await expect(page.getByRole('button', { name: 'Add tracks' })).toBeEnabled()
  const inputs = ['First.wav', 'Second.wav'].map((name) => ({
    name,
    mimeType: 'audio/wav',
    buffer: silentWav(),
  }))
  await page.locator('input[accept^="audio"]').setInputFiles(inputs)
  const entries = page.locator('.queue li')
  await expect(entries).toHaveCount(2)
  await page.getByLabel('Move Second.wav up').click()
  await expect(entries.first()).toContainText('Second.wav')
  await page.getByLabel('Repeat off', { exact: true }).click()
  await expect(page.getByLabel('Repeat all', { exact: true })).toBeVisible()
  await page.getByLabel('Leave room').click()
  await page.locator('.room-visit').click()
  await music.click()
  await expect(entries).toHaveCount(2)
  await expect(entries.first()).toContainText('Second.wav')
  await expect(entries.first()).toContainText('Missing local file')
  await expect(page.getByLabel('Repeat all', { exact: true })).toBeVisible()
})

test('seeking mid-playback keeps the focused timeline and both decoders moving', async ({
  participants,
}) => {
  const [host, viewer] = await participants()
  await join(viewer, await create(host))
  const movie = resolve('e2e/fixtures/seek-six-minutes.mp4')
  await host.getByLabel('Choose or replace local video').setInputFiles(movie)
  await ready(host)
  await viewer.getByLabel('Choose your local copy').setInputFiles(movie)
  await ready(viewer)
  await expect(host.getByLabel('Video ready', { exact: true })).toHaveCount(2)
  await host.getByRole('button', { name: 'Play playback', exact: true }).click()
  await expect.poll(() => position(host)).toBeGreaterThan(2)
  const slider = host.getByRole('slider', { name: 'Seek playback' })
  await slider.hover()
  // Simulate a browser without a final lostpointercapture after change.
  // Releasing a drag must finish the edit even while the slider keeps focus.
  await slider.evaluate((el) => {
    el.addEventListener('lostpointercapture', (event) =>
      event.stopPropagation(),
    )
  })
  const box = (await slider.boundingBox())!
  for (const fraction of [0.36, 0.7, 0.15]) {
    const x = box.x + box.width * fraction
    const y = box.y + box.height / 2
    await host.mouse.move(x - 64, y)
    await host.mouse.down()
    await host.mouse.move(x, y, { steps: 5 })
    // Let a real timeupdate move the underlying playhead during the drag.
    await host.locator('video').evaluate(
      (v) =>
        new Promise<void>((resolve) => {
          v.addEventListener('timeupdate', () => resolve(), { once: true })
        }),
    )
    const requested = Number(await slider.inputValue())
    await host.mouse.up()
    await expect(slider).toBeFocused()
    for (const page of [viewer, host])
      await expect
        .poll(async () => Math.abs((await position(page)) - requested), {
          timeout: 3000,
        })
        .toBeLessThan(2)
    const at = await position(host)
    await expect
      .poll(() => position(host), { timeout: 2000 })
      .toBeGreaterThan(at + 0.3)
    await expect
      .poll(
        async () => Math.abs((await position(host)) - (await position(viewer))),
        { timeout: 2500 },
      )
      .toBeLessThan(1)
    await expect
      .poll(
        async () =>
          Math.abs(Number(await slider.inputValue()) - (await position(host))),
        { timeout: 1500 },
      )
      .toBeLessThan(1)
  }
})
