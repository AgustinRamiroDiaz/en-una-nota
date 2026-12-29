/**
 * Spotify Web API Utilities
 * Handles OAuth authentication and API requests
 */

import type { PlaylistSearchResult, SpotifyUserProfile } from '../types/spotify.d';

const SPOTIFY_AUTH_ENDPOINT = 'https://accounts.spotify.com/authorize';
const SPOTIFY_TOKEN_ENDPOINT = 'https://accounts.spotify.com/api/token';
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';

// Required scopes for the app
export const REQUIRED_SCOPES = 'user-top-read user-read-email user-read-private streaming user-read-playback-state user-modify-playback-state';

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  scope: string;
}

/**
 * Constructs the Spotify authorization URL with PKCE parameters
 * @param codeChallenge - The PKCE code challenge
 * @returns The complete authorization URL
 */
export function getAuthorizationUrl(codeChallenge: string): string {
  const params = new URLSearchParams({
    client_id: process.env.REACT_APP_SPOTIFY_CLIENT_ID ?? '',
    response_type: 'code',
    redirect_uri: process.env.REACT_APP_REDIRECT_URI ?? '',
    scope: REQUIRED_SCOPES,
    code_challenge_method: 'S256',
    code_challenge: codeChallenge,
  });

  return `${SPOTIFY_AUTH_ENDPOINT}?${params.toString()}`;
}

// Other tabs wait for a renewal, so a stalled one must not last.
const TOKEN_REQUEST_TIMEOUT_MS = 10_000;

/** Spotify no longer accepts the session: the user has to log in again. */
export class SessionExpiredError extends Error {
  constructor(message = 'The Spotify session is over') {
    super(message);
    this.name = 'SessionExpiredError';
  }
}

function requestToken(params: URLSearchParams): Promise<Response> {
  return fetch(SPOTIFY_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
  });
}

/** Throws SessionExpiredError if Spotify no longer accepts the refresh token. */
export async function refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
  const response = await requestToken(new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: process.env.REACT_APP_SPOTIFY_CLIENT_ID ?? '',
  }));
  if (response.status === 400) throw new SessionExpiredError(`Spotify rejected the refresh token: ${response.status}`);
  if (!response.ok) throw new Error(`Token refresh failed: ${response.status}`);
  return (await response.json()) as TokenResponse;
}

/**
 * Exchanges an authorization code for an access token using PKCE
 * @param code - The authorization code from Spotify callback
 * @param codeVerifier - The PKCE code verifier
 * @returns Token data including access_token and expires_in
 */
export async function exchangeCodeForToken(code: string, codeVerifier: string): Promise<TokenResponse> {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code: code,
    redirect_uri: process.env.REACT_APP_REDIRECT_URI ?? '',
    client_id: process.env.REACT_APP_SPOTIFY_CLIENT_ID ?? '',
    code_verifier: codeVerifier,
  });

  const response = await requestToken(params);

  if (!response.ok) {
    const errorData = (await response.json()) as { error: string; error_description?: string };
    throw new Error(`Token exchange failed: ${errorData.error_description ?? errorData.error}`);
  }

  return (await response.json()) as TokenResponse;
}

const PLAYER_REQUEST_RETRIES = 2;
const RETRY_FALLBACK_MS = 1000;
const RETRY_MAX_MS = 5000;
// Covers every retry of the play request. Shorter than the snippet deadline, so a
// late start can't play with nothing left to stop it.
const PLAY_REQUEST_TIMEOUT_MS = 9000;

// The player endpoints answer 429 when rate limited and transient 5xx when the
// device is briefly unreachable. Retry-After is only readable if Spotify exposes
// it over CORS, hence the fallback delay.
async function fetchWithRetry(url: string, init: RequestInit, retries = PLAYER_REQUEST_RETRIES): Promise<Response> {
  const response = await fetch(url, init);
  if (retries === 0 || (response.status !== 429 && response.status < 500)) {
    return response;
  }
  const retryAfterSeconds = Number(response.headers.get('Retry-After'));
  const delayMs = retryAfterSeconds > 0 ? Math.min(retryAfterSeconds * 1000, RETRY_MAX_MS) : RETRY_FALLBACK_MS;
  await new Promise(resolve => setTimeout(resolve, delayMs));
  return fetchWithRetry(url, init, retries - 1);
}

function apiRequest(accessToken: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetchWithRetry(`${SPOTIFY_API_BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
  });
}

export async function getUserProfile(accessToken: string): Promise<SpotifyUserProfile> {
  const response = await apiRequest(accessToken, '/me');
  if (!response.ok) throw new Error(`Profile request failed: ${response.status}`);
  return (await response.json()) as SpotifyUserProfile;
}

interface PlaylistItem {
  uri: string;
  id: string;
  name: string;
  owner?: { display_name?: string };
  images?: { url: string }[];
  tracks?: { total: number };
}

export async function searchPlaylists(accessToken: string, query: string): Promise<PlaylistSearchResult[]> {
  const response = await apiRequest(accessToken, `/search?q=${encodeURIComponent(query)}&type=playlist&limit=10`);
  if (!response.ok) throw new Error(`Search failed: ${response.status}`);

  const data = (await response.json()) as { playlists: { items: (PlaylistItem | null)[] } };
  return data.playlists.items
    .filter((playlist): playlist is PlaylistItem => playlist !== null)
    .map((playlist) => ({
      uri: playlist.uri,
      id: playlist.id,
      name: playlist.name,
      owner: playlist.owner?.display_name ?? 'Unknown',
      image: playlist.images?.[0]?.url ?? '',
      trackCount: playlist.tracks?.total ?? 0,
    }));
}

/** Makes `deviceId` the active device. Can fail when nothing was playing before. */
export async function transferPlayback(accessToken: string, deviceId: string): Promise<void> {
  const response = await apiRequest(accessToken, '/me/player', {
    method: 'PUT',
    body: JSON.stringify({ device_ids: [deviceId], play: false }),
  });
  if (!response.ok) throw new Error(`Transfer request failed: ${response.status}`);
}

export async function enableShuffle(accessToken: string, deviceId: string): Promise<void> {
  const response = await apiRequest(accessToken, `/me/player/shuffle?state=true&device_id=${deviceId}`, { method: 'PUT' });
  if (!response.ok) throw new Error(`Shuffle request failed: ${response.status}`);
}

export async function startPlaylist(accessToken: string, deviceId: string, playlistUri: string): Promise<void> {
  const response = await apiRequest(accessToken, `/me/player/play?device_id=${deviceId}`, {
    method: 'PUT',
    body: JSON.stringify({ context_uri: playlistUri }),
    signal: AbortSignal.timeout(PLAY_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Play request failed: ${response.status}`);
}
