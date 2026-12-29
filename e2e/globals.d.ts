import type { AudibleStretch } from './fake-spotify';

declare global {
  interface Window {
    /** Set by fake-spotify/sdk.js. */
    __fakeSpotify: {
      audible: AudibleStretch[];
      audio: object | null;
      index: number;
      commands: { name: string; at: number }[];
      remote(name: string, body: unknown): void;
    };
    /** What the sound window sent to the speakers (see exact-timing.spec.ts). */
    __speakers: number[];
    __speakerRate: number;
  }
}
