/* global sampleRate */

/**
 * Gate between the captured tab audio and the speakers (see src/utils/tabAudioGate.ts).
 *
 *   open      passes everything
 *   shut      passes nothing
 *   draining  shut until the previous audio has gone quiet, then armed
 *   armed     shut until the first audible sample, then playing
 *   playing   passes exactly `frames` samples, then shut
 */
const AUDIBLE_LEVEL = 0.001; // -60 dBFS
const DRAIN_FRAMES = Math.round(sampleRate * 0.1);
const FADE_FRAMES = Math.round(sampleRate * 0.003); // avoids a click at the cut

class SnippetGate extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mode = 'open';
    this.port.onmessage = ({ data }) => {
      this.mode = data.mode;
      this.id = data.id;
      this.remaining = data.frames;
      this.quiet = 0;
    };
  }

  // Advances the gate by one sample and returns the gain to apply to it.
  step(level) {
    const audible = level > AUDIBLE_LEVEL;
    if (this.mode === 'draining') {
      this.quiet = audible ? 0 : this.quiet + 1;
      if (this.quiet >= DRAIN_FRAMES) {
        this.mode = 'armed';
        this.port.postMessage({ type: 'drained', id: this.id });
      }
      return 0;
    }
    if (this.mode === 'armed' && audible) this.mode = 'playing';
    if (this.mode === 'playing') {
      const gain = Math.min(1, this.remaining / FADE_FRAMES);
      this.remaining -= 1;
      if (this.remaining <= 0) {
        this.mode = 'shut';
        this.port.postMessage({ type: 'ended', id: this.id });
      }
      return gain;
    }
    return this.mode === 'open' ? 1 : 0;
  }

  process([input], [output]) {
    for (let i = 0; i < output[0].length; i++) {
      // A source with nothing to play delivers no channels at all.
      let level = 0;
      for (const channel of input) level = Math.max(level, Math.abs(channel[i]));
      const gain = this.step(level);
      for (let c = 0; c < output.length; c++) {
        output[c][i] = input.length ? gain * input[Math.min(c, input.length - 1)][i] : 0;
      }
    }
    return true;
  }
}

registerProcessor('snippet-gate', SnippetGate);
