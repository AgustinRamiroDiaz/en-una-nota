/**
 * Game rules
 *
 * What the player has revealed of the current song, which song they are on, and
 * how long its snippet is.
 */

export type SongPart = 'title' | 'artist' | 'album';

export interface GameState {
  songId: string | null;
  songNumber: number;
  revealed: Record<SongPart, boolean>;
  /** Snippet length of the current song. */
  durationMs: number;
  /** Snippet length every new song starts with. */
  defaultDurationMs: number;
}

export type GameAction =
  | { type: 'songStarted'; songId: string }
  | { type: 'revealed'; part: SongPart }
  | { type: 'allRevealed' }
  | { type: 'durationSet'; durationMs: number }
  | { type: 'defaultDurationSet'; durationMs: number };

const HIDDEN = { title: false, artist: false, album: false };
const SHOWN = { title: true, artist: true, album: true };

export function newGame(defaultDurationMs: number): GameState {
  return { songId: null, songNumber: 0, revealed: HIDDEN, durationMs: defaultDurationMs, defaultDurationMs };
}

export function gameReducer(state: GameState, action: GameAction): GameState {
  switch (action.type) {
    case 'songStarted':
      if (action.songId === state.songId) return state;
      return { ...newGame(state.defaultDurationMs), songId: action.songId, songNumber: state.songNumber + 1 };
    case 'revealed':
      return { ...state, revealed: { ...state.revealed, [action.part]: true } };
    case 'allRevealed':
      return { ...state, revealed: SHOWN };
    case 'durationSet':
      return { ...state, durationMs: action.durationMs };
    case 'defaultDurationSet':
      return {
        ...state,
        defaultDurationMs: action.durationMs,
        // The current song follows the default until it gets a length of its own.
        durationMs: state.durationMs === state.defaultDurationMs ? action.durationMs : state.durationMs,
      };
  }
}

export function isFullyRevealed({ revealed }: GameState): boolean {
  return revealed.title && revealed.artist && revealed.album;
}

/** Snippet length for hearing the song again, `percent` longer. */
export function retryDuration({ durationMs }: GameState, percent: number): number {
  return Math.round(durationMs * (1 + percent / 100));
}
