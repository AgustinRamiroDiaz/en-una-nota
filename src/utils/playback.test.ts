import { PlaybackController } from './playback';
import type { TabAudioGate } from './tabAudioGate';
import type { SpotifyPlayer, SpotifyPlayerState } from '../types/spotify.d';

const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

const prepare = () => Promise.resolve();

function setup() {
  const log: string[] = [];
  const finish: Record<string, () => void> = {};
  const command = (name: string) => () => {
    log.push(name);
    return new Promise<void>((resolve) => { finish[name] = resolve; });
  };
  const player = { pause: command('pause'), resume: command('resume'), nextTrack: command('next'), seek: command('seek'), getCurrentState: jest.fn().mockResolvedValue(null) };
  let gate: TabAudioGate | null = null;
  const setGate = (value: TabAudioGate | null) => { gate = value; };
  const onPhase = jest.fn();
  return { log, finish, player, setGate, onPhase, playback: new PlaybackController(player as unknown as SpotifyPlayer, () => gate, onPhase) };
}

const state = (paused: boolean, id = 'a') =>
  ({ paused, position: 0, track_window: { current_track: { id } } }) as unknown as SpotifyPlayerState;

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation();
  jest.spyOn(console, 'debug').mockImplementation();
});

afterEach(() => jest.useRealTimers());

it('sends commands one at a time, in the order they were pressed', async () => {
  const { log, finish, playback } = setup();
  void playback.next(1000);
  playback.toggle();
  await flush();
  expect(log).toEqual(['next']);
  finish.next();
  await flush();
  expect(log).toEqual(['next', 'pause']);
});

it('plays on from a snippet, but not while the next song is loading', async () => {
  const { log, finish, onPhase, playback } = setup();
  playback.onState(state(true, 'a'));
  void playback.next(5000);
  playback.play();
  await flush();
  finish.next();
  await flush();
  playback.play();
  expect(onPhase).toHaveBeenLastCalledWith('snippet');

  playback.onState(state(false, 'b'));
  playback.play();
  await flush();
  expect(onPhase).toHaveBeenLastCalledWith('free');
  expect(log).toEqual(['next', 'resume']);
});

it('follows Spotify only when a mismatch outlasts the settling delay', async () => {
  const { finish, player, onPhase, playback } = setup();
  playback.toggle();
  await flush();
  finish.resume();
  await flush();
  playback.onState(state(true));
  expect(onPhase.mock.calls).toEqual([['free']]);

  player.getCurrentState.mockResolvedValue(state(true));
  jest.advanceTimersByTime(500);
  await flush();
  expect(onPhase).toHaveBeenLastCalledWith('idle');
});

it('ends a snippet that was paused from elsewhere', async () => {
  const { finish, player, onPhase, playback } = setup();
  void playback.next(5000);
  await flush();
  finish.next();
  await flush();
  playback.onState(state(false));
  playback.onState(state(true));
  player.getCurrentState.mockResolvedValue(state(true));
  jest.advanceTimersByTime(500);
  await flush();
  expect(onPhase).toHaveBeenLastCalledWith('idle');
});

it('opens the gate for a song resumed from elsewhere', async () => {
  const { player, setGate, onPhase, playback } = setup();
  const open = jest.fn();
  setGate({ open, shut: jest.fn(), arm: jest.fn(), close: jest.fn() });
  player.getCurrentState.mockResolvedValue(state(false));
  playback.onState(state(false));
  jest.advanceTimersByTime(500);
  await flush();
  expect(open).toHaveBeenCalled();
  expect(onPhase).toHaveBeenLastCalledWith('free');
});

it('uses the timer when the gate closes while arming', async () => {
  const { log, setGate, playback } = setup();
  setGate({ open: jest.fn(), shut: jest.fn(), close: jest.fn(), arm: () => { setGate(null); return Promise.resolve(false); } });
  void playback.next(1000);
  await flush();
  expect(log).toEqual(['next']);
  jest.advanceTimersByTime(11000); // the timer's deadline
  expect(log).toEqual(['next', 'pause']);
});

it('holds a pause until a slow playlist has started', async () => {
  const { log, playback } = setup();
  let started: () => void = jest.fn();
  void playback.playRemote(1000, prepare, () => new Promise((resolve) => { started = resolve; }));
  await flush();
  playback.toggle();
  jest.advanceTimersByTime(9000);
  await flush();
  expect(log).toEqual([]);
  started();
  await flush();
  expect(log).toEqual([]);
  playback.onState(state(false));
  await flush();
  expect(log).toEqual(['pause']);
});

it('goes back to idle when a playlist fails to start', async () => {
  const { onPhase, playback } = setup();
  void playback.playRemote(1000, prepare, () => Promise.reject(new Error('404')));
  await flush();
  expect(onPhase.mock.calls).toEqual([['snippet'], ['idle']]);
});

it('sends only the last of several queued seeks, and starts a replaced snippet', async () => {
  const { log, finish, player, playback } = setup();
  const seek = jest.spyOn(player, 'seek');
  void playback.replay(1000);
  [10, 20, 30].forEach((ms) => { playback.seek(ms); });
  await flush();
  expect(seek.mock.calls).toEqual([[30]]);
  finish.seek();
  await flush();
  expect(log).toEqual(['seek', 'resume']);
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

it('starts a playlist even if next is pressed while it is being prepared', async () => {
  const { log, playback } = setup();
  let prepared: () => void = jest.fn();
  void playback.playRemote(1000, () => new Promise((resolve) => { prepared = resolve; }), () => { log.push('playlist'); return Promise.resolve(); });
  await flush();
  void playback.next(1000);
  prepared();
  await flush();
  playback.onState(state(false));
  await flush();
  expect(log).toEqual(['playlist', 'next']);
});

it('drops a playlist replaced by another one', async () => {
  const { log, playback } = setup();
  let prepared: () => void = jest.fn();
  void playback.playRemote(1000, () => new Promise((resolve) => { prepared = resolve; }), () => { log.push('first'); return Promise.resolve(); });
  await flush();
  void playback.playRemote(1000, prepare, () => { log.push('second'); return Promise.resolve(); });
  prepared();
  await flush();
  expect(log).toEqual(['second']);
});

it('does not take a late state of the previous song for the start of a playlist', async () => {
  const { log, playback } = setup();
  void playback.playRemote(1000, prepare, () => Promise.resolve());
  await flush();
  playback.toggle();
  playback.onState({ ...state(false), timestamp: Date.now() - 100 });
  await flush();
  expect(log).toEqual([]);
  playback.onState({ ...state(false), timestamp: Date.now() });
  await flush();
  expect(log).toEqual(['pause']);
});

it('pauses again, with the gate shut, when the pause after a snippet was lost', async () => {
  const { log, finish, player, setGate, onPhase, playback } = setup();
  const open = jest.fn();
  let end: () => void = jest.fn();
  setGate({ open, shut: jest.fn(), close: jest.fn(), arm: (_, onEnd) => { end = onEnd; return Promise.resolve(true); } });
  void playback.next(500);
  await flush();
  finish.next();
  await flush();
  end();
  finish.pause();
  await flush();
  player.getCurrentState.mockResolvedValue(state(false));
  jest.advanceTimersByTime(500);
  await flush();
  expect(log).toEqual(['next', 'pause', 'pause']);
  expect(open).not.toHaveBeenCalled();
  expect(onPhase).toHaveBeenLastCalledWith('idle');
});
