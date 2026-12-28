// Types for what src/ad-free.test.ts imports, to check that the app and the
// pre-rendered page show the same intro.
export function renderAdFreePage(
  channels: { groups: unknown[]; total: number },
  opts: { site: string },
): { html: string };
