import type {
  BehaviorBinding,
  Keymap,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { BehaviorMap } from "../device/useDeviceData";

const UNLOCK_DISPLAY_NAME = "Studio Unlock";

export type KeymapChange =
  | { layerId: number; keyPosition: number; binding: BehaviorBinding }
  | { removedLayerId: number };

// Tell whether a change takes away the only key that unlocks the keyboard
export function losesLastUnlockKey(
  keymap: Keymap,
  behaviors: BehaviorMap,
  change: KeymapChange
): boolean {
  const isUnlock = ({ behaviorId }: BehaviorBinding) =>
    behaviors[behaviorId]?.displayName === UNLOCK_DISPLAY_NAME;

  const isTakenAway = (layerId: number, keyPosition: number) =>
    "removedLayerId" in change
      ? change.removedLayerId === layerId
      : change.layerId === layerId && change.keyPosition === keyPosition;

  const unlockKeys = keymap.layers.flatMap(({ id, bindings }) =>
    bindings.flatMap((b, i) => (isUnlock(b) ? [isTakenAway(id, i)] : []))
  );
  const addsUnlockKey = "binding" in change && isUnlock(change.binding);

  return unlockKeys.length > 0 && unlockKeys.every(Boolean) && !addsUnlockKey;
}
