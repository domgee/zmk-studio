// Get the id the firmware gives a behavior, which is the CRC16 of its name (check_behavior_local_ids.py)
export function crc16Ansi(name: string): number {
  let crc = 0xffff;

  for (const byte of new TextEncoder().encode(name)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1;
    }
  }

  return crc;
}

export const KEY_PRESS_ID = crc16Ansi("key_press");
export const MOD_TAP_ID = crc16Ansi("mod_tap");
export const LAYER_TAP_ID = crc16Ansi("layer_tap");
export const MOMENTARY_LAYER_ID = crc16Ansi("momentary_layer");
// Its first parameter is the slot that holds the tap and the hold
export const KEY_ACTIONS_ID = crc16Ansi("key_actions");
