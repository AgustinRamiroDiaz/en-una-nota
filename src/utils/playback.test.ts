import { nextPhase, PlaybackController } from './playback';
import type { SpotifyPlayer, SpotifyPlayerState } from '../types/spotify.d';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setup() {
  const log: string[] = [];
  const finish: Record<string, () => void> = {};
  const command = (name: string) => () => {
    log.push(name);
    return new Promise<void>((resolve) => { finish[name] = resolve; });
  };
  const player = { pause: command('pause'), resume: command('resume'), nextTrack: command('next'), seek: command('seek') };
  const onPhase = jest.fn();
  return { log, finish, onPhase, playback: new PlaybackController(player as unknown as SpotifyPlayer, onPhase) };
}

const state = (paused: boolean, timestamp: number) =>
  ({ paused, timestamp, position: 0, track_window: { current_track: { id: 'a' } } }) as unknown as SpotifyPlayerState;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(10000);
  jest.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => jest.useRealTimers());

it('keeps a snippet through the pauses Spotify reports while loading', () => {
  expect(nextPhase('snippet', 'observedPaused')).toBe('snippet');
  expect(nextPhase('free', 'observedPaused')).toBe('idle');
});

it('sends commands one at a time, in the order they were pressed', async () => {
  const { log, finish, playback } = setup();
  playback.next(1000);
  playback.toggle();
  await flush();
  expect(log).toEqual(['next']);
  finish.next();
  await flush();
  expect(log).toEqual(['next', 'pause']);
});

it('ignores states from before the last command', async () => {
  const { finish, onPhase, playback } = setup();
  playback.toggle();
  await flush();
  playback.onState(state(true, 10000));
  jest.setSystemTime(10100);
  finish.resume();
  await flush();
  playback.onState(state(true, 10050));
  expect(onPhase.mock.calls).toEqual([['free']]);

  playback.onState(state(true, 10200));
  expect(onPhase).toHaveBeenLastCalledWith('idle');
});

it('moves on when Spotify never answers a command', async () => {
  const { log, playback } = setup();
  playback.toggle();
  playback.toggle();
  await flush();
  expect(log).toEqual(['resume']);
  jest.advanceTimersByTime(5000);
  await flush();
  expect(log).toEqual(['resume', 'pause']);
});
