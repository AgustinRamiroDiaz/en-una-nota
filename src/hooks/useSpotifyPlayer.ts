/**
 * Spotify Web Playback SDK Hook
 * Manages the Spotify player instance and playback state
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { getRandomAnimalName } from '../utils/animalNames';
import { PlaybackController } from '../utils/playback';
import { livePosition } from '../utils/snippetTimer';
import { enableShuffle, startPlaylist, transferPlayback } from '../utils/spotify';
import { openTabAudioGate, TabAudioGate } from '../utils/tabAudioGate';
import type { SpotifyPlayer, SpotifyPlayerState, SpotifyTrackInfo } from '../types/spotify.d';

const POSITION_UPDATE_MS = 250;

type PlayerError = 'noPremium' | 'failed';

interface UseSpotifyPlayerReturn {
  isReady: boolean;
  /** Why the player could not start. */
  playerError: PlayerError | null;
  isPaused: boolean;
  currentTrack: SpotifyTrackInfo | null;
  position: number;
  duration: number;
  playerName: string;
  togglePlay: () => void;
  /** Lets the song play on, also when a snippet was going to stop it. */
  play: () => void;
  seek: (positionMs: number) => void;
  playNextAndPause: (durationMs: number) => void;
  replayAndPause: (durationMs: number) => void;
  playPlaylist: (playlistUri: string, durationMs: number, shuffle?: boolean) => Promise<void>;
  isExactTiming: boolean;
  startExactTiming: (windowMessage: string) => Promise<void>;
  stopExactTiming: () => void;
}

