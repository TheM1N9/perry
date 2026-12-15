// Run only in a disposable Electron instance. Neither window is ever shown.
// The only pixel source here is a hidden BrowserWindow's own renderer.
import { app, BrowserWindow, nativeTheme } from "electron";
import { EventEmitter } from "node:events";
import { join, resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { desktopRunner } from "../../pet/computer/runner.js";
import { controlPanel } from "../../pet/computer/panel.js";
import { drawHint } from "../../pet/computer/overlay.js";
import { ownerInput } from "./pointing.mjs";

const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
app.setPath("userData", process.env.PERRY_HOME);
app.setActivationPolicy("prohibited");
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("force-prefers-reduced-motion");
app.whenReady().then(run).catch(error => { console.error(error); app.exit(1); });
async function run() {
  const fail = setTimeout(() => { console.error("Fixture did not finish."); app.exit(1); }, 25000);
  nativeTheme.themeSource = "dark";
  const displays = [
    { bounds: { x: 0, y: 0, width: 800, height: 500 }, scaleFactor: 2 },
    { bounds: { x: -900, y: -120, width: 900, height: 600 }, scaleFactor: 1 },
  ];
  const desktop = Object.assign(new EventEmitter(), { getDisplayNearestPoint: p => displays[Number(p.x < 0)] });
  let overlay, through, shown, pending, request, frame;
  const owner = new EventEmitter();
  const evidence = [];
  const hidden = { show: false, focusable: false, frame: false, webPreferences: { offscreen: true, sandbox: true } };
  const fixture = new BrowserWindow({ ...hidden, width: 800, height: 500 });
  const page = fixture.webContents;
  fixture.once("closed", () => owner.emit("closed"));

  // Retain real Electron settings and rendering. Replace physical origins and
  // showInactive only. Route synthetic clicks according to the configured flags.
  class Window {
    constructor(options) {
      assert.ok(options.transparent && !options.focusable && !options.show && options.alwaysOnTop);
      assert.ok(!overlay || overlay.isDestroyed());
      shown = through = false;
      const win = overlay = new BrowserWindow({ ...options, x: 0, y: 0, webPreferences: { ...options.webPreferences, offscreen: true } });
      const ignore = win.setIgnoreMouseEvents.bind(win);
      win.setIgnoreMouseEvents = (value, settings) => {
        through = value && settings.forward;
        ignore(value, settings);
      };
      frame = { x: options.x, y: options.y, width: options.width, height: options.height };
      win.getContentBounds = () => frame;
      win.showInactive = () => { shown = true; };
      return win;
    }
  }
  const pet = desktopRunner({
    watch: ownerInput(owner),
    call: async name => name === "screen:claim" ? request : name === "screen:pending" ? pending : true,
    draw: (...args) => drawHint(...args, desktop, Window),
    async dispatch({ action }) {
      assert.equal(action, "screenshot");
      assert.ok(overlay.isDestroyed());
      const image = await page.capturePage();
      writeFileSync(join(out, "fixture.png"), image.toPNG());
      return image.toPNG();
    },
  });
  let serial = 0;
  function perform(params) {
    request = { turnId: "lesson", action: "point", app: "Fixture", style: { color: "#00786f", size: 24 }, ...params };
    pending = String(++serial);
    return pet.perform(pending);
  }
  try {
    const workArea = displays[1].bounds;
    const panelLife = new AbortController();
    let position, panelWindow;
    class HiddenPanel {
      constructor(options) {
        position = { x: options.x, y: options.y, width: options.width, height: options.height };
        panelWindow = new BrowserWindow({ ...options, x: 0, y: 0, webPreferences: { ...options.webPreferences, offscreen: true } });
        panelWindow.showInactive = () => {};
        panelWindow.getBounds = () => position;
        panelWindow.setPosition = (x, y) => { position = { ...position, x, y }; };
        return panelWindow;
      }
    }
    const panel = controlPanel(fixture, panelLife.signal, assert.fail, assert.fail, {
      getCursorScreenPoint: () => ({ x: -450, y: 0 }),
      getDisplayNearestPoint: () => ({ workArea }), getDisplayMatching: () => ({ workArea }),
    }, HiddenPanel);
    await panel.ready;
    const top = position;
    panel.avoid({ x: 20, y: top.y });
    assert.deepEqual(position, top);
    panel.avoid({ x: -450, y: top.y + 10 });
    const bottom = position;
    assert.ok(bottom.y > top.y + top.height && bottom.y + bottom.height <= workArea.y + workArea.height);
    panel.update(true);
    panel.avoid({ x: -450, y: bottom.y + 10 });
    assert.deepEqual(position, bottom);
    panel.update(false);
    panel.avoid({ x: -450, y: bottom.y + 10 });
    assert.deepEqual(position, top);
    panelLife.abort();
    assert.ok(panelWindow.isDestroyed());
    evidence.push({ panelClearsTargets: true, stationaryOnPause: true });
    await page.loadURL("data:text/html," + encodeURIComponent(`<body style="background:white"><button style="position:absolute;left:160px;top:125px;width:80px;height:50px" onclick="this.textContent='Done'">Next</button>`));
    const before = (await page.capturePage()).toPNG();
    for (const { bounds, scaleFactor } of displays) {
      for (const kind of ["circle", "arrow", "text", "box"]) {
        const label = kind === "text" ? "Choose <Next>" : undefined;
        await perform({ kind, label, x: 200 * scaleFactor, y: 150 * scaleFactor,
          screenshot: { bounds, width: bounds.width * scaleFactor, height: bounds.height * scaleFactor } });
        assert.ok(shown && through && !overlay.isVisible());
        assert.deepEqual(frame, bounds);
        const info = await overlay.webContents.executeJavaScript(`(() => {
          const m = document.querySelector("#mark"), t = document.querySelector("#tip"), g = document.querySelector("#guide");
          const box = (m.hidden ? t : m).getBoundingClientRect();
          return { x: box.left + (m.hidden ? 0 : box.width/2), y: box.top + box.height/2,
            label: g.innerText.trim(), image: g.querySelector("img").naturalWidth, font: getComputedStyle(g.querySelector("span")).fontSize,
            animation: getComputedStyle(g).animationName, dark: matchMedia("(prefers-color-scheme: dark)").matches };
        })()`);
        assert.equal(info.x, 200);
        assert.equal(info.y, 150);
        assert.equal(info.label, label ?? "");
        assert.equal(info.font, "24px");
        assert.ok(info.dark && info.image > 0);
        assert.equal(info.animation, "none");
        const png = (await overlay.webContents.capturePage()).toPNG();
        assert.ok(png.length > 2000);
        writeFileSync(join(out, kind + "-" + scaleFactor + "x.png"), png);
        evidence.push({ kind, bounds, scaleFactor, ...info });
      }
    }
    assert.deepEqual(await perform({ action: "screenshot" }), before);
    const element = { x: 160, y: 125, width: 80, height: 50 };
    const step = perform({ kind: "circle", teach: true, element });
    for (let i = 0; i < 250 && (!shown || overlay.isDestroyed()); i++) await wait(20);
    assert.ok(shown && !overlay.isDestroyed());
    owner.emit("click", 135, 150);
    if (through) await page.executeJavaScript("document.elementFromPoint(135, 150).click()");
    assert.ok(!overlay.isDestroyed());
    owner.emit("click", 200, 150);
    if (through) await page.executeJavaScript("document.elementFromPoint(200, 150).click()");
    assert.equal(JSON.parse((await step).result).clicked, true);
    assert.equal(await page.executeJavaScript("document.querySelector('button').textContent"), "Done");
    assert.ok(overlay.isDestroyed());
    await perform({ kind: "arrow", element });
    owner.emit("input", "scroll");
    assert.ok(overlay.isDestroyed());
    await perform({ kind: "box", element });
    fixture.destroy();
    assert.ok(overlay.isDestroyed());
    assert.deepEqual(desktop.eventNames(), []);
    assert.deepEqual(owner.eventNames(), []);
    evidence.push({ clickThrough: true, taught: true, clearedOnScroll: true, clearedOnClose: true, captureIdentical: true });
    console.log(evidence.at(-1));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    pet.stop();
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    writeFileSync(join(out, "overlay.json"), JSON.stringify(evidence, null, 2));
    clearTimeout(fail);
    app.exit(process.exitCode || 0);
  }
}
