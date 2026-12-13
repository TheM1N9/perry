/**
 * Pinch to zoom, for the few things a pinch should zoom (an image, the browser's page), never the whole screen. A
 * trackpad's pinch reaches a page as a wheel event with Ctrl held, and its `deltaY` says how far: each event is a small
 * step, so the zoom follows the fingers. A mouse wheel with Ctrl held zooms the same way.
 */
export const pinchStep = (event: WheelEvent) => Math.exp(-Math.max(-30, Math.min(30, event.deltaY)) * 0.01);

/**
 * Pinch inside a scrolling `box` to enlarge `image` around the pointer, up to `max` times, and back down to its first
 * size; a double click goes straight back. Everything is on the two elements, so the teardown removes all of it.
 */
export function pinchZoomImage(box: HTMLElement, image: HTMLImageElement, max = 6) {
  let scale = 1;
  let base = 0;
  let style = "";
  const reset = () => {
    scale = 1;
    image.style.cssText = style;
    box.scrollLeft = 0;
    box.scrollTop = 0;
  };
  const onWheel = (event: WheelEvent) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    if (scale === 1) { base = image.getBoundingClientRect().width; style = image.style.cssText; }
    const next = Math.min(max, Math.max(1, scale * pinchStep(event)));
    if (next === scale) return;
    const rect = box.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    // The point of the image under the pointer, to keep it there.
    const at = { x: (box.scrollLeft + x) / scale, y: (box.scrollTop + y) / scale };
    if (next < 1.01) return reset();
    scale = next;
    image.style.maxWidth = "none";
    image.style.maxHeight = "none";
    image.style.width = `${base * scale}px`;
    box.scrollLeft = at.x * scale - x;
    box.scrollTop = at.y * scale - y;
  };
  box.addEventListener("wheel", onWheel, { passive: false });
  box.addEventListener("dblclick", reset);
  return () => {
    box.removeEventListener("wheel", onWheel);
    box.removeEventListener("dblclick", reset);
  };
}
