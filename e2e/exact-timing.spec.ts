import { test, expect, Page } from '@playwright/test';
import { setupFakeSpotify, pickPlaylist } from './fake-spotify';

// Tab capture needs the full browser rather than the default headless shell.
test.use({
  channel: 'chromium',
  launchOptions: {
    args: ['--auto-accept-this-tab-capture'],
    ignoreDefaultArgs: ['--mute-audio'], // muted headless Chromium captures silence
  },
});

interface Heard {
  ms: number;
  hz: number;
}

// Records what the sound window sends to the speakers. The fake SDK plays a tone
// at 500 Hz × the track number, so each stretch tells its track and length.
async function recordSpeakers(page: Page) {
  await page.addInitScript(() => {
    const samples: number[] = [];
    window.__speakers = samples;
    window.documentPictureInPicture?.addEventListener('enter', () => {
      const pip = window.documentPictureInPicture?.window;
      if (!pip) return;
      const recorder = `registerProcessor('recorder', class extends AudioWorkletProcessor {
        process([input]) { if (input[0]) this.port.postMessage(input[0].slice()); return true; }
      })`;
      const addModule = pip.AudioWorklet.prototype.addModule;
      pip.AudioWorklet.prototype.addModule = async function (url: string) {
        await addModule.call(this, URL.createObjectURL(new Blob([recorder], { type: 'text/javascript' })));
        return addModule.call(this, url);
      };
      const connect = pip.AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => AudioNode;
      pip.AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
        if (args[0] === this.context.destination) {
          const tap = new pip.AudioWorkletNode(this.context, 'recorder');
          tap.port.onmessage = ({ data }: MessageEvent<Float32Array>) => { samples.push(...data); };
          connect.call(this, tap);
          window.__speakerRate = this.context.sampleRate;
        }
        return connect.apply(this, args);
      };
    });
  });

  return (): Promise<Heard[]> =>
    page.evaluate(() => {
      const samples = window.__speakers;
      const rate = window.__speakerRate;
      const gap = rate * 0.02;
      const heard: { ms: number; hz: number }[] = [];
      let start = -1;
      let last = -1;
      let crossings = 0;
      const flush = () => {
        const seconds = (last - start + 1) / rate;
        if (start >= 0) heard.push({ ms: seconds * 1000, hz: crossings / seconds });
        start = -1;
        crossings = 0;
      };
      samples.forEach((sample, i) => {
        if (start >= 0 && i - last > gap) flush();
        if (Math.abs(sample) < 1e-5) return;
        if (start < 0) start = i;
        else if (samples[i - 1] < 1e-5 && sample > 0) crossings += 1;
        last = i;
      });
      flush();
      return heard;
    });
}

const exactTiming = (page: Page) => page.getByRole('button', { name: 'Exact timing' });

async function enable(page: Page) {
  await page.goto('/');
  // Chromium's capture is silent about once in 100 runs; the app then asks to retry.
  await expect(async () => {
    await exactTiming(page).click();
    await expect(exactTiming(page)).toHaveAttribute('aria-pressed', 'true', { timeout: 5000 });
  }).toPass();
}

function expectHeard(heard: Heard, ms: number, track: number) {
  expect(Math.abs(heard.ms - ms), `heard ${heard.ms} ms, wanted ${ms}`).toBeLessThan(1);
  expect(Math.abs(heard.hz - 500 * track), `heard ${heard.hz} Hz, wanted track ${track}`).toBeLessThan(25);
}

test('snippets are cut to the exact length however late Spotify pauses', async ({ page }) => {
  const speakers = await recordSpeakers(page);
  const fake = await setupFakeSpotify(page, { previewMs: 500, sdk: { tone: true, commandMs: [150, 400] } });
  await enable(page);
  await pickPlaylist(page);
  await fake.waitForStretches(1);

  await page.getByRole('button', { name: '+100%' }).click();
  await fake.waitForStretches(2);
  await page.getByRole('button', { name: 'Next' }).click();
  const played = await fake.waitForStretches(3);
  await page.waitForTimeout(500);

  expect(played.every((stretch) => stretch.ms > 600), 'the pauses should be late in this test').toBe(true);
  const heard = await speakers();
  expect(heard).toHaveLength(3);
  expectHeard(heard[0], 500, 1);
  expectHeard(heard[1], 1000, 1);
  expectHeard(heard[2], 500, 2);
});

