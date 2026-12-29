/**
 * Spotify Web Playback SDK Type Definitions
 */

declare global {
  interface Window {
    Spotify?: {
      Player: new (options: SpotifyPlayerOptions) => SpotifyPlayer;
    };
    onSpotifyWebPlaybackSDKReady: () => void;
  }
}

interface SpotifyPlayerOptions {
  name: string;
  getOAuthToken: (callback: (token: string) => void) => void;
  volume?: number;
}

interface SpotifyPlayerEvents {
  ready: { device_id: string };
  not_ready: { device_id: string };
  player_state_changed: SpotifyPlayerState | null;
  initialization_error: { message: string };
  authentication_error: { message: string };
  account_error: { message: string };
  playback_error: { message: string };
}

interface SpotifyPlayer {
  connect(): Promise<boolean>;
  disconnect(): void;
  togglePlay(): Promise<void>;
  nextTrack(): Promise<void>;
  previousTrack(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  resume(): Promise<void>;
  pause(): Promise<void>;
  getCurrentState(): Promise<SpotifyPlayerState | null>;
  setVolume(volume: number): Promise<void>;
  addListener<E extends keyof SpotifyPlayerEvents>(event: E, callback: (payload: SpotifyPlayerEvents[E]) => void): void;
}

interface SpotifyPlayerState {
  paused: boolean;
  position: number;
  duration: number;
  // Undocumented in Spotify's reference but sent by the SDK (see DefinitelyTyped).
  // `timestamp` is the Unix ms of the last state change; `position` is as of then.
  timestamp?: number;
  loading?: boolean;
  playback_id?: string;
  track_window: {
    current_track: SpotifyTrackInfo | null;
    previous_tracks: SpotifyTrackInfo[];
    next_tracks: SpotifyTrackInfo[];
  };
}

interface SpotifyTrackInfo {
  id: string | null;
  uri: string;
  name: string;
  artists: { name: string }[];
  album: {
    name: string;
    images: { url: string }[];
  };
}

interface SpotifyUserProfile {
  id: string;
  display_name: string | null;
  email: string;
  images?: { url: string }[];
}

interface PlaylistSearchResult {
  uri: string;
  id: string;
  name: string;
  owner: string;
  image: string;
  trackCount: number;
}

export {
  SpotifyPlayer,
  SpotifyPlayerOptions,
  SpotifyPlayerState,
  SpotifyTrackInfo,
  SpotifyUserProfile,
  PlaylistSearchResult,
};

