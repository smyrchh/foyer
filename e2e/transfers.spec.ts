import { silentWav } from './quiet'
import { instrument, metrics, movie, digestFile, MiB } from './transfer-probe'
import {
  test as base,
  chromium,
  expect,
  type Page,
  type BrowserContext,
} from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const sample = resolve('e2e/fixtures/sample.webm')
const test = base.extend<{
  room: (
    count?: number,
    profiles?: string[],
    returnTo?: string,
  ) => Promise<Page[]>
}>({
  room: async ({ browser }, use) => {
    const contexts: BrowserContext[] = []
    const errors: string[] = []
    try {
      await use(async (count = 2, profiles, returnTo) => {
        const pages: Page[] = []
        for (let i = 0; i < count; i++) {
          const config = {
            baseURL: 'http://127.0.0.1:4173',
            reducedMotion: 'reduce' as const,
          }
          const ctx = profiles
            ? await chromium.launchPersistentContext(profiles?.[i] ?? '', {
                ...config,
                args,
              })
            : await browser.newContext(config)
          await ctx.grantPermissions(['local-network-access'])
          contexts.push(ctx)
          await ctx.addInitScript(instrument)
          const page = await ctx.newPage()
          page.on('pageerror', (e) => {
            errors.push(e.message)
            console.log(e.message)
          })
          pages.push(page)
          await page.goto(returnTo ?? (i ? pages[0].url() : '/'))
          if (!returnTo) {
            await page
              .getByLabel('Your name')
              .fill(['Alice', 'Bob', 'Carol'][i])
            await page
              .getByRole('button', {
                name: i ? 'Join room' : 'Create room',
                exact: true,
              })
              .click()
          }
          await expect(
            page.getByRole('button', { name: 'Leave room' }),
          ).toBeVisible()
        }
        return pages
      })
      expect(errors).toEqual([])
    } finally {
      await Promise.all(contexts.map((c) => c.close()))
    }
  },
})
// Separate Chromium profiles can fail to resolve each other's mDNS
// aliases on a loopback-only runner. Scope this flag to local RTC tests.
const args = [
  '--enable-precise-memory-info',
  '--autoplay-policy=no-user-gesture-required',
  '--allow-loopback-in-peer-connection',
  '--disable-features=WebRtcHideLocalIpsWithMdns',
]
test.use({ launchOptions: { args } })
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const drawer = async (page: Page) => {
  await button(page, 'File transfers').click()
}
const close = async (page: Page) => {
  await button(page, 'Close transfers').click()
}
const status = (page: Page) =>
  page.locator('.transfer-row [role="status"]').first()
const ready = (page: Page) =>
  expect(page.locator('.local-readiness strong')).toHaveText('Ready')
async function accept(page: Page) {
  await drawer(page)
  await button(page, 'Accept').click()
}
async function exported(page: Page) {
  const event = page.waitForEvent('download')
  await button(page, 'Save to device').first().click()
  return await event
}
test('private video request, verified export and existing media preparation', async ({
  room,
}) => {
  const [a, b] = await room()
  await a.getByLabel('Choose or replace local video').setInputFiles(sample)
  await ready(a)
  await button(b, 'Request video').click()
  await button(b, 'Request from Alice').click()
  await drawer(a)
  await button(a, 'Share with Bob').click()
  await expect(status(b)).toHaveText('Offered')
  const offerRow = b.locator('.transfer-row')
  await expect(offerRow).toContainText('Alice')
  await expect(offerRow).toContainText('sample.webm')
  await expect(offerRow).toContainText('of browser storage')
  await expect(offerRow).toContainText('Download time unavailable')
  await expect(offerRow).not.toContainText('Using a TURN relay')
  await button(b, 'Accept').click()
  await expect(status(b)).toHaveText('Completed', { timeout: 20000 })
  await expect(status(a)).toHaveText('Completed')
  await expect(b.locator('.transfer-row')).toContainText(
    process.env.E2E_TURN_RELAY_ONLY === 'true' ? 'relayed' : 'direct',
  )
  const saved = await exported(b)
  expect(saved.suggestedFilename()).toBe('sample.webm')
  expect(
    (await readFile(await saved.path())).equals(await readFile(sample)),
  ).toBeTruthy()
  await b
    .locator('.transfer-row')
    .getByRole('button', { name: 'Prepare video' })
    .click()
  await ready(b)
  await close(a)
  await button(a, 'Play playback').click()
  await expect
    .poll(() =>
      b.locator('video').evaluate((v) => (v as HTMLVideoElement).currentTime),
    )
    .toBeGreaterThan(0.25)
})

