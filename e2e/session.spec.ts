import { test, expect, Page } from '@playwright/test';
import { setupFakeSpotify, startPlaylist } from './fake-spotify';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

const expireToken = (page: Page) => page.evaluate(() => { localStorage.setItem('spotify_expires_at', '1'); });

async function search(page: Page) {
  await page.getByLabel('Search Playlist').click();
  await page.getByPlaceholder('Search playlist...').fill('jazz');
}

test('an expired token is renewed without interrupting the song', async ({ page }) => {
  const fake = await setupFakeSpotify(page, { previewMs: 500 });
  await page.addInitScript(() => { localStorage.setItem('spotify_refresh_token', 'refresh-1'); });
  const renewals: (string | null)[] = [];
  await page.route('https://accounts.spotify.com/api/token', (route) => {
    renewals.push(new URLSearchParams(route.request().postData() ?? '').get('refresh_token'));
    return route.fulfill({
      headers: CORS,
      json: { access_token: 'token-2', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-2', scope: '' },
    });
  });
  await startPlaylist(page);
  await fake.waitForStretches(1);
  await expect(page.locator('.play-button')).toHaveAccessibleName('Play');
  await page.locator('.play-button').click();
  await expect.poll(() => fake.isPlaying()).toBe(true);

  await expireToken(page);
  const request = page.waitForRequest((r) => r.url().includes('/search') && r.method() === 'GET');
  await search(page);
  expect((await request).headers().authorization).toBe('Bearer token-2');
  expect(renewals).toEqual(['refresh-1']);
  expect(await page.evaluate(() => localStorage.getItem('spotify_refresh_token'))).toBe('refresh-2');
  expect(await fake.isPlaying()).toBe(true);
});

test('a session that cannot be renewed goes back to the login page', async ({ page }) => {
  await setupFakeSpotify(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Pick a playlist' })).toBeVisible();
  await expireToken(page);
  await search(page);
  await expect(page.locator('.login-button')).toBeVisible();
});

test('an account without Premium is told so', async ({ page }) => {
  await setupFakeSpotify(page, { sdk: { accountError: true } });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Spotify Premium');
});

test('a player that cannot connect says so', async ({ page }) => {
  await setupFakeSpotify(page, { sdk: { connectFails: true } });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('could not start');
});

test('logging out during a renewal does not bring the session back', async ({ page }) => {
  await setupFakeSpotify(page);
  let finishRenewal: () => void = () => undefined;
  const renewal = new Promise<void>((resolve) => { finishRenewal = resolve; });
  await page.route('https://accounts.spotify.com/api/token', async (route) => {
    await renewal;
    await route.fulfill({ headers: CORS, json: { access_token: 'token-2', expires_in: 3600, refresh_token: 'refresh-2' } });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Pick a playlist' })).toBeVisible();
  await page.evaluate(() => { localStorage.setItem('spotify_refresh_token', 'refresh-1'); });
  await expireToken(page);
  const request = page.waitForRequest('https://accounts.spotify.com/api/token');
  await search(page);
  await request;
  await page.evaluate(() => { ['access_token', 'expires_at', 'scopes', 'refresh_token'].forEach((key) => { localStorage.removeItem(`spotify_${key}`); }); });
  const response = page.waitForResponse('https://accounts.spotify.com/api/token');
  finishRenewal();
  await response;
  await expect(page.locator('.login-button')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('spotify_refresh_token'))).toBeNull();
});

test('a login in another tab reloads this one', async ({ page, context }) => {
  await setupFakeSpotify(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Pick a playlist' })).toBeVisible();
  const other = await context.newPage();
  await other.goto('/robots.txt');
  const reload = page.waitForEvent('load');
  await other.evaluate(() => { localStorage.setItem('spotify_session_id', 'another'); });
  await reload;
});
