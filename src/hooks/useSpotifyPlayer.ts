/**
 * Spotify Web Playback SDK Hook
 * Manages the Spotify player instance and playback state
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { getRandomAnimalName } from '../utils/animalNames';
import { PlaybackController } from '../utils/playback';
import { enableShuffle, startPlaylist, transferPlayback } from '../utils/spotify';
import { openTabAudioGate, TabAudioGate } from '../utils/tabAudioGate';
import type { SpotifyPlayer, SpotifyTrackInfo } from '../types/spotify.d';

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
  playPlaylist: (playlistUri: string, durationMs: number, shuffle?: boolean) => Promise<void>;
  isExactTiming: boolean;
  startExactTiming: (windowMessage: string) => Promise<void>;
  stopExactTiming: () => void;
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
          const response = await transferPlayback(accessToken, device_id);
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

      controller = new PlaybackController(spotifyPlayer, () => gateRef.current, (phase) => setIsPaused(phase === 'idle'));
      setIsPaused(true);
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

  // Play a playlist and start auto-pause on first track
  const playPlaylist = useCallback(async (playlistUri: string, durationMs: number, shuffle: boolean = true): Promise<void> => {
    if (!playback || !deviceId || !accessToken) {
      console.error('Device not ready or no access token');
      return;
    }

    try {
      // First, ensure this device is active
      await transferPlayback(accessToken, deviceId);

      // Enable shuffle if requested
      if (shuffle) {
        await enableShuffle(accessToken, deviceId);
      }

      // Then play the playlist
      await playback.playRemote(durationMs, () => startPlaylist(accessToken, deviceId, playlistUri));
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
    playPlaylist,
    isExactTiming,
    startExactTiming,
    stopExactTiming,
  };
}

