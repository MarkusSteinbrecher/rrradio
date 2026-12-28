/**
 * Report which of `elements` are on screen: once after the first layout, then
 * after each scroll settles. Returns a function that stops watching.
 */
export function watchOnScreen(
  elements: Iterable<HTMLElement>,
  onChange: (visible: HTMLElement[]) => void,
  settleMs = 250,
): () => void {
  const all = [...elements];
  const visible = new Set<Element>();
  let timer: number | undefined;
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) visible.add(e.target);
      else visible.delete(e.target);
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(() => onChange(all.filter((el) => visible.has(el))), settleMs);
  });
  for (const el of all) observer.observe(el);
  return () => {
    window.clearTimeout(timer);
    observer.disconnect();
  };
}
