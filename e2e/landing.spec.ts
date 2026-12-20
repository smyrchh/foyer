import { expect, test } from '@playwright/test'

test('landing demo shares one timeline without starting auth or room traffic', async ({
  page,
}) => {
  const calls: string[] = []
  const media: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/tokyo.mp4')) media.push(request.url())
    if (/\/(auth\/v1|rest\/v1|socket\.io)\//.test(request.url()))
      calls.push(request.method())
  })
  page.on('websocket', (socket) => {
    if (socket.url().includes('/socket.io')) calls.push('socket')
  })
  await page.goto('/')
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Features' })
    .click()
  const demo = page.getByRole('group', { name: 'Interactive sync demo' })
  await expect(demo).toBeInViewport()
  expect(media).toEqual([])
  await expect(demo.locator('video,track')).toHaveCount(0)
  const cc = demo.getByRole('button', { name: 'Demo captions' })
  await cc.click()
  await expect(cc).toHaveAttribute('aria-pressed', 'false')
  const slider = demo.getByRole('slider')
  await slider.focus()
  await slider.press('Home')
  await expect(demo.locator('time')).toHaveText(['0:00', '0:00'])
  await demo.getByRole('button', { name: 'Play demo' }).click()
  await expect(demo.locator('time')).toHaveText(['0:01', '0:01'])
  await demo.getByRole('button', { name: 'Pause demo' }).click()
  expect(media.length).toBeGreaterThan(0)
  const trackMode = () =>
    demo
      .locator('video')
      .evaluate((video: HTMLVideoElement) => video.textTracks[0].mode)
  await expect.poll(trackMode).toBe('disabled')
  await cc.click()
  await expect.poll(trackMode).toBe('showing')
  await slider.press('End')
  await expect(demo.locator('time')).toHaveText(['0:24', '0:24'])
  await slider.press('ArrowLeft')
  await expect(demo.locator('time')).toHaveText(['0:23', '0:23'])
  await demo.getByRole('button', { name: 'Play demo' }).click()
  // The old button label can still be visible before the queued play event.
  await expect(demo.getByRole('button', { name: 'Pause demo' })).toBeVisible()
  await expect(demo.locator('video')).toHaveJSProperty('ended', true)
  await expect(demo.locator('time')).toHaveText(['0:24', '0:24'])
  await expect(demo.getByRole('button', { name: 'Play demo' })).toBeVisible()
  await demo.getByRole('button', { name: 'Play demo' }).click()
  await expect(demo.getByRole('button', { name: 'Pause demo' })).toBeVisible()
  await page.locator('#faq').scrollIntoViewIfNeeded()
  await expect(demo.getByRole('button', { name: 'Play demo' })).toBeVisible()
  expect(calls).toEqual([])
})

for (const width of [320, 390, 768, 1024, 1440]) {
  test(
    'landing navigation, reduced motion and fit at ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 850 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto('/')
      const nav = page.getByRole('navigation', { name: 'Main' })
      if (width <= 900) {
        const toggle = nav.getByRole('button', { name: 'Open menu' })
        await toggle.press('Enter')
        await page.keyboard.press('Tab')
        await expect(nav.getByRole('link', { name: 'Features' })).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(toggle).toBeFocused()
        await toggle.click()
      }
      await nav.getByRole('link', { name: 'FAQ' }).click()
      await expect(page.locator('#faq')).toBeInViewport()
      const summary = page.getByText('Do we need the same file?', {
        exact: true,
      })
      await summary.press('Enter')
      await expect(
        page.getByText(/Two versions of the same movie/),
      ).toBeVisible()
      await expect(page.locator('.guide li').first()).toHaveCSS(
        'animation-name',
        'none',
      )
      await page
        .locator('footer')
        .getByRole('link', { name: 'Enter room' })
        .click()
      await expect(page.getByLabel('Your name')).toBeFocused()
      await page.getByRole('button', { name: 'Join room', exact: true }).click()
      await expect(page.getByLabel('Room ID or invite link')).toBeFocused()
      await expect
        .poll(() => page.evaluate(() => document.body.scrollWidth))
        .toBe(width)
      await expect(page.locator('#invite-entry')).toBeInViewport()
    },
  )
}

test('a visitor can join from the landing form with a room link', async ({
  page: host,
  browser,
}) => {
  const guest = await browser.newPage({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  try {
    await host.goto('/')
    await host.getByLabel('Your name').fill('Host')
    await host.getByRole('button', { name: 'Create room', exact: true }).click()
    await expect(host.getByRole('button', { name: 'Leave room' })).toBeVisible()
    const url = host.url()
    await guest.goto('/')
    await guest.getByLabel('Your name').fill('Guest')
    await guest.getByRole('button', { name: 'Join room', exact: true }).tap()
    const invite = guest.getByLabel('Room ID or invite link')
    await invite.fill('wrong')
    await guest.getByRole('button', { name: 'Join', exact: true }).tap()
    await expect(guest.getByRole('alert')).toContainText('valid room')
    await invite.fill(url)
    await invite.press('Enter')
    await expect(guest.locator('.participant-list li')).toHaveCount(2)
    await expect(host.locator('.participant-list li')).toHaveCount(2)
  } finally {
    await guest.close()
  }
})

test('invite form accepts Enter, and the people panel returns focus to its trigger', async ({
  page: host,
  browser,
}) => {
  const guest = await browser.newPage({ viewport: { width: 390, height: 844 } })
  try {
    await host.goto('/')
    await host.getByLabel('Your name').fill('Rin')
    await host.getByRole('button', { name: 'Create room', exact: true }).click()
    await expect(host.getByRole('button', { name: 'Leave room' })).toBeVisible()
    await guest.goto(host.url())
    const name = guest.getByLabel('Your name')
    await name.fill('Kai')
    await expect(guest.getByRole('button', { name: 'Join room' })).toBeEnabled()
    await name.press('Enter')
    const trigger = guest.getByRole('button', { name: 'People in this room' })
    await trigger.click()
    const panel = guest.getByRole('dialog', { name: 'People in this room' })
    await expect(panel.getByRole('listitem')).toHaveCount(2)
    await expect(panel).toContainText('Kai (you)')
    await expect(panel).toContainText('Host')
    await guest.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    for (const width of [320, 375, 390, 550, 768, 1024, 1280, 1440, 1920]) {
      await guest.setViewportSize({ width, height: 850 })
      expect(
        await guest.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width)
    }
  } finally {
    await guest.close()
  }
})
