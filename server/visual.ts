/**
 * A visual (lib/visual.ts) as a picture, for the phone app, which has no canvas of the browser's to draw it on. The
 * engine is the dashboard's own, on @napi-rs/canvas; both load the first time a picture is asked for (about 20 MB).
 */
import { join } from "node:path";

/** The dashboard's tokens (app/globals.css), its half-transparent dark lines worked out on their background. */
const TOKENS = {
  light: { background: "#ffffff", text: "#1d1d1f", textSecondary: "#66666b", border: "#e5e5ea", accent: "#0c7a70", onAccent: "#ffffff", series: ["#0c7a70", "#9a5200", "#5fb3aa", "#66666b", "#1d1d1f"] },
  dark: { background: "#0c0c0e", text: "#f2f2f4", textSecondary: "#a0a0a8", border: "#222224", accent: "#5fd4c8", onAccent: "#04201d", series: ["#5fd4c8", "#f0b44c", "#2f8f86", "#a0a0a8", "#f2f2f4"] },
};
const FONT = "Perry Inter Tight";
const SCALE = 2;
/** The tallest picture, in its own pixels: a longer one is cut there, so a huge table can't take the server's memory. */
const MAX_HEIGHT = 12_000;
// At most 40 MB of RGBA pixels per canvas, including wide pictures.
const MAX_PIXELS = 10_000_000;

let engine: Promise<typeof import("sayshape") & { createCanvas: typeof import("@napi-rs/canvas").createCanvas; FakeCanvas: typeof import("sayshape/testing").FakeCanvas }> | undefined;
const load = () => engine ??= (async () => {
  const [{ createCanvas, GlobalFonts, Path2D }, sayshape, { FakeCanvas }] = await Promise.all([import("@napi-rs/canvas"), import("sayshape"), import("sayshape/testing")]);
  (globalThis as { Path2D?: unknown }).Path2D ??= Path2D;
  // Without it (a copy of Perry that has no source folder), the system's own sans-serif is used.
  GlobalFonts.registerFromPath(join(/*turbopackIgnore: true*/ process.cwd(), "app/fonts/inter-tight-latin-wght-normal.woff2"), FONT);
  // SayShape.picture() needs a browser document. Use its table layout here too, since a PNG can't
  // offer a working “Show all” button. Leave the shared component registry untouched.
  const coreComponents = sayshape.coreComponents.map<import("sayshape").ComponentDef>((component) =>
    component.type !== "table" ? component : {
      ...component,
      layout(box, ctx) { component.layout(box, { ...ctx, picture: true }); },
    });
  return { ...sayshape, coreComponents, createCanvas, FakeCanvas };
})().catch((error: unknown) => { engine = undefined; throw error; });

/** The picture, or null when the spec has nothing to draw. */
export async function drawVisual(spec: string, { width, dark }: { width: number; dark: boolean }): Promise<Buffer | null> {
  const { SayShape, coreComponents, themeFromTokens, createCanvas, FakeCanvas } = await load();
  const tokens = TOKENS[dark ? "dark" : "light"];
  const picture = createCanvas(width * SCALE, 1);
  const maxHeight = Math.min(MAX_HEIGHT, Math.floor(MAX_PIXELS / (width * SCALE)));
  // The engine's stand-in for a page's canvas, with a real one's pixels.
  const canvas = new FakeCanvas();
  Object.defineProperties(canvas, {
    getContext: { value: () => picture.getContext("2d") },
    width: { get: () => picture.width, set: (value: number) => { picture.width = value; } },
    height: { get: () => picture.height, set: (value: number) => { picture.height = Math.min(maxHeight, value); } },
  });
  const ui = new SayShape(canvas as unknown as HTMLCanvasElement, {
    components: coreComponents, presets: true, width, pixelRatio: SCALE, padding: 14, animate: false, changeChartShape: false, selectText: false, accessibility: "off",
    onWarning: () => { /* a part it can't draw is left out */ },
    theme: themeFromTokens({ ...tokens, dark, radius: 10, fontSize: 14, fontFamily: `"${FONT}", "Helvetica Neue", Arial, sans-serif` }),
  });
  try {
    ui.setSpec(spec);
    ui.renderNow();
    if (!ui.tree?.children.length) return null;
    const context = picture.getContext("2d");
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = tokens.background;
    context.fillRect(0, 0, picture.width, picture.height);
    if (ui.metrics.pixelHeight > picture.height) {
      // The canvas cap can still cut off a very long report. Make that visible in the saved image.
      context.globalCompositeOperation = "source-over";
      context.fillRect(0, picture.height - 34 * SCALE, picture.width, 34 * SCALE);
      context.fillStyle = tokens.text;
      context.font = `${13 * SCALE}px "${FONT}", sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText("Partial image · Open in dashboard", picture.width / 2, picture.height - 17 * SCALE, picture.width - 16 * SCALE);
    }
    return await picture.encode("png");
  } finally {
    ui.destroy();
  }
}
