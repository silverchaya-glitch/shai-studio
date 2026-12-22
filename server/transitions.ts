// Transitions between joined clips: ffmpeg xfade names. A clip's transition is how it enters, from the clip before it.
export const TRANSITIONS = [
  "fade", "fadeblack", "fadewhite", "dissolve",
  "slideright", "slideleft", "slideup", "slidedown",
  "wiperight", "wipeleft", "diagtl",
  "circleopen", "circleclose", "vertopen", "horzopen", "radial",
  "zoomin", "hblur", "pixelize", "hlwind",
];
export const DURATIONS = [0.25, 0.5, 1];

// The two transition fields of a timeline item, cleaned. A hard cut has neither.
export function cleanTransition(x: { transition?: unknown; transitionDur?: unknown }) {
  if (typeof x.transition !== "string" || !TRANSITIONS.includes(x.transition)) return {};
  const d = Number(x.transitionDur);
  return { transition: x.transition, transitionDur: DURATIONS.includes(d) ? d : 0.5 };
}
