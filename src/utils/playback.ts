/**
 * Playback state machine
 *
 * The phase is what the player is meant to be doing. Spotify's own state arrives
 * late, so it only moves the phase when no command of ours is on its way.
 */

import { SnippetController } from './snippetTimer';
import type { TabAudioGate } from './tabAudioGate';
import type { SpotifyPlayer, SpotifyPlayerState } from '../types/spotify.d';

/**
 * idle     paused
 * snippet  playing (or about to), and stops by itself
 * free     playing until the user pauses
 */
export type PlaybackPhase = 'idle' | 'snippet' | 'free';

export type PlaybackEvent =
  | 'snippetRequested'
  | 'snippetEnded'
  | 'play'
  | 'pause'
  | 'seek'
  | 'observedPlaying'
  | 'observedPaused';

// Events missing from a phase leave it unchanged.
const TRANSITIONS: Record<PlaybackPhase, Partial<Record<PlaybackEvent, PlaybackPhase>>> = {
  idle: { snippetRequested: 'snippet', play: 'free', observedPlaying: 'free' },
  // Spotify reports short pauses while it loads a song, so they don't end a snippet.
  snippet: { snippetEnded: 'idle', play: 'free', pause: 'idle', seek: 'free' },
  free: { snippetRequested: 'snippet', pause: 'idle', observedPaused: 'idle' },
};

export function nextPhase(phase: PlaybackPhase, event: PlaybackEvent): PlaybackPhase {
  return TRANSITIONS[phase][event] ?? phase;
}

// A command Spotify never answers must not block the ones after it.
const COMMAND_TIMEOUT_MS = 5000;

function withTimeout(command: Promise<void>): Promise<void> {
  return Promise.race([command, new Promise<void>((resolve) => setTimeout(resolve, COMMAND_TIMEOUT_MS))]);
}

export class PlaybackController {
  /** Cuts snippets while set; otherwise the timer does. */
  gate: TabAudioGate | null = null;

  private phase: PlaybackPhase = 'idle';
  private timer = new SnippetController();
  private trackId: string | null = null;
  private request = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private settledAt = 0;
  private stopper = { pause: () => this.endSnippet() };

  constructor(private player: SpotifyPlayer, private onPhase: (phase: PlaybackPhase) => void) {}

  onState(state: SpotifyPlayerState): void {
    this.trackId = state.track_window.current_track?.id ?? null;
    this.timer.onState(this.stopper, state);
    if (this.pending > 0 || (state.timestamp ?? Date.now()) < this.settledAt) return;
    this.dispatch(state.paused ? 'observedPaused' : 'observedPlaying');
  }

  toggle(): void {
    const event = this.phase === 'idle' ? 'play' : 'pause';
    this.disarm();
    this.dispatch(event);
    if (event === 'play') this.gate?.open();
    this.enqueue(() => (event === 'play' ? this.player.resume() : this.player.pause()));
  }

  seek(positionMs: number): void {
    this.disarm();
    this.dispatch('seek');
    if (this.phase === 'free') this.gate?.open();
    this.enqueue(() => this.player.seek(positionMs));
  }

  next(durationMs: number): Promise<void> {
    // Runs even when replaced: pressing next twice skips two songs.
    return this.snippet(durationMs, () => this.player.nextTrack(), { skipsTrack: true });
  }

  replay(durationMs: number): Promise<void> {
    return this.snippet(durationMs, () => this.player.seek(0).then(() => this.player.resume()));
  }

  /** Runs `start`, which begins playback, and stops it after `durationMs`. */
  snippet(durationMs: number, start: () => Promise<void>, { skipsTrack = false } = {}): Promise<void> {
    this.disarm();
    const request = this.request;
    const isCurrent = () => request === this.request;
    this.dispatch('snippetRequested');

    return this.enqueue(async () => {
      if (isCurrent()) {
        if (this.gate) {
          if (this.trackId) await this.player.pause();
          if (isCurrent()) await this.gate?.arm(durationMs, () => this.endSnippet());
        } else {
          this.timer.arm(this.stopper, durationMs, skipsTrack ? this.trackId : null);
        }
      }
      if (isCurrent() || skipsTrack) await start();
    });
  }

  dispose(): void {
    this.disarm();
  }

  private disarm(): void {
    this.request += 1;
    this.timer.cancel();
    this.gate?.shut();
  }

  // Skips the queue: waiting for a slow reply to the start would lengthen the snippet.
  private endSnippet(): Promise<void> {
    this.dispatch('snippetEnded');
    const paused = this.track(withTimeout(this.player.pause()));
    this.queue = Promise.all([this.queue, paused]);
    return paused;
  }

  private enqueue(command: () => Promise<void>): Promise<void> {
    const done = this.track(this.queue.then(() => withTimeout(command())));
    this.queue = done;
    return done;
  }

  private async track(command: Promise<void>): Promise<void> {
    this.pending += 1;
    try {
      await command;
    } catch (error) {
      console.error('Playback command failed:', error);
    } finally {
      this.pending -= 1;
      this.settledAt = Date.now();
    }
  }

  private dispatch(event: PlaybackEvent): void {
    const phase = nextPhase(this.phase, event);
    if (phase === this.phase) return;
    this.phase = phase;
    this.onPhase(phase);
  }
}
