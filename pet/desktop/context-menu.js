/**
 * The right-click menu of a window showing Perry's pages. Electron has none of its own: without this, a right
 * click does nothing, so text can't be copied or pasted with the mouse and a misspelling can't be fixed.
 *
 * What a browser offers for what was clicked: spelling suggestions, cut, copy and paste in a field, copy for a
 * selection, a link's address, an image. Nothing is shown where there is nothing to do. A page that draws a menu
 * of its own cancels the `contextmenu` event, and Chromium then never asks for this one.
 *
 * The listener is the page's, and goes with it.
 */

import { app, BrowserWindow, clipboard, Menu } from "electron";

/** Spelling suggestions offered at most, as Chromium does. */
const SUGGESTIONS = 5;

/** The items for a right click with `params` (Electron's ContextMenuParams) in `contents`, or none. */
function items(contents, params) {
  const { editFlags, isEditable, selectionText, linkURL, mediaType, hasImageContents, misspelledWord, dictionarySuggestions, x, y } = params;
  const groups = [];
  if (isEditable && misspelledWord) {
    const fixes = dictionarySuggestions.slice(0, SUGGESTIONS).map((word) => ({ label: word, click: () => contents.replaceMisspelling(word) }));
    groups.push([
      ...(fixes.length ? fixes : [{ label: "No guesses found", enabled: false }]),
      { label: "Add to dictionary", click: () => contents.session.addWordToSpellCheckerDictionary(misspelledWord) },
    ]);
  }
  if (linkURL && !/^javascript:/i.test(linkURL)) groups.push([{ label: "Copy link address", click: () => void clipboard.writeText(linkURL).catch((error) => console.error("Could not copy the link", error)) }]);
  if (mediaType === "image" && hasImageContents) groups.push([{ label: "Copy image", click: () => contents.copyImageAt(x, y) }]);
  if (isEditable) {
    groups.push(
      [{ role: "undo", enabled: editFlags.canUndo }, { role: "redo", enabled: editFlags.canRedo }],
      [
        { role: "cut", enabled: editFlags.canCut },
        { role: "copy", enabled: editFlags.canCopy },
        { role: "paste", enabled: editFlags.canPaste },
        { role: "selectAll", enabled: editFlags.canSelectAll },
      ],
    );
  } else if (selectionText.trim()) groups.push([{ role: "copy", enabled: editFlags.canCopy }]);
  // Run from a checkout, the page can be looked into where it was clicked.
  if (!app.isPackaged) groups.push([{ label: "Inspect element", click: () => contents.inspectElement(x, y) }]);
  return groups.flatMap((group, index) => (index ? [{ type: "separator" }, ...group] : group));
}

/** Gives the pages in `contents` (a window's webContents) the right-click menu. */
export function contextMenu(contents) {
  contents.on("context-menu", (_event, params) => {
    const template = items(contents, params);
    if (!template.length || contents.isDestroyed()) return;
    const window = BrowserWindow.fromWebContents(contents) ?? undefined;
    Menu.buildFromTemplate(template).popup({ window, frame: params.frame ?? undefined, sourceType: params.menuSourceType });
  });
}
