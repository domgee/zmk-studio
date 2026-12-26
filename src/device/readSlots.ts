import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import {
  type FeatureId,
  ReadSlotsStatus,
  type Slot,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { UserError } from "../rpc/errors";
import { call_rpc } from "../rpc/logging";

const SLOTS_PER_REQUEST = 32;

// Read the slots of a feature that hold something, in as many requests as it takes. The source gives the connection for each one
export async function readSlots(
  source: () => RpcConnection,
  feature: FeatureId,
  slotCount: number,
  failure: string
): Promise<Slot[]> {
  const slots: Slot[] = [];

  for (let start = 0; start < slotCount; start += SLOTS_PER_REQUEST) {
    const count = Math.min(SLOTS_PER_REQUEST, slotCount - start);
    const resp = await call_rpc(source(), {
      settings: { readSlots: { feature, start, count } },
    });

    const read = resp.settings?.readSlots;
    if (read?.status !== ReadSlotsStatus.READ_OK) {
      throw new UserError(failure);
    }

    slots.push(...read.slots);
  }

  return slots;
}