async function offer(a: Page, path: string) {
  await drawer(a)
  await expect(a.getByLabel('Recipient')).toBeVisible()
  await a.getByLabel('File to send').setInputFiles(path)
  await expect(status(a)).toHaveText('Awaiting acceptance', { timeout: 180000 })
}
async function progress(b: Page, n: number, timeout = 25000) {
  await expect
    .poll(async () => (await metrics(b)).acks, {
      timeout,
      intervals: [50, 100, 200],
    })
    .toBeGreaterThan(n)
}
async function interrupt(page: Page, b: Page, a: Page) {
  const before = (await metrics(b)).acks
  expect(before).toBeGreaterThan(0)
  await a.evaluate((n) => (window.rtcTest.lowOffset = n), before)
  const opened = (await metrics(page)).opens
  const checkpoint = await b.evaluate((closeReceiver) => {
    const m = window.rtcTest
    m.drop = performance.now()
    m.beforeDrop = m.acks
    m.recover = 0
    if (closeReceiver) m.channels.at(-1)!.close()
    return m.beforeDrop
  }, page === b)
  if (page !== b)
    await page.evaluate(() => window.rtcTest.channels.at(-1)!.close())
  await a.evaluate((n) => (window.rtcTest.lowOffset = n), checkpoint)
  await expect
    .poll(async () => (await metrics(page)).closed)
    .toBeGreaterThanOrEqual(opened)
  await expect
    .poll(async () => (await metrics(page)).opens, { timeout: 30000 })
    .toBeGreaterThan(opened)
  await progress(b, checkpoint)
  return checkpoint
}
test('large MP4 survives channel interruption and navigation, then plays', async ({
  room,
}, info) => {
  const mib = Number(process.env.E2E_TRANSFER_MIB || 48)
  test.setTimeout(120000 + mib * 1000)
  const path = await movie(info.outputPath('large.mp4'), mib)
  const [a, b] = await room(2, mib > 512 ? ['', ''] : undefined)
  const cdp = await b.context().newCDPSession(b)
  await cdp.send('Performance.enable')
  const cpu = async () =>
    (await cdp.send('Performance.getMetrics')).metrics.find(
      (m) => m.name === 'TaskDuration',
    )!.value
  await a.getByLabel('Choose or replace local video').setInputFiles(path)
  await ready(a)
  await button(a, 'Play playback').click()
  await button(a, 'Share video').click({ timeout: 10000 })
  await expect(a.getByLabel('Recipient')).toBeVisible()
  const start = Date.now()
  if (mib > 512)
    console.log(
      'Available estimated browser quota (MiB)',
      await b.evaluate(async () =>
        Math.floor(((await navigator.storage.estimate()).quota ?? 0) / 1048576),
      ),
    )
  await button(a, 'Send video · large.mp4').click({ timeout: 10000 })
  await expect(status(a)).toHaveText('Awaiting acceptance', { timeout: 180000 })
  const hashMs = Date.now() - start
  if (mib > 512) console.log('Source hash ms', hashMs)
  const task = await cpu()
  const acceptAt = Date.now()
  const heaps = [0, 0]
  const sessions = [await a.context().newCDPSession(a), cdp]
  const sample = setInterval(() => {
    sessions.forEach((session, i) => {
      void session
        .send('Runtime.getHeapUsage')
        .then((s) => {
          heaps[i] = Math.max(heaps[i], s.usedSize + s.backingStorageSize)
        })
        .catch(() => {})
    })
  }, 250)
  try {
    await accept(b)
    await progress(b, MiB)
    await close(b)
    await b.getByRole('link', { name: 'Music' }).click()
    await expect(b.getByRole('link', { name: 'Music' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    if (mib > 512) await progress(b, (mib / 2) * MiB - 1, mib * 500)
    const checkpoint = await interrupt(b, b, a)
    if (mib > 512)
      console.log('Interrupted after committing MiB', checkpoint / MiB)
    await b.getByRole('link', { name: 'Watch' }).click()
    await drawer(b)
    let latest = 0,
      at = Date.now(),
      report = 0
    while (true) {
      const label = await status(b).innerText({ timeout: 5000 })
      const current = await metrics(b)
      if (label === 'Completed') break
      if (current.acks !== latest) {
        at = Date.now()
        latest = current.acks
      }
      if (
        label === 'Failed' ||
        label === 'Paused' ||
        Date.now() - at >
          Math.max(40000, label.startsWith('Verifying') ? mib * 120 : 0)
      ) {
        throw new Error(
          'Stopped advancing: ' +
            (await b.locator('.transfer-row').innerText()) +
            ' / ' +
            (await a.locator('.transfer-row').innerText()),
        )
      }
      if (mib > 128 && Date.now() - report > 15000) {
        report = Date.now()
        console.log(
          'Receiver',
          label,
          current.acks / MiB,
          'MiB',
          current.opens,
          'opens',
          heaps,
        )
      }
      await b.waitForTimeout(250)
    }
    const elapsed = Date.now() - acceptAt
    const receiver = await metrics(b)
    const sender = await metrics(a)
    console.log(
      'RTC benchmark',
      JSON.stringify({
        checkpoint,
        heaps,
        mib,
        hashMs,
        elapsed,
        rateMiBs: (mib * 1000) / elapsed,
        extra: sender.payload - mib * MiB,
        verify: receiver.finish - receiver.last,
        receiverTaskSeconds: (await cpu()) - task,
        receiver,
        sender,
      }),
    )
    expect(sender.repeated).toBe(0)
    expect(sender.payload - mib * MiB).toBeLessThanOrEqual(4 * MiB)
    expect(sender.high).toBeLessThan(5 * MiB)
    expect(Math.max(...heaps)).toBeLessThan(256 * MiB)
    expect(receiver.heap).toBeLessThan(256 * MiB)
    expect(sender.heap).toBeLessThan(256 * MiB)
    expect(await digestFile(await (await exported(b)).path())).toBe(
      await digestFile(path),
    )
    await b
      .locator('.transfer-row')
      .getByRole('button', { name: 'Prepare video' })
      .click()
    await expect(b.locator('.transfer-drawer')).toHaveCount(0, {
      timeout: 180000,
    })
    await ready(b)
    await expect
      .poll(() =>
        b.locator('video').evaluate((v) => (v as HTMLVideoElement).currentTime),
      )
      .toBeGreaterThan(1)
  } finally {
    clearInterval(sample)
  }
})

test('a browser without OPFS gets an explanation and no fallback receiver', async ({
  room,
}) => {
  const [page] = await room(1)
  await page.addInitScript(() => {
    Object.defineProperty(navigator.storage, 'getDirectory', {
      value: undefined,
    })
  })
  await page.reload()
  await drawer(page)
  await expect(page.locator('.transfer-drawer [role="alert"]')).toContainText(
    'writable private browser storage',
  )
  await expect(button(page, 'Send file')).toHaveCount(0)
  expect((await metrics(page)).opens).toBe(0)
})

test('decline sends no bytes and deletion is explicit', async ({ room }) => {
  const [a, b] = await room()
  await offer(a, sample)
  await drawer(b)
  await button(b, 'Decline').click()
  await expect(status(a)).toHaveText('Rejected')
  expect((await metrics(a)).opens).toBe(0)
  expect((await metrics(a)).payload).toBe(0)
  b.once('dialog', (d) => void d.accept())
  await button(b, 'Remove').click()
  await expect(b.locator('.transfer-row')).toHaveCount(0)
})

test('sender channel loss, a corrupted block and a server restart preserve the file', async ({
  room,
  request,
}, info) => {
  test.setTimeout(95000)
  const [a, b] = await room()
  const path = await movie(info.outputPath('restart.mp4'), 24)
  await b.evaluate(() => (window.rtcTest.delay = 140))
  await a.evaluate(() => (window.rtcTest.corrupt = true))
  await offer(a, path)
  await accept(b)
  await progress(b, MiB)
  const previous = await metrics(b)
  expect(
    (await request.post('http://127.0.0.1:4312/restart')).ok(),
  ).toBeTruthy()
  await progress(b, previous.acks)
  await expect(b.locator('.lobby-actions .connection')).toHaveText(
    'Connected',
    { timeout: 15000 },
  )
  expect((await metrics(b)).opens).toBe(previous.opens)
  await interrupt(a, b, a)
  await expect(status(b)).toHaveText('Completed', { timeout: 45000 })
  const sender = await metrics(a)
  expect(sender.repeated).toBe(0)
  expect(sender.payload).toBeGreaterThanOrEqual(25 * MiB)
  expect(await digestFile(await (await exported(b)).path())).toBe(
    await digestFile(path),
  )
})

test('receiver and sender refresh, pause, wrong-file rejection and reselection', async ({
  room,
}, info) => {
  test.setTimeout(120000)
  const [a, b] = await room()
  const path = await movie(info.outputPath('original.mp4'), 28)
  const wrong = await movie(info.outputPath('different.mp4'), 28, true)
  await b.evaluate(() => (window.rtcTest.delay = 150))
  await offer(a, path)
  await accept(b)
  await progress(b, MiB)
  await button(b, 'Pause').click()
  await expect(status(a)).toHaveText('Paused')
  const floor = (await metrics(b)).acks
  await a.evaluate((n) => (window.rtcTest.lowOffset = n), floor)
  await button(b, 'Resume').click()
  await progress(b, floor + MiB)
  await b.addInitScript(() => {
    window.addEventListener('DOMContentLoaded', () => {
      window.rtcTest.delay = 180
    })
  })
  const before = (await metrics(b)).acks
  await b.reload()
  await drawer(b)
  await progress(b, before)
  expect((await metrics(a)).repeated).toBe(0)
  const checkpoint = (await metrics(b)).acks
  await a.reload()
  await drawer(a)
  await expect(status(a)).toHaveText('Waiting for source file')
  await a.getByLabel('Original source file').setInputFiles(wrong)
  await expect(a.locator('.transfer-row')).toContainText('File contents differ')
  expect((await metrics(a)).payload).toBe(0)
  await a.evaluate((n) => (window.rtcTest.lowOffset = n), checkpoint)
  await a.getByLabel('Original source file').setInputFiles(path)
  await expect(status(b)).toHaveText('Completed', { timeout: 50000 })
  expect((await metrics(a)).repeated).toBe(0)
  expect(await digestFile(await (await exported(b)).path())).toBe(
    await digestFile(path),
  )
  await b.reload()
  await drawer(b)
  await expect(status(b)).toHaveText('Completed')
  expect(await digestFile(await (await exported(b)).path())).toBe(
    await digestFile(path),
  )
})

test('slow receiver cannot stall the other recipient', async ({
  room,
}, info) => {
  test.setTimeout(90000)
  const [a, b, c] = await room(3)
  const path = await movie(info.outputPath('shared.mp4'), 16)
  await b.evaluate(() => (window.rtcTest.delay = 500))
  await drawer(a)
  for (const [name, recipient] of [
    ['Bob', b],
    ['Carol', c],
  ] as const) {
    await a.getByLabel('Recipient').selectOption({ label: 'To ' + name })
    await a.getByLabel('File to send').setInputFiles(path)
    await accept(recipient)
  }
  await expect(status(c)).toHaveText('Completed', { timeout: 30000 })
  const slow = await metrics(b)
  console.log('Slow receiver bytes at fast completion', slow.acks)
  expect(slow.acks).toBeGreaterThan(0)
  expect(slow.acks).toBeLessThan(16 * MiB)
  await expect(status(b)).toHaveText('Completed', { timeout: 35000 })
  await expect(a.locator('.transfer-row [role="status"]')).toHaveText([
    'Completed',
    'Completed',
  ])
  for (const page of [b, c])
    expect(await digestFile(await (await exported(page)).path())).toBe(
      await digestFile(path),
    )
})

test('insufficient quota and worker write failure can be retried', async ({
  room,
}, info) => {
  const [a, b] = await room()
  const path = await movie(info.outputPath('retry.mp4'), 6)
  await offer(a, path)
  await b.evaluate(() => {
    const estimate = navigator.storage.estimate.bind(navigator.storage)
    let first = true
    navigator.storage.estimate = async () => {
      if (first) {
        first = false
        return { quota: 1024, usage: 0 }
      }
      navigator.storage.estimate = estimate
      throw new DOMException('Storage unavailable', 'SecurityError')
    }
  })
  await accept(b)
  await expect(b.locator('.transfer-row')).toContainText('Free disk space')
  expect((await metrics(a)).payload).toBe(0)
  await button(b, 'Retry').click()
  await expect(b.locator('.transfer-row')).toContainText(
    'Check site permissions',
  )
  expect((await metrics(a)).payload).toBe(0)
  await b.evaluate(() => (window.rtcTest.denyWrite = true))
  await button(b, 'Retry').click()
  await expect(b.locator('.transfer-row')).toContainText('Cannot write')
  expect((await metrics(b)).acks).toBe(0)
  await button(b, 'Retry').click()
  await expect(status(b)).toHaveText('Completed', { timeout: 25000 })
  b.once('dialog', (d) => void d.accept())
  await button(b, 'Remove').click()
  await expect(b.locator('.transfer-row')).toHaveCount(0)
  await b.reload()
  await drawer(b)
  await expect(b.getByLabel('Recipient')).toBeVisible()
  await expect(b.locator('.transfer-row')).toHaveCount(0)
})

test('queue requests match a verified track without adding a duplicate', async ({
  room,
}) => {
  const [a, b] = await room()
  for (const p of [a, b]) await p.getByRole('link', { name: 'Music' }).click()
  await expect(button(a, 'Add tracks')).toBeEnabled()
  await a.locator('input[accept^="audio"]').setInputFiles({
    name: 'quiet.wav',
    mimeType: 'audio/wav',
    buffer: silentWav(),
  })
  await b.getByRole('button', { name: /Request audio/ }).click()
  await button(b, 'Request from Alice').click()
  await drawer(a)
  await button(a, 'Share with Bob').click()
  await button(b, 'Accept').click()
  await button(b, 'Match track').click()
  await expect(b.locator('.queue li')).toHaveCount(1)
  await expect(b.locator('.queue li')).not.toContainText('Missing local file')
  await expect(b.locator('audio')).toHaveAttribute('src', /^blob:/)
})

test('an external subtitle can be shared and explicitly loaded', async ({
  room,
}) => {
  const [a, b] = await room()
  await a.getByLabel('Choose or replace local video').setInputFiles(sample)
  await ready(a)
  await b.getByLabel('Choose your local copy').setInputFiles(sample)
  await ready(b)
  for (const p of [a, b])
    await p.getByText('Subtitles & appearance', { exact: true }).click()
  await a
    .getByLabel('Choose local subtitle file')
    .setInputFiles(resolve('e2e/fixtures/captions.srt'))
  await button(a, 'Share subtitle').click()
  await button(a, 'Send subtitle · captions.srt').click()
  await accept(b)
  await button(b, 'Load subtitles').click()
  await expect(b.locator('.local-readiness')).toContainText('Subtitles ready')
  await expect(b.locator('video track')).toHaveAttribute('src', /^blob:/)
})

test('the receiver keeps checkpoints through host departure and room expiry revokes access', async ({
  room,
  request,
}, info) => {
  test.skip(
    !!process.env.E2E_SUPABASE_URL,
    'Expiry injection is confined to the HTTP fixture',
  )
  const [a, b] = await room()
  const roomId = b.url().split('/').at(-1)
  await b.evaluate(() => (window.rtcTest.delay = 300))
  await offer(a, await movie(info.outputPath('leave.mp4'), 24))
  await accept(b)
  await progress(b, MiB)
  await close(a)
  await button(a, 'Leave room').click()
  await expect(status(b)).toHaveText('Waiting for sender', { timeout: 15000 })
  await expect
    .poll(
      async () =>
        await b.evaluate(() =>
          window.rtcTest.peers.every((p) => p.connectionState === 'closed'),
        ),
    )
    .toBe(true)
  expect(
    (
      await request.post('http://127.0.0.1:54329/test/expire', {
        data: { roomId },
      })
    ).ok(),
  ).toBeTruthy()
  await expect(button(b, 'File transfers')).toHaveCount(0, { timeout: 20000 })
  await expect(b.getByText(/room has expired/i)).toBeVisible()
})

test('cancellation closes connections, retains no playable partial file and permits deletion on mobile', async ({
  room,
}, info) => {
  const [a, b] = await room()
  await b.setViewportSize({ width: 360, height: 760 })
  await b.evaluate(() => (window.rtcTest.delay = 250))
  await offer(a, await movie(info.outputPath('cancel.mp4'), 12))
  await accept(b)
  await progress(b, MiB)
  expect(
    await b
      .locator('.transfer-drawer')
      .evaluate((d) => d.scrollWidth <= d.clientWidth),
  ).toBeTruthy()
  b.once('dialog', (d) => void d.accept())
  await button(b, 'Cancel').click()
  await expect(status(b)).toHaveText('Cancelled')
  await expect(status(a)).toHaveText('Cancelled')
  await expect(button(b, 'Save to device')).toHaveCount(0)
  b.once('dialog', (d) => void d.accept())
  await button(b, 'Remove').click()
  await expect(b.locator('.transfer-row')).toHaveCount(0)
  await b.keyboard.press('Escape')
  await expect(button(b, 'File transfers')).toBeFocused()
})

test('recovery drops a corrupt checkpoint and requests only damaged or missing blocks', async ({
  room,
}, info) => {
  const [a, b] = await room()
  const file = await movie(info.outputPath('corrupt.mp4'), 18)
  await b.evaluate(() => (window.rtcTest.delay = 200))
  await offer(a, file)
  await accept(b)
  await progress(b, 2 * MiB)
  await button(b, 'Pause').click()
  await expect(status(a)).toHaveText('Paused')
  const before = await metrics(b)
  await b.evaluate(async () => {
    const dir = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle('afterhours-transfers-v1')
    const files = dir as FileSystemDirectoryHandle & {
      keys: () => AsyncIterable<string>
    }
    for await (const key of files.keys()) {
      const handle = await dir.getFileHandle(key)
      const stream = await handle.createWritable({ keepExistingData: true })
      await stream.write({
        type: 'write',
        position: 3,
        data: new Uint8Array([191]),
      })
      await stream.close()
    }
  })
  await a.evaluate((n) => (window.rtcTest.lowOffset = n), before.acks)
  await button(b, 'Resume').click()
  await expect(status(b)).toHaveText('Completed', { timeout: 30000 })
  expect((await metrics(a)).repeated).toBe(MiB)
  expect(await digestFile(await (await exported(b)).path())).toBe(
    await digestFile(file),
  )
})

test('simultaneous offers share a single pair connection through an ICE restart', async ({
  room,
}, info) => {
  const [a, b] = await room()
  const files = await Promise.all([
    movie(info.outputPath('one.mp4'), 14),
    movie(info.outputPath('two.mp4'), 15),
  ])
  for (const p of [a, b]) await p.evaluate(() => (window.rtcTest.delay = 300))
  await Promise.all([drawer(a), drawer(b)])
  for (const p of [a, b]) await expect(p.getByLabel('Recipient')).toBeVisible()
  await Promise.all(
    [a, b].map((p, i) => p.getByLabel('File to send').setInputFiles(files[i])),
  )
  await Promise.all([a, b].map((p) => button(p, 'Accept').click()))
  await Promise.all([a, b].map((p) => progress(p, MiB)))
  // Inject a transport failure notification, then use the real browser
  // restartIce, SDP and ICE exchange. The separate close tests break delivery.
  // Install both observers before triggering either endpoint. The follower's
  // restart request can reach the leader before the next Playwright call.
  await Promise.all(
    [a, b].map((p) =>
      p.evaluate(() => {
        const pc = window.rtcTest.peers.at(-1)!
        const restart = pc.restartIce.bind(pc)
        pc.restartIce = () => {
          document.body.dataset.restarted = 'yes'
          restart()
        }
        const previous = pc.remoteDescription?.sdp
        pc.addEventListener('signalingstatechange', () => {
          if (
            pc.signalingState === 'stable' &&
            pc.remoteDescription?.sdp !== previous
          )
            document.body.dataset.renegotiated = 'yes'
        })
      }),
    ),
  )
  await Promise.all(
    [a, b].map((p) =>
      p.evaluate(() => {
        const pc = window.rtcTest.peers.at(-1)!
        Object.defineProperty(pc, 'connectionState', {
          value: 'failed',
          configurable: true,
        })
        pc.dispatchEvent(new Event('connectionstatechange'))
        Reflect.deleteProperty(pc, 'connectionState')
      }),
    ),
  )
  await expect
    .poll(async () =>
      Promise.all(
        [a, b].map((p) => p.locator('body').getAttribute('data-restarted')),
      ).then((arr) => arr.filter(Boolean).length),
    )
    .toBe(1)
  for (const p of [a, b]) {
    await expect(p.locator('body')).toHaveAttribute('data-renegotiated', 'yes')
    await expect(p.locator('.transfer-row [role="status"]')).toHaveText(
      ['Completed', 'Completed'],
      { timeout: 30000 },
    )
    expect((await metrics(p)).opens).toBe(1)
  }
})

test('a false original digest cannot complete or regain consent on reload', async ({
  room,
}) => {
  const [a, b] = await room()
  // The source advertises a wrong original digest, but supplies correct block
  // digests. Only verification against the full disk copy can catch this.
  await a.evaluate(() => {
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (data, options) {
      if (data?.job?.op === 'hash') {
        queueMicrotask(() =>
          this.dispatchEvent(
            new MessageEvent('message', {
              data: { id: data.id, value: '0'.repeat(64) },
            }),
          ),
        )
        return
      }
      send.call(this, data, options as StructuredSerializeOptions)
    }
  })
  await offer(a, sample)
  await accept(b)
  await expect(b.locator('.transfer-row')).toContainText(
    'File identity mismatch',
  )
  expect((await metrics(b)).acks).toBe((await readFile(sample)).length)
  await b.reload()
  await drawer(b)
  await expect(status(b)).toHaveText('Failed')
  await expect(button(b, 'Retry')).toHaveCount(0)
  await expect(button(b, 'Save to device')).toHaveCount(0)
  expect((await metrics(b)).opens).toBe(0)
})

test('a missing completed OPFS copy is detected on re-entry', async ({
  room,
}) => {
  const [a, b] = await room()
  await offer(a, sample)
  await accept(b)
  await expect(status(b)).toHaveText('Completed')
  await b.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    await root.removeEntry('afterhours-transfers-v1', { recursive: true })
  })
  await b.reload()
  await drawer(b)
  await expect(status(b)).toHaveText('Failed')
  await expect(b.locator('.transfer-row')).toContainText('missing or truncated')
  await expect(button(b, 'Save to device')).toHaveCount(0)
})

test('both browser processes restart and resume the same committed copy', async ({
  room,
}, info) => {
  test.setTimeout(90000)
  const profiles = await mkdtemp(resolve(tmpdir(), 'foyer-transfer-'))
  const paths = ['sender', 'receiver'].map((name) => resolve(profiles, name))
  let pages: Page[] = []
  const shutdown = () =>
    Promise.all(pages.map((page) => page.context().close()))
  try {
    pages = await room(2, paths)
    const [a, b] = pages
    const url = a.url()
    const original = await movie(info.outputPath('reopen.mp4'), 20)
    await b.evaluate(() => (window.rtcTest.delay = 250))
    await offer(a, original)
    await accept(b)
    await progress(b, MiB)
    const floor = (await metrics(b)).acks
    await shutdown()
    pages = await room(2, paths, url)
    const [sender, recipient] = pages
    await Promise.all(pages.map((p) => drawer(p)))
    await expect(status(sender)).toHaveText('Waiting for source file')
    await expect(status(recipient)).toHaveText('Waiting for sender')
    await sender.evaluate((n) => (window.rtcTest.lowOffset = n), floor)
    await sender.getByLabel('Original source file').setInputFiles(original)
    await expect(status(recipient)).toHaveText('Completed', { timeout: 35000 })
    expect((await metrics(sender)).repeated).toBe(0)
    expect(await digestFile(await (await exported(recipient)).path())).toBe(
      await digestFile(original),
    )
  } finally {
    await shutdown()
    await rm(profiles, { recursive: true, force: true })
  }
})

test('cancellation while hashing or verifying cannot publish late work', async ({
  room,
}) => {
  const [a, b] = await room()
  const cancel = async (page: Page) => {
    page.once('dialog', (d) => void d.accept())
    await button(page, 'Cancel').click()
    await expect(status(page)).toHaveText('Cancelled')
  }
  for (const p of [a, b])
    await p.evaluate(
      (phase) => {
        const send = Worker.prototype.postMessage
        Worker.prototype.postMessage = function (data, options) {
          if (data?.job?.op === phase && (phase === 'hash' || data.job.final)) {
            document.body.dataset.held = phase
            return
          }
          send.call(this, data, options as StructuredSerializeOptions)
        }
      },
      p === a ? 'hash' : 'inspect',
    )
  await drawer(a)
  await expect(a.getByLabel('Recipient')).toBeVisible()
  await a.getByLabel('File to send').setInputFiles(sample)
  await expect(a.locator('body')).toHaveAttribute('data-held', 'hash')
  await cancel(a)
  expect((await metrics(a)).opens).toBe(0)
  await a.reload()
  await offer(a, sample)
  await accept(b)
  await expect(b.locator('body')).toHaveAttribute('data-held', 'inspect')
  await expect(status(b)).toHaveText('Verifying')
  await cancel(b)
  await expect(status(a)).toHaveText('Cancelled')
  await b.reload()
  await drawer(b)
  await expect(status(b)).toHaveText('Cancelled')
  await expect(button(b, 'Save to device')).toHaveCount(0)
})

test('recipient departure never silently redirects an offer', async ({
  room,
}) => {
  const [a, b] = await room(3)
  await drawer(a)
  const recipient = a.getByLabel('Recipient')
  await recipient.selectOption({ label: 'To Bob' })
  await button(b, 'Leave room').click()
  await expect(recipient).toHaveValue('')
  await expect(button(a, 'Send file')).toBeDisabled()
  await recipient.selectOption({ label: 'To Carol' })
  await expect(button(a, 'Send file')).toBeEnabled()
})

test('progressive fast-start playback admits decoded frames before final verification', async ({
  room,
}, info) => {
  test.setTimeout(120000)
  const { path, total, a, b } = await pattern(
    room,
    info.outputPath('pattern.mp4'),
  )
  await b.evaluate(() => {
    window.rtcTest.delay = 420
  })
  const session = await b.context().newCDPSession(b)
  await session.send('Performance.enable')
  const cpu = async () =>
    (await session.send('Performance.getMetrics')).metrics.find(
      (m) => m.name === 'TaskDuration',
    )!.value
  const taskStart = await cpu()
  const start = Date.now()
  await button(b, 'Watch while downloading').click()
  const join = button(b, 'Join playback')
  await expect(join).toBeDisabled()
  await close(a)
  await expect(join).toBeEnabled({ timeout: 31000 })
  const prebuffer = Date.now() - start
  await join.click()
  await ready(b)
  await b
    .locator('video')
    .first()
    .evaluate((el: HTMLVideoElement) => {
      el.dataset.stream = el.src
      el.dataset.waits = '0'
      el.addEventListener('waiting', () => {
        el.dataset.waits = String(Number(el.dataset.waits) + 1)
        el.dataset.waiting = String(performance.now())
      })
      el.addEventListener('playing', () => {
        if (el.dataset.waiting) {
          el.dataset.stalled = String(
            Number(el.dataset.stalled || 0) +
              performance.now() -
              Number(el.dataset.waiting),
          )
          delete el.dataset.waiting
        }
      })
      el.requestVideoFrameCallback((_, f) => {
        el.dataset.decoded = String(f.mediaTime)
      })
    })
  await button(a, 'Play playback').click()
  const time = (page: Page) =>
    page
      .locator('video')
      .first()
      .evaluate((v) => (v as HTMLVideoElement).currentTime)
  await expect.poll(() => time(b)).toBeGreaterThan(0.25)
  await expect(b.locator('video').first()).toHaveAttribute('data-decoded', /.+/)
  const first = Date.now() - start
  const at = (await metrics(b)).acks
  expect(at).toBeLessThan(total)
  await progress(b, at)
  const [ta, tb] = await Promise.all([time(a), time(b)])
  await interrupt(b, b, a)
  const seekStart = Date.now()
  await b
    .locator('video')
    .first()
    .evaluate((el: HTMLVideoElement) => {
      el.addEventListener(
        'seeked',
        () =>
          el.requestVideoFrameCallback((_, f) => {
            el.dataset.sought = String(f.mediaTime)
          }),
        { once: true },
      )
    })
  const slider = a.getByRole('slider', { name: 'Seek playback' })
  await slider.fill('85')
  await slider.dispatchEvent('pointerup')
  await expect
    .poll(
      () =>
        b
          .locator('video')
          .first()
          .evaluate((v) => Number(v.dataset.sought)),
      { timeout: 18000 },
    )
    .toBeGreaterThan(84)
  const seek = Date.now() - seekStart
  expect((await metrics(b)).acks).toBeLessThan(total)
  await drawer(b)
  await expect(status(b)).toHaveText('Completed', { timeout: 40000 })
  const elapsed = Date.now() - start
  const stats = await metrics(b)
  await expect
    .poll(
      () =>
        b
          .locator('video')
          .first()
          .evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 85.5),
      { timeout: 12000 },
    )
    .toBe(true)
  const playback = await b
    .locator('video')
    .first()
    .evaluate((el: HTMLVideoElement) => ({
      waits: el.dataset.waits,
      stalled: el.dataset.stalled,
      continuous: el.dataset.stream === el.src,
    }))
  expect(playback.continuous).toBe(true)
  const usage = await b.evaluate(
    async () => (await navigator.storage.estimate()).usage,
  )
  console.log(
    'progressive loopback',
    JSON.stringify({
      total,
      prebuffer,
      first,
      at,
      elapsed,
      seek,
      drift: Math.abs(ta - tb),
      playback,
      usage,
      taskSeconds: (await cpu()) - taskStart,
      stats,
    }),
  )
  expect(await time(b)).toBeGreaterThan(tb)
  expect(await digestFile(await (await exported(b)).path())).toEqual(
    await digestFile(path),
  )
})

