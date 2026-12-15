// Regions and clicks share read_ui's global desktop coordinates. Round out to
// source pixel edges, then report the actual bounds (including fractional points).
export function frame(picture, region, source) {
  let { bounds, position, size, ...info } = picture;
  if (!bounds && position && size) bounds = { x: position[0], y: position[1], width: size[0], height: size[1] };
  let image = source;
  const { width, height } = image.getSize();
  if (!width || !height) throw new Error("Empty desktop image.");
  if (region) {
    if (!bounds || !(bounds.width > 0 && bounds.height > 0)) throw new Error("This window has no desktop coordinates.");
    const sx = width / bounds.width, sy = height / bounds.height;
    const x = Math.floor((region.x - bounds.x) * sx), y = Math.floor((region.y - bounds.y) * sy);
    const right = Math.ceil((region.x + region.width - bounds.x) * sx);
    const bottom = Math.ceil((region.y + region.height - bounds.y) * sy);
    if (x < 0 || y < 0 || right > width || bottom > height) throw new Error("Region outside the captured window. Check its bounds.");
    image = image.crop({ x, y, width: right - x, height: bottom - y });
    bounds = { x: bounds.x + x / sx, y: bounds.y + y / sy, width: (right - x) / sx, height: (bottom - y) / sy };
  } else if (Math.max(width, height) > 1280) {
    image = image.resize(width >= height ? { width: 1280 } : { height: 1280 });
  }
  const pixels = image.getSize();
  const mapping = bounds && { x: bounds.width / pixels.width, y: bounds.height / pixels.height };
  const bytes = image.toJPEG(70);
  if (!bytes.length) throw new Error("Could not encode the desktop image.");
  return { image: "data:image/jpeg;base64," + bytes.toString("base64"),
    result: JSON.stringify({ ...info, bounds, ...pixels, pointsPerPixel: mapping }) };
}