export function useSpotifyPlayer(getAccessToken: () => Promise<string>): UseSpotifyPlayerReturn {
  const [playback, setPlayback] = useState<PlaybackController | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [playerError, setPlayerError] = useState<PlayerError | null>(null);
  const [isPaused, setIsPaused] = useState(true);
  const [currentTrack, setCurrentTrack] = useState<SpotifyTrackInfo | null>(null);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playerName, setPlayerName] = useState('');
  const [isExactTiming, setIsExactTiming] = useState(false);
  const gateRef = useRef<TabAudioGate | null>(null);
  const lastStateRef = useRef<SpotifyPlayerState | null>(null);

  // Initialize the Spotify Player
  useEffect(() => {
    let spotifyPlayer: SpotifyPlayer | null = null;
    let controller: PlaybackController | null = null;

    const fail = (message: string, error: unknown) => {
      console.error(message, error);
      setPlayerError((previous) => previous ?? 'failed');
    };

    const initializePlayer = () => {
      if (!window.Spotify) return;
      const animalName = getRandomAnimalName();
      const name = `En una pecota ${animalName}`;
      setPlayerName(name);

      spotifyPlayer = new window.Spotify.Player({
        name: name,
        getOAuthToken: (cb) => {
          getAccessToken().then(cb, (error: unknown) => { fail('No token for the player:', error); });
        },
        volume: 0.5
      });

      // Ready
      spotifyPlayer.addListener('ready', ({ device_id }) => {
        console.log('Ready with Device ID', device_id);
        setDeviceId(device_id);
        setIsReady(true);
        setPlayerError(null);

        // Transfer playback to this device
        getAccessToken().then((token) => transferPlayback(token, device_id)).catch((error: unknown) => {
          console.log('Playback not transferred, normal without a previous session:', error);
        });
      });

      // Not Ready
      spotifyPlayer.addListener('not_ready', ({ device_id }) => {
        console.log('Device ID has gone offline', device_id);
        setIsReady(false);
        setPlayerError(null);
        lastStateRef.current = null;
      });

      // Player state changed
      spotifyPlayer.addListener('player_state_changed', (state) => {
        // Null when playback moves to another device
        lastStateRef.current = state;
        if (!state) return;

        setCurrentTrack(state.track_window.current_track);
        setPosition(state.position);
        setDuration(state.duration);

        controller?.onState(state);
      });

      // Error handling
      spotifyPlayer.addListener('initialization_error', ({ message }) => {
        fail('Initialization Error:', message);
      });

      spotifyPlayer.addListener('authentication_error', ({ message }) => {
        fail('Authentication Error:', message);
      });

      spotifyPlayer.addListener('account_error', ({ message }) => {
        console.error('Account Error:', message);
        setPlayerError('noPremium');
      });

      spotifyPlayer.addListener('playback_error', ({ message }) => {
        console.error('Playback Error:', message);
      });

      // Connect to the player
      spotifyPlayer.connect().then(
        (connected) => { if (!connected) fail('Could not connect to Spotify', ''); },
        (error: unknown) => { fail('Could not connect to Spotify:', error); }
      );

      controller = new PlaybackController(spotifyPlayer, () => gateRef.current, (phase) => { setIsPaused(phase === 'idle'); });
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

    // The player is an external system: creating it is what the effect is for.
    // eslint-disable-next-line @eslint-react/set-state-in-effect
    loadSpotifySDK();

    // Cleanup
    return () => {
      controller?.dispose();
      if (spotifyPlayer) {
        spotifyPlayer.disconnect();
      }
    };
  }, [getAccessToken]);

  // The SDK only reports the position when something changes
  useEffect(() => {
    if (isPaused) return;
    const timer = setInterval(() => {
      const state = lastStateRef.current;
      if (state && !state.loading) setPosition(Math.min(livePosition(state, Date.now()), state.duration));
    }, POSITION_UPDATE_MS);
    return () => { clearInterval(timer); };
  }, [isPaused]);

  const startExactTiming = useCallback(async (windowMessage: string): Promise<void> => {
    const setGate = (gate: TabAudioGate | null) => {
      gateRef.current = gate;
      setIsExactTiming(gate !== null);
    };
    setGate(await openTabAudioGate(windowMessage, () => { setGate(null); }));
  }, []);

  const stopExactTiming = useCallback((): void => gateRef.current?.close(), []);

  useEffect(() => stopExactTiming, [stopExactTiming]);

  const togglePlay = useCallback((): void => playback?.toggle(), [playback]);

  const play = useCallback((): void => playback?.play(), [playback]);

  const seek = useCallback((positionMs: number): void => playback?.seek(positionMs), [playback]);

  // Play next track and auto-pause after `durationMs`
  const playNextAndPause = useCallback((durationMs: number): void => {
    void playback?.next(durationMs);
  }, [playback]);

  // Replay current track from beginning and auto-pause after `durationMs`
  const replayAndPause = useCallback((durationMs: number): void => {
    void playback?.replay(durationMs);
  }, [playback]);

  // Play a playlist and start auto-pause on first track
  const playPlaylist = useCallback(async (playlistUri: string, durationMs: number, shuffle = true): Promise<void> => {
    if (!playback || !deviceId) {
      console.error('Device not ready');
      return;
    }

    let accessToken = '';
    const prepare = async () => {
      // Before the snippet is armed: a slow renewal must not use up its deadline.
      accessToken = await getAccessToken();
      // Playing still works if these fail.
      await transferPlayback(accessToken, deviceId).catch((error: unknown) => { console.error('Error transferring playback:', error); });
      if (shuffle) {
        await enableShuffle(accessToken, deviceId).catch((error: unknown) => { console.error('Error enabling shuffle:', error); });
      }
    };
    await playback.playRemote(durationMs, prepare, () => startPlaylist(accessToken, deviceId, playlistUri));
  }, [deviceId, getAccessToken, playback]);

  return {
    isReady,
    playerError,
    isPaused,
    currentTrack,
    position,
    duration,
    playerName,
    togglePlay,
    play,
    seek,
    playNextAndPause,
    replayAndPause,
    playPlaylist,
    isExactTiming,
    startExactTiming,
    stopExactTiming,
  };
}