test('everyone receives separate offers and a retained download works in another room', async ({
  room,
}) => {
  const [a, b, c] = await room(3)
  await drawer(a)
  await a.getByLabel('Recipient').selectOption('all')
  await a.getByLabel('File to send').setInputFiles(sample)
  await drawer(c)
  await button(c, 'Decline').click()
  await accept(b)
  await expect(status(b)).toHaveText('Completed')
  expect((await metrics(c)).acks).toBe(0)
  await close(b)
  await button(b, 'Device library').click()
  const retention = b.getByLabel(/Expire after last use/)
  await retention.selectOption('30')
  await expect(retention).toHaveValue('30')
  await button(b, 'Keep on this device').click()
  await expect(button(b, 'Unpin')).toBeEnabled()
  await button(b, 'Close').click()
  await button(b, 'Leave room').click()
  await button(b, 'Create room').click()
  // Device library also exists on the home screen while creation is pending.
  await expect(button(b, 'Leave room')).toBeVisible()
  await button(b, 'Device library').click()
  await expect(button(b, 'Unpin')).toBeVisible()
  await button(b, 'Use in room').click()
  await ready(b)
  await button(b, 'Play playback').click()
  await expect
    .poll(() =>
      b
        .locator('video')
        .first()
        .evaluate((v) => (v as HTMLVideoElement).currentTime),
    )
    .toBeGreaterThan(0.2)
})

