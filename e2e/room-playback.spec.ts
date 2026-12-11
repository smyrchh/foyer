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
} from '@afterhours/contracts'

const videoFile = resolve('e2e/fixtures/sample.webm')
const captionsFile = resolve('e2e/fixtures/captions.srt')

const test = base.extend<{ participants: (count?: number) => Promise<Page[]> }>(
  {
    participants: async ({ browser }, use, testInfo) => {
      const contexts: BrowserContext[] = []
      const pageErrors: string[] = []
      await use(async (count = 2) => {
        const pages: Page[] = []
        for (let i = 0; i < count; i++) {
          const context = await browser.newContext({
            baseURL: 'http://127.0.0.1:4173',
            reducedMotion: 'reduce',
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
  },
)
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
  const bytes = await readFile(videoFile)
  await input.setInputFiles({
    name: 'different.webm',
    mimeType: 'video/webm',
    buffer: Buffer.concat([bytes, Buffer.from('different')]),
  })
  await expect(viewer.locator('.local-readiness strong')).toHaveText(
    'File mismatch',
  )
  await input.setInputFiles({
    name: 'broken.webm',
    mimeType: 'video/webm',
    buffer: Buffer.from('broken container'),
  })
  await expect(viewer.locator('.local-readiness strong')).toHaveText(
    'Unsupported media',
  )
  await input.setInputFiles({
    name: 'renamed.webm',
    mimeType: 'video/webm',
    buffer: bytes,
  })
  await ready(viewer)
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
  await viewer
    .getByLabel('Choose local subtitle file', { exact: true })
    .setInputFiles(captionsFile)
  await expect(viewer.locator('.local-readiness')).toContainText(
    'Subtitles ready',
  )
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
