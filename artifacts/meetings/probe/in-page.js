/**
 * Runs `fn` in a window's page with `args` as its arguments, through CDP Runtime.callFunctionOn: the script is the
 * function's own source, never text built from values. `fn` uses nothing from around it, only its arguments.
 */
export async function inPage(window, fn, ...args) {
  const cdp = window.webContents.debugger;
  if (!cdp.isAttached()) cdp.attach("1.3");
  // A page that stops answering fails the call with its name, after 10 s, instead of holding the run.
  let timer;
  const late = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`The page did not answer in 10 s: ${String(fn).slice(0, 80)}`)), 10_000); });
  const ask = async () => {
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
  };
  try { return await Promise.race([ask(), late]); } finally { clearTimeout(timer); }
}
