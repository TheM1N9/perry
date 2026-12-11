/**
 * "Reach Perry from anywhere": one more address for the paired Perry, for when neither the home network nor Tailscale gets
 * to him. It is a port on this phone itself, which the native side (modules/perry-anywhere) carries to him over iroh, so
 * everything that takes an address works over it. Nothing leaves the phone until something is asked there.
 *
 * Its key is this phone's own, made for one pairing and never used for another. A phone paired without it has no port.
 */
import { requireOptionalNativeModule } from "expo";

/** `secret`: this phone's iroh key. `perry`: his public one. `relays`: in place of iroh's public ones. */
export type Anywhere = { secret: string; perry: string; relays?: string[] };

type Native = {
  newKey(): Promise<{ secret: string; id: string }>;
  /** Opens the port, or finds it open, and gives it back. Also after the app was suspended, which can take it away. */
  start(secret: string, perry: string, relays: string[] | null): Promise<number>;
  /** Closes the port, and forgets the key the native side keeps to open it at the next start (AnywhereModule.swift). */
  stop(): Promise<void>;
  status(): Promise<{ path: "direct" | "relayed" | null; removed: boolean }>;
};

// Absent in a browser and in Expo Go.
const native = requireOptionalNativeModule<Native>("PerryAnywhere");
/** Where the port is now: the native side holds it, so nothing else on the phone answers there. */
let address: string | null = null;
let stopping: ReturnType<typeof setTimeout> | undefined;

export async function anywhereAddress(setup: Anywhere): Promise<string | null> {
  if (!native) return null;
  clearTimeout(stopping);
  try {
    address = `http://127.0.0.1:${await native.start(setup.secret, setup.perry, setup.relays ?? null)}`;
  } catch {
    address = null; // No port to be had: the other addresses are all there is.
  }
  return address;
}

export const isAnywhere = (url: string) => url === address;

/** Perry closed the connection because this phone was removed. Asked again, he says nothing at all. */
export const removedAnywhere = async () => native ? native.status().then((status) => status.removed, () => false) : false;

/** After a moment: a pairing that ends still has a last thing to say to Perry (push/push.tsx). */
export function forgetAnywhere() {
  if (!native) return;
  clearTimeout(stopping);
  stopping = setTimeout(() => { address = null; void native.stop().catch(() => {}); }, 3_000);
}