test('a song that is still playing does not leak into the next snippet', async ({ page }) => {
  const speakers = await recordSpeakers(page);
  const fake = await setupFakeSpotify(page, { previewMs: 500, sdk: { tone: true } });
  await enable(page);
  await pickPlaylist(page);
  await fake.waitForStretches(1);
  await page.waitForTimeout(300); // let the paused song clear the capture

  await page.getByRole('button', { name: 'Reveal' }).last().click();
  await expect.poll(() => fake.isPlaying()).toBe(true);
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Next' }).click();
  await fake.waitForStretches(3);
  await page.waitForTimeout(500);

  const heard = await speakers();
  expect(heard).toHaveLength(3);
  expect(heard[1].ms, 'the revealed song plays on past the snippet length').toBeGreaterThan(1000);
  expectHeard(heard[2], 500, 2);
});

test('presses that follow next quickly do not undo it', async ({ page }) => {
  const speakers = await recordSpeakers(page);
  const fake = await setupFakeSpotify(page, { previewMs: 500, sdk: { tone: true } });
  await enable(page);
  await pickPlaylist(page);
  await fake.waitForStretches(1);
  await page.waitForTimeout(500);

  await page.evaluate(() => {
    const next = document.querySelector<HTMLElement>('.transport .nb-btn--blue');
    next?.click();
    next?.click();
  });
  await expect.poll(() => fake.trackIndex()).toBe(2);
  await page.waitForTimeout(2500);
  const heard = await speakers();
  expect(heard).toHaveLength(2);
  expectHeard(heard[1], 500, 3);

  await page.evaluate(() => {
    document.querySelector<HTMLElement>('.transport .nb-btn--blue')?.click();
    document.querySelector<HTMLElement>('.play-button')?.click();
  });
  await expect.poll(() => fake.trackIndex()).toBe(3);
  await page.waitForTimeout(1500);
  expect(await fake.isPlaying()).toBe(false);
  await expect(page.locator('.play-button')).toHaveAccessibleName('Play');
});

test('closing the sound window mid-snippet pauses and falls back to the timer', async ({ page }) => {
  const fake = await setupFakeSpotify(page, { previewMs: 3000, sdk: { tone: true } });
  await enable(page);
  await pickPlaylist(page);
  await expect.poll(() => fake.isPlaying()).toBe(true);

  await page.evaluate(() => window.documentPictureInPicture?.window?.close());
  const [cut] = await fake.waitForStretches(1);
  expect(cut.ms).toBeLessThan(2500);
  await expect(exactTiming(page)).toHaveAttribute('aria-pressed', 'false');

  await page.getByRole('button', { name: 'Replay' }).click();
  const stretches = await fake.waitForStretches(2);
  expect(stretches[1].ms).toBeGreaterThan(2900);
  expect(stretches[1].ms).toBeLessThan(3200);
});

test('closing the sound window while a snippet is starting still stops the song', async ({ page }) => {
  const fake = await setupFakeSpotify(page, { previewMs: 1000, sdk: { tone: true } });
  await enable(page);
  await pickPlaylist(page);
  await fake.waitForStretches(1);

  await page.getByRole('button', { name: 'Next' }).click();
  await page.evaluate(() => window.documentPictureInPicture?.window?.close());
  const stretches = await fake.waitForStretches(2);
  expect(stretches[1].trackId).not.toBe(stretches[0].trackId);
  expect(stretches[1].ms).toBeLessThan(1200);
  await page.waitForTimeout(1000);
  expect(await fake.isPlaying()).toBe(false);
});

test('a capture that starts silent is reported and can be retried', async ({ page }) => {
  await page.addInitScript(() => {
    const getDisplayMedia = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    let first = true;
    navigator.mediaDevices.getDisplayMedia = async (options) => {
      const stream = await getDisplayMedia(options);
      if (first) stream.getAudioTracks()[0].enabled = false; // delivers silence
      first = false;
      return stream;
    };
  });
  await setupFakeSpotify(page);
  await page.goto('/');

  await exactTiming(page).click();
  await expect(page.getByRole('alert')).toContainText("Couldn't get this tab's sound");
  await expect(exactTiming(page)).toHaveAttribute('aria-pressed', 'false');
  await enable(page);
});

test('a capture that stays silent is given up on, and the song paused', async ({ page }) => {
  const fake = await setupFakeSpotify(page, { previewMs: 500, sdk: { tone: false } });
  await enable(page);
  await pickPlaylist(page);

  await fake.waitForStretches(1);
  expect(await fake.isPlaying()).toBe(false);
  await expect(exactTiming(page)).toHaveAttribute('aria-pressed', 'false');
});

test('browsers without exact timing are pointed to Chrome', async ({ page }) => {
  await page.addInitScript(() => delete window.documentPictureInPicture);
  await setupFakeSpotify(page);
  await page.goto('/');

  await expect(page.getByText('open the game in Chrome on a computer')).toBeVisible();
  await expect(exactTiming(page)).toHaveCount(0);
});
