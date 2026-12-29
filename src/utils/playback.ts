/**
 * Playback state machine
 *
 * The phase is what the player is meant to be doing. Spotify's own state arrives
 * late, so a mismatch only moves the phase if it is still there once our commands
 * have settled.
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

type PlaybackEvent =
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
  snippet: { snippetEnded: 'idle', play: 'free', pause: 'idle', seek: 'free' },
  free: { snippetRequested: 'snippet', pause: 'idle', observedPaused: 'idle' },
};

function nextPhase(phase: PlaybackPhase, event: PlaybackEvent): PlaybackPhase {
  return TRANSITIONS[phase][event] ?? phase;
}

// A command Spotify never answers must not block the ones after it.
const COMMAND_TIMEOUT_MS = 5000;
// How long Spotify gets to catch up before its state is compared with the phase.
const CHECK_DELAY_MS = 500;
// Longest wait for the device to start after the Web API accepted a play request.
const START_TIMEOUT_MS = 3000;

export class PlaybackController {
  private phase: PlaybackPhase = 'idle';
  private timer = new SnippetController();
  private trackId: string | null = null;
  // Changes when an action replaces the previous one.
  private request = 0;
  private lastSeek = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private commandCount = 0;
  private snippetStarted = false;
  // Whether Spotify has reported the pause that made the phase idle.
  private pauseConfirmed = true;
  // Song changes that were requested and are not done yet.
  private songChanges = 0;
  // The song `next` skipped, until Spotify reports another one.
  private skippedTrackId: string | null = null;
  private lastRemote = 0;
  private checkTimer: ReturnType<typeof setTimeout> | undefined;
  private onPlaying: ((state: SpotifyPlayerState) => void) | null = null;
  private stopper = { pause: () => this.endSnippet() };

  /** `getGate` returns the gate that cuts snippets, or null to use the timer. */
  constructor(
    private player: SpotifyPlayer,
    private getGate: () => TabAudioGate | null,
    private onPhase: (phase: PlaybackPhase) => void
  ) {}

  onState(state: SpotifyPlayerState): void {
    this.trackId = state.track_window.current_track?.id ?? null;
    if (this.trackId !== this.skippedTrackId) this.skippedTrackId = null;
    this.timer.onState(this.stopper, state);
    if (!state.paused) {
      this.onPlaying?.(state);
      if (this.phase === 'snippet' && this.pending === 0 && !state.loading) this.snippetStarted = true;
    }
    if (state.paused !== (this.phase === 'idle')) this.scheduleCheck();
  }

  toggle(): void {
    if (this.phase === 'idle') {
      this.play();
      return;
    }
    this.replaceAction();
    this.dispatch('pause');
    void this.enqueue(() => this.send(this.player.pause()));
  }

  /**
   * Lets the song play on, also when a snippet was going to stop it. Leaves the
   * snippet of a song that is still loading alone: this is about the current one.
   */
  play(): void {
    if (this.phase === 'free') return;
    if (this.phase === 'snippet' && (this.songChanges > 0 || this.skippedTrackId !== null)) return;
    this.replaceAction();
    this.dispatch('play');
    this.getGate()?.open();
    void this.enqueue(() => this.send(this.player.resume()));
  }

  seek(positionMs: number): void {
    this.replaceAction();
    this.dispatch('seek');
    if (this.phase === 'free') this.getGate()?.open();
    const seek = ++this.lastSeek;
    void this.enqueue(async () => {
      if (seek !== this.lastSeek) return;
      await this.send(this.player.seek(positionMs));
      // The seek may have replaced a snippet that had not started yet.
      if (this.phase === 'free') await this.send(this.player.resume());
    });
  }

  next(durationMs: number): Promise<void> {
    const isCurrent = this.requestSnippet();
    return this.changeSong(async () => {
      if (this.getGate()) await this.pauseSong();
      await this.armSnippet(durationMs, this.trackId, isCurrent);
      this.skippedTrackId = this.trackId;
      // Runs even when replaced: pressing next twice skips two songs.
      await this.send(this.player.nextTrack());
    });
  }

  replay(durationMs: number): Promise<void> {
    const isCurrent = this.requestSnippet();
    return this.enqueue(async () => {
      if (this.getGate()) await this.pauseSong();
      await this.armSnippet(durationMs, null, isCurrent);
      if (!isCurrent()) return;
      await this.send(this.player.seek(0));
      await this.send(this.player.resume());
    });
  }

  /**
   * Plays a snippet of what `start` makes the device play through the Web API.
   * `prepare` runs first and may be slow. Only another `playRemote` replaces the
   * start: other actions apply to what it plays.
   */
  playRemote(durationMs: number, prepare: () => Promise<void>, start: () => Promise<void>): Promise<void> {
    const isCurrent = this.requestSnippet();
    const remote = ++this.lastRemote;
    return this.changeSong(async () => {
      if (remote !== this.lastRemote) return;
      try {
        await this.pauseSong();
        await prepare();
        if (remote !== this.lastRemote) return;
        await this.armSnippet(durationMs, null, isCurrent);

        const startedAt = Date.now();
        const playing = new Promise<void>((resolve) => {
          this.onPlaying = (state) => {
            // Older states are about the previous song.
            if ((state.timestamp ?? startedAt) >= startedAt) resolve();
          };
        });
        await start();
        // Commands sent before the device starts would be overridden by the start.
        if (!(await withTimeout(playing, START_TIMEOUT_MS))) console.error('The device did not start playing in time');
      } catch (error) {
        console.error('Playback failed to start:', error);
        if (isCurrent()) {
          this.replaceAction();
          void this.endSnippet();
        }
      } finally {
        this.onPlaying = null;
      }
    });
  }

  dispose(): void {
    this.replaceAction();
    this.commandCount += 1;
    clearTimeout(this.checkTimer);
  }

  private replaceAction(): void {
    this.request += 1;
    this.timer.cancel();
    this.getGate()?.shut();
  }

  private requestSnippet(): () => boolean {
    this.replaceAction();
    this.snippetStarted = false;
    this.dispatch('snippetRequested');
    const request = this.request;
    return () => request === this.request;
  }

  private async pauseSong(): Promise<void> {
    if (this.trackId) await this.send(this.player.pause());
  }

  private async armSnippet(durationMs: number, skipTrackId: string | null, isCurrent: () => boolean): Promise<void> {
    if (!isCurrent()) return;
    const armed = await this.getGate()?.arm(durationMs, () => { void this.endSnippet(); });
    // The gate may have closed meanwhile.
    if (!armed && isCurrent()) this.timer.arm(this.stopper, durationMs, skipTrackId);
  }

  // Skips the queue: waiting for a slow reply to the start would lengthen the snippet.
  private endSnippet(): Promise<void> {
    this.dispatch('snippetEnded');
    const paused = this.track(this.send(this.player.pause()));
    this.queue = Promise.all([this.queue, paused]);
    return paused;
  }

  private async changeSong(command: () => Promise<void>): Promise<void> {
    this.songChanges += 1;
    await this.enqueue(command);
    this.songChanges -= 1;
  }

  private enqueue(command: () => Promise<void>): Promise<void> {
    const done = this.track(this.queue.then(command));
    this.queue = done;
    return done;
  }

  private async track(command: Promise<void>): Promise<void> {
    this.pending += 1;
    this.commandCount += 1;
    await command;
    this.pending -= 1;
    if (this.pending === 0) this.scheduleCheck();
  }

  // Failures are only logged: the check that follows picks up what really happened.
  private async send(command: Promise<void>): Promise<void> {
    try {
      if (!(await withTimeout(command, COMMAND_TIMEOUT_MS))) console.error('Spotify did not answer a playback command');
    } catch (error) {
      console.error('Playback command failed:', error);
    }
  }

  private scheduleCheck(): void {
    clearTimeout(this.checkTimer);
    this.checkTimer = setTimeout(() => { void this.check(); }, CHECK_DELAY_MS);
  }

  private async check(): Promise<void> {
    const { commandCount } = this;
    if (this.pending > 0) return;
    const state = await this.player.getCurrentState().catch((error: unknown) => {
      console.error('Could not read the playback state:', error);
      return null;
    });
    if (!state || state.loading || commandCount !== this.commandCount) return;

    if (!state.paused) {
      if (this.phase === 'idle' && !this.pauseConfirmed) {
        // Our pause was lost. Following Spotify here would give the song away.
        void this.enqueue(() => this.send(this.player.pause()));
        return;
      }
      if (this.phase === 'idle') this.getGate()?.open();
      this.dispatch('observedPlaying');
    } else if (this.phase !== 'snippet') {
      this.dispatch('observedPaused');
      this.pauseConfirmed = true;
    } else if (this.snippetStarted) {
      this.replaceAction();
      void this.endSnippet();
    }
  }

  private dispatch(event: PlaybackEvent): void {
    const phase = nextPhase(this.phase, event);
    if (phase === this.phase) return;
    this.phase = phase;
    this.pauseConfirmed = false;
    this.onPhase(phase);
  }
}

/** Resolves to false if `promise` takes longer than `ms`. */
function withTimeout(promise: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { resolve(false); }, ms);
    promise.then(() => { resolve(true); }, reject).finally(() => { clearTimeout(timer); });
  });
}
