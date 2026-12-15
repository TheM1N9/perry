const { ipcRenderer } = require("electron");

function draw(_, { x, y, width, height, kind, label, style }) {
  const { color, size } = style;
  document.body.style.setProperty("--ink", color);
  document.body.style.setProperty("--size", size + "px");
  const guide = document.getElementById("guide");
  const text = guide.querySelector("span");
  text.textContent = label ?? "";
  const [r, g, b] = color.slice(1).match(/../g).map(pair => {
    const c = parseInt(pair, 16) / 255;
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  });
  text.style.color = .2126 * r + .7152 * g + .0722 * b > .179 ? "black" : "white";

  const mark = document.getElementById("mark");
  const ring = kind === "circle" || kind === "box";
  if (ring) {
    mark.hidden = false;
    mark.className = kind;
    Object.assign(mark.style, { left: x + "px", top: y + "px", width: width + 12 + "px", height: height + 12 + "px" });
  }

  // Keep the arrowhead on the control (or the outline) and the label
  // outside it, even with a large font or a target against a display edge.
  const right = x < innerWidth / 2;
  const direction = right ? 1 : -1;
  const tip = document.getElementById("tip");
  const edge = x + direction * (ring ? width / 2 + 12 : 0);
  Object.assign(tip.style, { left: edge + "px", top: y - 12 + "px", transform: 'scaleX(' + direction + ')' });
  guide.style.flexDirection = right ? "row" : "row-reverse";
  const w = guide.offsetWidth, h = guide.offsetHeight;
  const left = right ? edge + 54 : edge - 54 - w;
  const clamp = (value, max) => Math.max(6, Math.min(value, max - 6));
  let top = y - h / 2;
  if (left < 6 || left + w > innerWidth - 6) {
    top = y < innerHeight / 2 ? y + height / 2 + 22 : y - height / 2 - 22 - h;
  }
  guide.style.left = clamp(left, innerWidth - w) + "px";
  guide.style.top = clamp(top, innerHeight - h) + "px";
  ipcRenderer.send("drawn");
}
ipcRenderer.once("draw", draw);
window.addEventListener("pagehide", () => ipcRenderer.off("draw", draw), { once: true });
