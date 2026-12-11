import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'

for (const filename of ['sample.mkv', 'h264-aac.mkv']) {
  test(`copy-only remux decodes ${filename} and releases temporary output`, async ({
    page,
  }) => {
    await page.goto('/')
    await page.evaluate(() => {
      const input = document.createElement('input')
      input.type = 'file'
      input.id = 'probe'
      document.body.append(input)
    })
    await page
      .locator('#probe')
      .setInputFiles(resolve('e2e/fixtures', filename))
    const result = await page.evaluate(async () => {
      const path = '/src/features/playback/mkv.ts'
      const { prepareMkv } = await import(path)
      const file = (document.querySelector('#probe') as HTMLInputElement)
        .files![0]
      const messages: string[] = []
      const root = await navigator.storage.getDirectory()
      const names = async () => {
        const result: string[] = []
        for await (const name of (
          root as unknown as { keys(): AsyncIterable<string> }
        ).keys())
          result.push(name)
        return result.sort()
      }
      const before = await names()
      const output = await prepareMkv(
        file,
        new AbortController().signal,
        (message: string) => messages.push(message),
        true,
      )
      const video = document.createElement('video')
      const url = URL.createObjectURL(output.blob)
      video.src = url
      video.muted = true
      document.body.append(video)
      try {
        await video.play()
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('Decoder did not advance')),
            5000,
          )
          video.ontimeupdate = () => {
            if (video.currentTime > 0.3) {
              clearTimeout(timeout)
              resolve()
            }
          }
        })
        await output.cleanup()
        if (JSON.stringify(await names()) !== JSON.stringify(before))
          throw new Error('Temporary output leaked')
        return {
          playing: !video.paused,
          progressed: messages.some((m) => m.includes('Remuxing locally:')),
          outputSize: output.blob.size,
        }
      } finally {
        video.pause()
        video.removeAttribute('src')
        video.load()
        video.remove()
        URL.revokeObjectURL(url)
        await output.cleanup()
      }
    })
    expect(result.playing).toBe(true)
    expect(result.progressed).toBe(true)
    expect(result.outputSize).toBeGreaterThan(1000)
  })
}

test('unsupported MKV codecs and cancellation produce useful failures', async ({
  page,
}) => {
  await page.goto('/')
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.id = 'probe'
    document.body.append(input)
  })
  await page
    .locator('#probe')
    .setInputFiles(resolve('e2e/fixtures/unsupported.mkv'))
  const result = await page.evaluate(async () => {
    const path = '/src/features/playback/mkv.ts'
    const { prepareMkv } = await import(path)
    const file = (document.querySelector('#probe') as HTMLInputElement)
      .files![0]
    const errors: string[] = []
    try {
      await prepareMkv(file, new AbortController().signal, () => {}, true)
    } catch (e) {
      errors.push(String(e))
    }
    const cancelled = new AbortController()
    cancelled.abort()
    try {
      await prepareMkv(file, cancelled.signal, () => {}, true)
    } catch (e) {
      errors.push((e as Error).name)
    }
    return errors
  })
  expect(result[0]).toContain('Unsupported MKV codecs')
  expect(result[1]).toBe('AbortError')
})

test('remux cancellation, quota failure and disk failure release resources', async ({
  page,
}) => {
  await page.goto('/')
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.id = 'probe'
    document.body.append(input)
  })
  await page
    .locator('#probe')
    .setInputFiles(resolve('e2e/fixtures/h264-aac.mkv'))
  const results = await page.evaluate(async () => {
    const path = '/src/features/playback/mkv.ts'
    const { prepareMkv } = await import(path)
    const file = (document.querySelector('#probe') as HTMLInputElement)
      .files![0]
    const errors: string[] = []
    const controller = new AbortController()
    try {
      await prepareMkv(
        file,
        controller.signal,
        (message: string) => {
          if (message.includes('Remuxing locally:')) controller.abort()
        },
        true,
      )
    } catch (e) {
      errors.push((e as Error).name)
    }
    const estimate = navigator.storage.estimate.bind(navigator.storage)
    Object.defineProperty(navigator.storage, 'estimate', {
      configurable: true,
      value: async () => ({ quota: 1, usage: 0 }),
    })
    try {
      await prepareMkv(file, new AbortController().signal, () => {}, true)
    } catch (e) {
      errors.push(String(e))
    }
    Object.defineProperty(navigator.storage, 'estimate', {
      configurable: true,
      value: estimate,
    })
    let removed = false
    Object.defineProperty(navigator.storage, 'getDirectory', {
      configurable: true,
      value: async () => ({
        getFileHandle: async () => ({
          createWritable: async () => {
            throw new Error('disk write failed')
          },
        }),
        removeEntry: async () => {
          removed = true
        },
      }),
    })
    try {
      await prepareMkv(file, new AbortController().signal, () => {}, true)
    } catch (e) {
      errors.push(String(e))
    }
    return { errors, removed }
  })
  expect(results.errors[0]).toBe('AbortError')
  expect(results.errors[1]).toContain('Not enough browser storage')
  expect(results.errors[2]).toContain('disk write failed')
  expect(results.removed).toBe(true)
})
