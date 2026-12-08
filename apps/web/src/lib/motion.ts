/** Motion defaults from docs/UI.md section 4. Motion shows a change of state; nothing moves to decorate. */
export const EASE = [0.2, 0, 0, 1] as const;

export const DURATION = {
  press: 0.1,
  page: 0.15,
  overlay: 0.2,
  step: 0.3,
  stockBar: 0.3,
  metric: 0.4,
  recovery: 0.4,
  allocation: 0.6,
  rowTint: 0.8,
} as const;
