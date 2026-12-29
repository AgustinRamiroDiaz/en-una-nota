/**
 * Spotify Web Playback SDK Hook
 * Manages the Spotify player instance and playback state
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { getRandomAnimalName } from '../utils/animalNames';
import { PlaybackController } from '../utils/playback';
import { openTabAudioGate, TabAudioGate } from '../utils/tabAudioGate';
import type { SpotifyPlayer, SpotifyTrackInfo, PlaylistSearchResult } from '../types/spotify.d';

interface UseSpotifyPlayerReturn {
  isReady: boolean;
  isPaused: boolean;
  currentTrack: SpotifyTrackInfo | null;
  position: number;
  duration: number;
  playerName: string;
  togglePlay: () => void;
  seek: (positionMs: number) => void;
  playNextAndPause: (durationMs: number) => void;
  replayAndPause: (durationMs: number) => void;
  searchPlaylists: (query: string) => Promise<PlaylistSearchResult[]>;
  playPlaylist: (playlistUri: string, durationMs: number, shuffle?: boolean) => Promise<void>;
  isExactTiming: boolean;
  startExactTiming: (windowMessage: string) => Promise<void>;
  stopExactTiming: () => void;
}

const PLAYER_REQUEST_RETRIES = 2;
const RETRY_FALLBACK_MS = 1000;
const RETRY_MAX_MS = 5000;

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

export function useSpotifyPlayer(accessToken: string | null): UseSpotifyPlayerReturn {
  const [playback, setPlayback] = useState<PlaybackController | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [isPaused, setIsPaused] = useState(true);
  const [currentTrack, setCurrentTrack] = useState<SpotifyTrackInfo | null>(null);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playerName, setPlayerName] = useState('');
  const [isExactTiming, setIsExactTiming] = useState(false);
  const gateRef = useRef<TabAudioGate | null>(null);
  const playbackRef = useRef<PlaybackController | null>(null);

  // Initialize the Spotify Player
  useEffect(() => {
    if (!accessToken) return;

    let spotifyPlayer: SpotifyPlayer | null = null;
    let controller: PlaybackController | null = null;

    const initializePlayer = () => {
      const animalName = getRandomAnimalName();
      const name = `En una pecota ${animalName}`;
      setPlayerName(name);

      spotifyPlayer = new window.Spotify.Player({
        name: name,
        getOAuthToken: cb => { cb(accessToken); },
        volume: 0.5
      });

      // Ready
      spotifyPlayer.addListener('ready', async ({ device_id }) => {
        console.log('Ready with Device ID', device_id);
        setDeviceId(device_id);
        setIsReady(true);

        // Transfer playback to this device
        try {
          const response = await fetchWithRetry('https://api.spotify.com/v1/me/player', {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${accessToken}`
            },
            body: JSON.stringify({
              device_ids: [device_id],
              play: false
            })
          });
          if (response.ok || response.status === 204) {
            console.log('Playback transferred to web player');
          } else {
            console.log('Transfer playback returned:', response.status, '- this is normal if no previous playback session');
          }
        } catch (error) {
          console.error('Error transferring playback:', error);
        }
      });

      // Not Ready
      spotifyPlayer.addListener('not_ready', ({ device_id }) => {
        console.log('Device ID has gone offline', device_id);
        setIsReady(false);
      });

      // Player state changed
      spotifyPlayer.addListener('player_state_changed', (state) => {
        if (!state) return;

        setCurrentTrack(state.track_window.current_track);
        setPosition(state.position);
        setDuration(state.duration);

        controller?.onState(state);
      });

      // Error handling
      spotifyPlayer.addListener('initialization_error', ({ message }) => {
        console.error('Initialization Error:', message);
      });

      spotifyPlayer.addListener('authentication_error', ({ message }) => {
        console.error('Authentication Error:', message);
      });

      spotifyPlayer.addListener('account_error', ({ message }) => {
        console.error('Account Error:', message);
      });

      spotifyPlayer.addListener('playback_error', ({ message }) => {
        console.error('Playback Error:', message);
      });

      // Connect to the player
      spotifyPlayer.connect();

      controller = new PlaybackController(spotifyPlayer, (phase) => setIsPaused(phase === 'idle'));
      controller.gate = gateRef.current;
      setIsPaused(true);
      playbackRef.current = controller;
      setPlayback(controller);
    };

    // Load Spotify SDK dynamically
    const loadSpotifySDK = () => {
      // Check if already loaded
      if (window.Spotify) {
        initializePlayer();
        return;
      }

      // Define callback before loading script
      window.onSpotifyWebPlaybackSDKReady = initializePlayer;

      // Check if script is already in the document
      if (!document.querySelector('script[src="https://sdk.scdn.co/spotify-player.js"]')) {
        const script = document.createElement('script');
        script.src = 'https://sdk.scdn.co/spotify-player.js';
        script.async = true;
        document.body.appendChild(script);
      }
    };

    loadSpotifySDK();

    // Cleanup
    return () => {
      controller?.dispose();
      if (spotifyPlayer) {
        spotifyPlayer.disconnect();
      }
    };
  }, [accessToken]);

  const startExactTiming = useCallback(async (windowMessage: string): Promise<void> => {
    const setGate = (gate: TabAudioGate | null) => {
      gateRef.current = gate;
      if (playbackRef.current) playbackRef.current.gate = gate;
      setIsExactTiming(gate !== null);
    };
    setGate(await openTabAudioGate(windowMessage, () => setGate(null)));
  }, []);

  const stopExactTiming = useCallback((): void => gateRef.current?.close(), []);

  useEffect(() => stopExactTiming, [stopExactTiming]);

  const togglePlay = useCallback((): void => playback?.toggle(), [playback]);

  const seek = useCallback((positionMs: number): void => playback?.seek(positionMs), [playback]);

  // Play next track and auto-pause after `durationMs`
  const playNextAndPause = useCallback((durationMs: number): void => {
    playback?.next(durationMs);
  }, [playback]);

  // Replay current track from beginning and auto-pause after `durationMs`
  const replayAndPause = useCallback((durationMs: number): void => {
    playback?.replay(durationMs);
  }, [playback]);

  // Search for playlists
  const searchPlaylists = useCallback(async (query: string): Promise<PlaylistSearchResult[]> => {
    if (!accessToken || !query.trim()) {
      return [];
    }

    try {
      const response = await fetch(
        `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=playlist&limit=10`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );

      if (!response.ok) {
        console.error('Search failed:', response.status);
        return [];
      }

      const data = await response.json();
      return data.playlists.items
        .filter((playlist: unknown) => playlist !== null)
        .map((playlist: {
          uri: string;
          id: string;
          name: string;
          owner?: { display_name?: string };
          images?: { url: string }[];
          tracks?: { total: number };
        }) => ({
          uri: playlist.uri,
          id: playlist.id,
          name: playlist.name,
          owner: playlist.owner?.display_name || 'Unknown',
          image: playlist.images?.[0]?.url || '',
          trackCount: playlist.tracks?.total || 0,
        }));
    } catch (error) {
      console.error('Error searching playlists:', error);
      return [];
    }
  }, [accessToken]);

  // Play a playlist and start auto-pause on first track
  const playPlaylist = useCallback(async (playlistUri: string, durationMs: number, shuffle: boolean = true): Promise<void> => {
    if (!playback || !deviceId || !accessToken) {
      console.error('Device not ready or no access token');
      return;
    }

    try {
      // First, ensure this device is active
      await fetchWithRetry('https://api.spotify.com/v1/me/player', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`
        },
        body: JSON.stringify({
          device_ids: [deviceId],
          play: false
        })
      });

      // Enable shuffle if requested
      if (shuffle) {
        await fetchWithRetry(`https://api.spotify.com/v1/me/player/shuffle?state=true&device_id=${deviceId}`, {
          method: 'PUT',
          headers: {
            'Authorization': `Bearer ${accessToken}`
          }
        });
      }

      // Then play the playlist
      await playback.snippet(durationMs, async () => {
        const response = await fetchWithRetry(`https://api.spotify.com/v1/me/player/play?device_id=${deviceId}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${accessToken}`
          },
          body: JSON.stringify({
            context_uri: playlistUri
          })
        });

        if (!response.ok && response.status !== 204) {
          console.error('Play request failed:', response.status);
        }
      });
    } catch (error) {
      console.error('Error playing playlist:', error);
    }
  }, [deviceId, accessToken, playback]);

  return {
    isReady,
    isPaused,
    currentTrack,
    position,
    duration,
    playerName,
    togglePlay,
    seek,
    playNextAndPause,
    replayAndPause,
    searchPlaylists,
    playPlaylist,
    isExactTiming,
    startExactTiming,
    stopExactTiming,
  };
}

