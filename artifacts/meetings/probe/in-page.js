/**
 * Runs `fn` in a window's page with `args` as its arguments, through CDP Runtime.callFunctionOn: the script is the
 * function's own source, never text built from values. `fn` uses nothing from around it, only its arguments.
 */
export async function inPage(window, fn, ...args) {
  const cdp = window.webContents.debugger;
  if (!cdp.isAttached()) cdp.attach("1.3");
  const { result: page } = await cdp.sendCommand("Runtime.evaluate", { expression: "globalThis" });
  try {
    const { result, exceptionDetails } = await cdp.sendCommand("Runtime.callFunctionOn", {
      objectId: page.objectId, functionDeclaration: String(fn), arguments: args.map((value) => ({ value })), awaitPromise: true, returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  } finally {
    await cdp.sendCommand("Runtime.releaseObject", { objectId: page.objectId }).catch(() => {});
  }
}