test('tail metadata falls back to full verification and local playback', async ({
  room,
}, info) => {
  const path = info.outputPath('tail.mp4')
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x180:rate=24',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=330',
    '-t',
    '8',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    path,
  ])
  const [a, b] = await room()
  await a.getByLabel('Choose or replace local video').setInputFiles(path)
  await ready(a)
  await button(a, 'Share video').click()
  await button(a, 'Send video · tail.mp4').click()
  await expect(status(a)).toHaveText('Awaiting acceptance')
  await drawer(b)
  await button(b, 'Watch while downloading').click()
  await expect(
    b.getByText(/Progressive playback requires a fast-start/),
  ).toBeVisible({ timeout: 15000 })
  await expect(button(b, 'Join playback')).toHaveCount(0)
  await drawer(b)
  await expect(status(b)).toHaveText('Completed')
  expect(await digestFile(await (await exported(b)).path())).toEqual(
    await digestFile(path),
  )
  await b
    .locator('.transfer-row')
    .getByRole('button', { name: 'Prepare video' })
    .click()
  await ready(b)
})

async function pattern(room: () => Promise<Page[]>, path: string) {
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=24',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=330',
    '-t',
    '105',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-b:v',
    '2M',
    '-g',
    '48',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    path,
  ])
  const total = (await stat(path)).size
  const [a, b] = await room()
  await a.getByLabel('Choose or replace local video').setInputFiles(path)
  await ready(a)
  await button(a, 'Share video').click()
  await button(a, 'Send video · pattern.mp4').click()
  await expect(status(a)).toHaveText('Awaiting acceptance')
  await drawer(b)
  return { a, b, path, total }
}
test('progressive slow transport raises the buffer target, then admits after bandwidth recovers', async ({
  room,
}, info) => {
  test.setTimeout(85000)
  const { path, a, b, total } = await pattern(
    room,
    info.outputPath('pattern.mp4'),
  )
  await a.evaluate(() => {
    // Shape real outbound channel sends. Only one transfer is active and
    // receiver credits bound the queued payload to three logical blocks.
    const create = RTCPeerConnection.prototype.createDataChannel
    RTCPeerConnection.prototype.createDataChannel = function (...args) {
      const channel = create.apply(this, args)
      const send = channel.send.bind(channel)
      let outgoing = Promise.resolve()
      channel.send = (packet: unknown) => {
        if (!(packet instanceof ArrayBuffer))
          throw new Error('Expected binary frames')
        outgoing = outgoing.then(async () => {
          if (
            !document.body.dataset.unlimited &&
            new Uint8Array(packet)[3] === 3
          )
            await new Promise((done) =>
              setTimeout(done, (packet.byteLength * 1000) / (200 * 1024)),
            )
          if (channel.readyState === 'open') send(packet)
        })
      }
      return channel
    }
  })
  await button(b, 'Watch while downloading').click()
  await expect(b.getByText(/Download slower than playback/)).toBeVisible({
    timeout: 47000,
  })
  await expect(button(b, 'Join playback')).toBeDisabled()
  const slow = await metrics(b)
  console.log('200 KiB/s sender pacing', slow.acks, slow.last - slow.first)
  expect(slow.acks).toBeGreaterThan(0)
  expect(slow.acks).toBeLessThan(total)
  await a.evaluate(() => {
    document.body.dataset.unlimited = 'yes'
  })
  await expect(button(b, 'Join playback')).toBeEnabled({ timeout: 20000 })
  await drawer(b)
  await expect(status(b)).toHaveText('Completed', { timeout: 25000 })
  expect(await digestFile(await (await exported(b)).path())).toEqual(
    await digestFile(path),
  )
})

