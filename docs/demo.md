# Two seats on the night train

[Watch the 6-second MP4](assets/together.mp4) · [Animated preview](assets/together.gif)

![Rin seeks in the left browser and Kai follows on the right](assets/together.gif)

Rin and Kai use independent Chromium storage contexts. The left browser selects a film. The right browser accepts the original, closes and reopens a data channel during delivery, then prepares its verified copy. Each loads the same VTT. The clip shows playback and a host seek from these two actual sessions. The landing page’s interactive preview uses a single clip and a shared time display.

| Step    | Screens                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enter   | [Home](assets/landing.jpg) · [Create](assets/create.jpg) · [Join](assets/join.jpg)                                                                            |
| Meet    | [Empty room](assets/room.jpg) · [People](assets/people.jpg) · [Local copy or request](assets/selection.jpg)                                                   |
| Share   | [Choose recipient](assets/sharing.jpg) · [Review offer](assets/offer.jpg) · [Verified progress](assets/active.jpg)                                            |
| Recover | [Pause](assets/paused.jpg) · [Channel recovery](assets/recovery.jpg) · [Verified copy](assets/complete.jpg)                                                   |
| Watch   | [Video](assets/watch.jpg) · [Subtitles](assets/subtitles.jpg) · [Focus](assets/expanded.jpg) · [Narrow window](assets/host.jpg) · [Mobile](assets/mobile.jpg) |

## Reproduce

This also refreshes the [1200 × 630 link preview](../apps/web/public/share.jpg) from the live local landing page.

```sh
npm ci
npx playwright install chromium
ffmpeg -version
npm run demo:capture
```

Use a POSIX shell and FFmpeg with libx264. Stop other local fixtures first. [The capture test](../e2e/capture.demo.ts) uses the default loopback fixture and rejects external service overrides. It grows [Timo Volz’s Tokyo train excerpt](https://www.pexels.com/video/nighttime-train-movement-in-tokyo-metropolis-35488267/) to 12 MiB with an MP4 free box and delays storage worker messages by 350 ms for visibility. See [asset credits](../FEATURES.md) and the [Pexels license](https://www.pexels.com/license/). The transfer uses real bytes. The timing is unsuitable for throughput comparisons.

The script captures 36 pairs of frames at a target six per second, combines them horizontally and encodes a silent MP4 and a smaller four-frame-per-second GIF. Desktop stills are 1280 × 820, the [social preview](assets/social.jpg) is 1280 × 640, and the mobile view is 390 × 844. Other widths are checked and kept in ignored test output. Room IDs are disposable. Review updated captures before staging. The [before images](assets/before) belong to the original baseline and are intentionally preserved.
