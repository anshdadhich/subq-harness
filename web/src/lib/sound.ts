let context: AudioContext | undefined;
let primed = false;

function audio(): AudioContext | undefined {
  try {
    if (!context) context = new AudioContext();
    if (!primed) {
      primed = true;
      // Browsers keep a page's audio suspended until the first user gesture;
      // resuming then lets chimes play even while the window is minimized.
      const resume = (): void => {
        void context?.resume();
      };
      window.addEventListener("pointerdown", resume, { once: true });
      window.addEventListener("keydown", resume, { once: true });
    }
    if (context.state === "suspended") void context.resume();
    return context;
  } catch {
    return undefined;
  }
}

function chime(notes: [number, number][], volume = 0.12): void {
  const ctx = audio();
  if (!ctx) return;
  try {
    const start = ctx.currentTime;
    for (const [offset, frequency] of notes) {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + offset);
      gain.gain.exponentialRampToValueAtTime(volume, start + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.14);
      oscillator.connect(gain).connect(ctx.destination);
      oscillator.start(start + offset);
      oscillator.stop(start + offset + 0.15);
    }
  } catch {
    // A blocked or unavailable audio context must never break the agent flow.
  }
}

export function playApprovalChime(): void {
  chime([
    [0, 880],
    [0.16, 660],
  ]);
}

export function playQuestionChime(): void {
  chime([
    [0, 660],
    [0.14, 880],
  ]);
}

export function playCompletionChime(): void {
  chime(
    [
      [0, 523.25],
      [0.12, 659.25],
      [0.24, 783.99],
    ],
    0.08,
  );
}