test('the first transfer message survives a late receiver open callback', async ({
  room,
}, info) => {
  const [a, b] = await room()
  const path = await movie(info.outputPath('startup.mp4'), 3)
  await b.evaluate(() => {
    const create = RTCPeerConnection.prototype.createDataChannel
    RTCPeerConnection.prototype.createDataChannel = function (...args) {
      const dc = create.apply(this, args)
      // Hold the application's open handler until the negotiated channel
      // delivers its first real message. Keep delivery and ordering intact.
      dc.addEventListener('open', (e) => e.stopImmediatePropagation(), {
        once: true,
      })
      dc.addEventListener(
        'message',
        () => {
          document.body.dataset.earlyMessage = 'yes'
          setTimeout(() => dc.dispatchEvent(new Event('open')), 50)
        },
        { once: true },
      )
      return dc
    }
  })
  await offer(a, path)
  await accept(b)
  await expect(b.locator('body')).toHaveAttribute('data-early-message', 'yes')
  await progress(b, 0, 8000)
  await expect(status(a)).toHaveText('Completed', { timeout: 20000 })
  expect((await metrics(a)).opens).toBe(1)
  expect(await digestFile(await (await exported(b)).path())).toBe(
    await digestFile(path),
  )
})

test('a missed low-buffer event cannot strand the first block', async ({
  room,
}, info) => {
  const [a, b] = await room()
  const path = await movie(info.outputPath('backpressure.mp4'), 4)
  await a.evaluate(() => {
    const create = RTCPeerConnection.prototype.createDataChannel
    RTCPeerConnection.prototype.createDataChannel = function (...args) {
      const dc = create.apply(this, args)
      dc.addEventListener('bufferedamountlow', (e) => {
        if (window.rtcTest.payload < 1024 * 1024) {
          document.body.dataset.missedDrain = 'yes'
          e.stopImmediatePropagation()
        }
      })
      return dc
    }
  })
  await offer(a, path)
  await accept(b)
  await expect(a.locator('body')).toHaveAttribute('data-missed-drain', 'yes')
  await progress(b, 0, 9000)
  await expect(status(a)).toHaveText('Completed', { timeout: 20000 })
  expect((await metrics(a)).opens).toBe(1)
  expect(await digestFile(await (await exported(b)).path())).toBe(
    await digestFile(path),
  )
})

