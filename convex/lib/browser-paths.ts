import { join } from "node:path";
import { HOME } from "../../runner/home";

/**
 * Perry's browser: where its profiles and records live, in Perry's home (browser.ts). On its own, importing none of
 * the other browser modules, so a module that names a path at load time does not wait on their import cycle.
 */
export const PROFILE = join(HOME, "browser");
