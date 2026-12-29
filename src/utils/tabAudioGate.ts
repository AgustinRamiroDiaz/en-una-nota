/**
 * Tab audio gate
 *
 * Captures this tab's own audio, silences the original, and plays it back through
 * a sample-counting gate (public/snippet-gate.js). Snippet length then depends on
 * the gate and not on how quickly Spotify reacts to pause().
 *
 * Silencing covers everything the tab plays, Web Audio included, so the gated
 * sound has to come out of another window. A Document Picture-in-Picture window
 * is used because it shares the opener's click and may play audio right away.
 */

// How long a snippet may take to be heard before the capture is considered dead.
const DEADLINE_SLACK_MS = 10000;
const TONE_TIMEOUT_MS = 2000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type PipWindow = Window & typeof globalThis;

declare global {
  interface Window {
    documentPictureInPicture?: EventTarget & {
      readonly window: PipWindow | null;
      requestWindow(options: { width: number; height: number }): Promise<PipWindow>;
    };
  }
}

export interface TabAudioGate {
  /** Lets everything through. */
  open(): void;
  /** Lets nothing through. */
  shut(): void;
  /**
   * Resolves to true once previous audio has drained and the gate is waiting for
   * the snippet, or to false if another call replaced this one or the gate closed.
   * After true, `onEnd` runs when the snippet has played or the gate closes. The gate closes
   * itself if the snippet is never heard.
   */
  arm(durationMs: number, onEnd: () => void): Promise<boolean>;
  close(): void;
}

export function isTabAudioGateSupported(): boolean {
  return (
    !!window.documentPictureInPicture &&
    // Missing on insecure origins and on phones, whatever the types say.
    'mediaDevices' in navigator &&
    'getDisplayMedia' in navigator.mediaDevices &&
    'suppressLocalAudioPlayback' in navigator.mediaDevices.getSupportedConstraints()
  );
}

/** Must be called from a click: both the capture and the window require one. */
/**
 * Chrome sometimes starts a capture that only ever delivers silence. Plays a tone
 * in the captured tab, where the capture mutes it, and checks that it comes through.
 */
async function hearsTab(context: AudioContext, source: AudioNode): Promise<boolean> {
  const analyser = context.createAnalyser();
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);

  const tabContext = new AudioContext();
  const tone = tabContext.createOscillator();
  const volume = tabContext.createGain();
  volume.gain.value = 0.01;
  tone.connect(volume).connect(tabContext.destination);
  tone.start();
  try {
    for (let waited = 0; waited < TONE_TIMEOUT_MS; waited += 50) {
      await sleep(50);
      analyser.getFloatTimeDomainData(samples);
      if (samples.some((sample) => Math.abs(sample) > 0.001)) return true;
    }
    return false;
  } finally {
    source.disconnect(analyser);
    await tabContext.close();
    await sleep(200); // let the tone clear the capture
  }
}

export async function openTabAudioGate(message: string, onClosed: () => void): Promise<TabAudioGate> {
  const pictureInPicture = window.documentPictureInPicture;
  if (!pictureInPicture) throw new Error('Picture-in-Picture windows are not supported');

  const capture = navigator.mediaDevices.getDisplayMedia({
    video: true, // audio-only capture is not allowed
    audio: {
      suppressLocalAudioPlayback: true,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 2,
    },
    preferCurrentTab: true,
    selfBrowserSurface: 'include',
  } as DisplayMediaStreamOptions);
  const pipRequest = pictureInPicture.requestWindow({ width: 240, height: 52 }).then((pip) => {
    pip.document.body.textContent = message;
    pip.document.body.style.cssText = 'margin:0;padding:8px;font:700 12px/1.5 sans-serif;background:#ffd93d;color:#111';
    return pip;
  });

  const [streamResult, pipResult] = await Promise.allSettled([capture, pipRequest]);
  const release = () => {
    if (streamResult.status === 'fulfilled') streamResult.value.getTracks().forEach((track) => { track.stop(); });
    if (pipResult.status === 'fulfilled') pipResult.value.close();
  };

  try {
    if (streamResult.status === 'rejected') throw streamResult.reason;
    if (pipResult.status === 'rejected') throw pipResult.reason;
    const pip = pipResult.value;
    const audioTrack = streamResult.value.getAudioTracks().at(0);
    if (!audioTrack) throw new Error('The tab was shared without its audio');
    streamResult.value.getVideoTracks().forEach((track) => { track.stop(); });
    const assertPipOpen = () => {
      if (pip.closed) throw new DOMException('The sound window was closed', 'NotAllowedError');
    };
    assertPipOpen();

    const context = new pip.AudioContext({ latencyHint: 'interactive' });
    await context.audioWorklet.addModule(new URL(`${process.env.PUBLIC_URL ?? ''}/snippet-gate.js`, window.location.href).href);
    const node = new pip.AudioWorkletNode(context, 'snippet-gate', { outputChannelCount: [2] });
    const source = context.createMediaStreamSource(new pip.MediaStream([audioTrack]));
    // Connected from the start: Chrome replays what an unconnected source buffered.
    node.port.postMessage({ mode: 'shut', frames: 0, id: 0 });
    source.connect(node).connect(context.destination);
    await context.resume();
    if (!(await hearsTab(context, source))) throw new Error('The tab capture is silent');
    assertPipOpen();
    node.port.postMessage({ mode: 'open', frames: 0, id: 0 });

    let id = 0;
    let settleArm: ((ready: boolean) => void) | null = null;
    let endSnippet: (() => void) | null = null;
    let deadline: ReturnType<typeof setTimeout> | undefined;

    const setMode = (mode: 'open' | 'shut' | 'draining', frames = 0) => {
      settleArm?.(false);
      settleArm = null;
      endSnippet = null;
      clearTimeout(deadline);
      id += 1;
      node.port.postMessage({ mode, frames, id });
    };

    node.port.onmessage = ({ data }: MessageEvent<{ type: 'drained' | 'ended'; id: number }>) => {
      if (data.id !== id) return;
      if (data.type === 'drained') {
        settleArm?.(true);
        settleArm = null;
      } else {
        clearTimeout(deadline);
        endSnippet?.();
        endSnippet = null;
      }
    };

    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(deadline);
      if (settleArm) settleArm(false);
      else endSnippet?.();
      release();
      onClosed();
    };
    pip.addEventListener('pagehide', close);
    audioTrack.addEventListener('ended', close);

    return {
      open: () => { setMode('open'); },
      shut: () => { setMode('shut'); },
      arm: (durationMs, onEnd) => {
        setMode('draining', Math.round((durationMs / 1000) * context.sampleRate));
        endSnippet = onEnd;
        deadline = setTimeout(close, durationMs + DEADLINE_SLACK_MS);
        return new Promise((resolve) => {
          settleArm = resolve;
        });
      },
      close,
    };
  } catch (error) {
    release();
    throw error;
  }
}
