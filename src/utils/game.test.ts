import { gameReducer, GameAction, isFullyRevealed, newGame, retryDuration } from './game';

const play = (...actions: GameAction[]) => actions.reduce(gameReducer, newGame(1000));

it('starts each song hidden and with the default length', () => {
  const game = play(
    { type: 'songStarted', songId: 'a' },
    { type: 'allRevealed' },
    { type: 'durationSet', durationMs: 2000 },
    { type: 'songStarted', songId: 'b' }
  );
  expect(game).toMatchObject({ songNumber: 2, durationMs: 1000, revealed: { title: false, artist: false, album: false } });
});

it('keeps the round when the same song is reported again', () => {
  const game = play({ type: 'songStarted', songId: 'a' }, { type: 'revealed', part: 'title' });
  expect(gameReducer(game, { type: 'songStarted', songId: 'a' })).toBe(game);
});

it('is fully revealed once every part is', () => {
  const partly = play({ type: 'revealed', part: 'title' }, { type: 'revealed', part: 'artist' });
  expect(isFullyRevealed(partly)).toBe(false);
  expect(isFullyRevealed(gameReducer(partly, { type: 'revealed', part: 'album' }))).toBe(true);
});

it('applies a new default to the current song unless it has its own length', () => {
  const setDefault: GameAction = { type: 'defaultDurationSet', durationMs: 500 };
  expect(play(setDefault)).toMatchObject({ durationMs: 500, defaultDurationMs: 500 });
  expect(play({ type: 'durationSet', durationMs: 2000 }, setDefault)).toMatchObject({ durationMs: 2000, defaultDurationMs: 500 });
});

it('lengthens retries from the current length', () => {
  expect(retryDuration(play({ type: 'durationSet', durationMs: 1500 }), 20)).toBe(1800);
});