for (const side of ['sender', 'receiver']) {
  test(`a silent first channel on the ${side} reconnects before any bytes commit`, async ({
    room,
  }, info) => {
    const [a, b] = await room()
    const path = await movie(info.outputPath('silent.mp4'), 3)
    await (side === 'sender' ? a : b).evaluate(() => {
      const create = RTCPeerConnection.prototype.createDataChannel
      RTCPeerConnection.prototype.createDataChannel = function (...args) {
        const dc = create.apply(this, args)
        if (window.rtcTest.channels.length === 1) dc.send = () => {}
        return dc
      }
    })
    await offer(a, path)
    await accept(b)
    await expect(
      b.getByText(
        side === 'sender'
          ? 'Waiting for the sender to start.'
          : 'Receiving the first block. Progress updates after verification.',
      ),
    ).toBeVisible()
    await expect(
      a.getByText('Waiting for the receiver to confirm saved blocks.'),
    ).toBeVisible()
    expect((await metrics(b)).acks).toBe(0)
    await progress(b, 0, 25000)
    expect((await metrics(b)).opens).toBeGreaterThan(1)
    await expect(status(a)).toHaveText('Completed', { timeout: 20000 })
    expect(await digestFile(await (await exported(b)).path())).toBe(
      await digestFile(path),
    )
  })
}
