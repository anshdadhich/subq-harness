let context: AudioContext | undefined;

export function playApprovalChime(): void {
  try {
    if (!context) context = new AudioContext();
    if (context.state === "suspended") void context.resume();
    const start = context.currentTime;
    const notes: [number, number][] = [
      [0, 880],
      [0.16, 660],
    ];
    for (const [offset, frequency] of notes) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + offset);
      gain.gain.exponentialRampToValueAtTime(0.12, start + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.14);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(start + offset);
      oscillator.stop(start + offset + 0.15);
    }
  } catch {
    // A blocked or unavailable audio context must never break the approval flow.
  }
}
