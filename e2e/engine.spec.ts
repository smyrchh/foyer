import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'

for (const audioId of [2, 3]) {
  test(`incremental local track ${audioId} decodes the selected frequency and bounds output`, async ({
    page,
    browser,
  }) => {
    await page.goto('/')
    await page.evaluate(() => {
      const picker = document.createElement('input')
      picker.type = 'file'
      picker.id = 'probe'
      document.body.append(picker)
    })
    await page
      .locator('#probe')
      .setInputFiles(resolve('e2e/fixtures/tracks.mkv'))
    const result = await page.evaluate(async (id) => {
      const path = '/src/features/playback/engine/prepare.ts'
      const {
        prepare,
      }: typeof import('../apps/web/src/features/playback/engine/prepare') =
        await import(path)
      const file = document.querySelector<HTMLInputElement>('#probe')!.files![0]
      const v = document.createElement('video')
      document.body.append(v)
      const context = new AudioContext()
      const fft = context.createAnalyser()
      context.createMediaElementSource(v).connect(fft)
      await context.resume()
      const errors: string[] = []
      const clock = performance.now()
      let inspection = 0
      const source = await prepare(
        file,
        new AbortController().signal,
        (text) => {
          if (text.startsWith('Checking'))
            inspection = performance.now() - clock
        },
        (error) => errors.push(error),
        { force: true, audioId: id, position: 0 },
      )
      try {
        source.attach?.(v)
        v.src = source.url
        await v.play()
        const first = performance.now() - clock
        const until = async (test: () => boolean) => {
          const start = performance.now()
          while (!test()) {
            if (errors.length || performance.now() - start > 8000)
              throw new Error(errors.join(' ') || 'Timed out waiting for media')
            await new Promise((resolve) => setTimeout(resolve, 20))
          }
        }
        await until(() => v.buffered.length > 0 && v.buffered.end(0) >= 20)
        const rate = (v.buffered.end(0) * 1000) / (performance.now() - clock)
        await until(() => v.currentTime > 0.5)
        const spectrum = new Float32Array(fft.frequencyBinCount)
        fft.getFloatFrequencyData(spectrum)
        const frequency =
          (spectrum.indexOf(Math.max(...spectrum)) * context.sampleRate) /
          fft.fftSize
        v.pause()
        const ahead = v.buffered.end(0) - v.currentTime
        const seeks = []
        for (const target of [62, 7, 52, 10]) {
          const start = performance.now()
          v.currentTime = target
          await until(() => !v.seeking && v.readyState >= 2)
          seeks.push(Math.round(performance.now() - start))
        }
        return {
          mode: source.mode,
          inspection,
          first,
          rate,
          frequency,
          ahead,
          seeks,
          errors,
        }
      } finally {
        source.dispose()
        v.removeAttribute('src')
        v.load()
        v.remove()
        URL.revokeObjectURL(source.url)
        await context.close()
      }
    }, audioId)
    console.log(browser.version(), result)
    expect(result.errors).toEqual([])
    expect(result.ahead).toBeLessThan(32)
    expect(
      Math.abs(result.frequency - (audioId === 2 ? 440 : 880)),
    ).toBeLessThan(35)
  })
}

test('six-minute stream evicts old media during accelerated playback', async ({
  page,
  browser,
}) => {
  test.setTimeout(95000)
  await page.goto('/')
  await page.evaluate(() => {
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.id = 'probe'
    document.body.append(picker)
  })
  await page
    .locator('#probe')
    .setInputFiles(resolve('e2e/fixtures/seek-six-minutes.mkv'))
  const inspector = await page.context().newCDPSession(page)
  const heap = async () =>
    Math.round(
      (await inspector.send('Runtime.getHeapUsage')).usedSize / 1024 / 1024,
    )
  const samples = [await heap()]
  await page.exposeFunction('sampleHeap', async () => {
    samples.push(await heap())
  })
  const result = await page.evaluate(async () => {
    const path = '/src/features/playback/engine/prepare.ts'
    const {
      prepare,
    }: typeof import('../apps/web/src/features/playback/engine/prepare') =
      await import(path)
    const file = document.querySelector<HTMLInputElement>('#probe')!.files![0]
    const v = document.createElement('video')
    v.muted = true
    document.body.append(v)
    const errors: string[] = []
    const source = await prepare(
      file,
      new AbortController().signal,
      () => {},
      (e) => errors.push(e),
      { force: true, position: 0 },
    )
    try {
      source.attach?.(v)
      v.src = source.url
      await v.play()
      v.playbackRate = 8
      let waiting = 0,
        maxSpan = 0,
        lastStart = 0,
        nextSample = 0
      v.onwaiting = () => waiting++
      while (!v.ended && !errors.length) {
        if (v.buffered.length) {
          lastStart = v.buffered.start(0)
          maxSpan = Math.max(
            maxSpan,
            v.buffered.end(v.buffered.length - 1) - lastStart,
          )
        }
        if (v.currentTime >= nextSample) {
          await Reflect.get(window, 'sampleHeap')()
          nextSample += 60
        }
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      return { waiting, maxSpan, lastStart, time: v.currentTime, errors }
    } finally {
      source.dispose()
      URL.revokeObjectURL(source.url)
      v.remove()
    }
  })
  console.log(browser.version(), result, 'main JS heap MiB', samples)
  expect(result.errors).toEqual([])
  expect(result.time).toBeGreaterThan(355)
  expect(result.lastStart).toBeGreaterThan(300)
  expect(result.maxSpan).toBeLessThan(60)
})

test('a timeupdate before seeking cannot classify the previous buffer as a track gap', async ({
  page,
}) => {
  await page.goto('/')
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.id = 'probe'
    input.type = 'file'
    document.body.append(input)
  })
  await page.locator('#probe').setInputFiles(resolve('e2e/fixtures/tracks.mkv'))
  const result = await page.evaluate(async () => {
    const path = '/src/features/playback/engine/prepare.ts'
    const {
      prepare,
    }: typeof import('../apps/web/src/features/playback/engine/prepare') =
      await import(path)
    const file = document.querySelector<HTMLInputElement>('#probe')!.files![0]
    const video = document.createElement('video')
    document.body.append(video)
    const errors: string[] = []
    const source = await prepare(
      file,
      new AbortController().signal,
      () => {},
      (message) => errors.push(message),
      { force: true, audioId: 3, position: 0 },
    )
    const until = async (condition: () => boolean) => {
      const started = performance.now()
      while (!condition()) {
        if (errors.length || performance.now() - started > 8000)
          throw new Error(errors.join(' ') || 'Timed out waiting for media')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    try {
      source.attach?.(video)
      video.src = source.url
      await video.play()
      video.pause()
      video.currentTime = 32
      await until(
        () =>
          !video.seeking &&
          video.buffered.length > 0 &&
          video.buffered.start(0) > 2 &&
          video.buffered.end(0) >= 56,
      )
      video.currentTime = 2
      // Force the observed event order with real transcoded media.
      video.dispatchEvent(new Event('timeupdate'))
      await until(() => !video.seeking && video.readyState >= 2)
      return { errors, position: video.currentTime }
    } finally {
      source.dispose()
      video.removeAttribute('src')
      video.load()
      video.remove()
      URL.revokeObjectURL(source.url)
    }
  })
  expect(result.errors).toEqual([])
  expect(result.position).toBeCloseTo(2, 1)
})
