import type {
  Request,
  RequestResponse,
  RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import { ErrorConditions, MetaError } from "@zmkfirmware/zmk-studio-ts-client";
import type {
  BehaviorParameterValueDescription,
  GetBehaviorDetailsResponse,
} from "@zmkfirmware/zmk-studio-ts-client/behaviors";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import type {
  BehaviorBinding,
  Keymap,
  Layer,
  SaveChangesErrorCode,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  BackupReadStatus,
  ClearSlotResponse,
  FeatureId,
  type HoldTapOptions,
  Info,
  type KeyActions,
  type LedOptions,
  LedPreviewResponse,
  type LedPreviewRequest,
  type ReadSlotsRequest,
  type ReadSlotsResponse,
  ReadSlotsStatus,
  RestoreStatus,
  StorageState,
  type Slot,
  type Combo,
  WriteSlotResponse,
  type WriteSlotRequest,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { crc32 } from "../backup/crc32";
import {
  KEY_ACTIONS_ID,
  KEY_PRESS_ID,
  LAYER_TAP_ID,
  MOD_TAP_ID,
  MOMENTARY_LAYER_ID,
} from "../behaviors/behaviorIds";

export const PLAIN = 1;
export const UNLOCK = 2;
export const KEY_PRESS = KEY_PRESS_ID;
// A hold-tap of the keymap file, which can be neither a tap nor a hold
export const KEYMAP_FILE_HOLD_TAP = 7;

type FakeRequest = Omit<Request, "requestId">;

const LAYER_SLOTS = 8;
const KEY_COUNT = 5;
const KEYS_PER_ROW = 6;
// Keys of a keyboard with LEDs, enough for the ten digits
export const LED_KEY_COUNT = 12;
const COMBO_MAX_KEYS = 3;
const MAX_BEHAVIOR_ID = 0xffff;

const describeBehavior = (
  id: number,
  displayName: string
): GetBehaviorDetailsResponse => ({ id, displayName, metadata: [] });

const KEY_PARAMETER = {
  name: "Key",
  hidUsage: { keyboardMax: 0x97, consumerMax: 4095 },
};
const KEYBOARD_PAGE = 0x07;
const CONSUMER_PAGE = 0x0c;
const LEFT_CONTROL = 0xe0;
const RIGHT_GUI = 0xe7;

// Check a parameter like the firmware does, apart from the checks of the app
function isTakenParameter(
  values: BehaviorParameterValueDescription[],
  param: number
) {
  if (values.length === 0) {
    return param === 0;
  }

  return values.some(({ constant, range, hidUsage, layerId }) => {
    if (constant !== undefined) {
      return param === constant;
    }

    if (range) {
      return param >= range.min && param <= range.max;
    }

    if (hidUsage) {
      // The highest byte holds the modifiers
      const page = (param >>> 16) & 0xff;
      const id = param & 0xffff;
      if (page === KEYBOARD_PAGE) {
        // The modifiers lie above the highest key
        return (
          (id > 0 && id <= hidUsage.keyboardMax) ||
          (id >= LEFT_CONTROL && id <= RIGHT_GUI)
        );
      }

      return page === CONSUMER_PAGE && id <= hidUsage.consumerMax;
    }

    return layerId ? param < LAYER_SLOTS : param === 0;
  });
}

const LAYER_PARAMETER = { name: "Layer", layerId: {} };

// Add this to the behaviors of a keyboard to use it
export const LAYER_TAP: GetBehaviorDetailsResponse = {
  id: LAYER_TAP_ID,
  displayName: "Layer-Tap",
  metadata: [{ param1: [LAYER_PARAMETER], param2: [KEY_PARAMETER] }],
};

// Add this to the behaviors of a keyboard with LEDs to use it
export const BATTERY_PERCENTAGE: GetBehaviorDetailsResponse = {
  id: 8,
  displayName: "Battery Percentage",
  metadata: [
    {
      param1: [
        { name: "Left", constant: 0 },
        { name: "Right", constant: 1 },
      ],
      param2: [],
    },
  ],
};

const KEY_ACTIONS_SLOTS = 3;

// Add these to the behaviors of a keyboard with dual-function keys
export const DUAL_FUNCTION_BEHAVIORS: GetBehaviorDetailsResponse[] = [
  LAYER_TAP,
  {
    id: MOD_TAP_ID,
    displayName: "Mod-Tap",
    metadata: [{ param1: [KEY_PARAMETER], param2: [KEY_PARAMETER] }],
  },
  {
    id: MOMENTARY_LAYER_ID,
    displayName: "Momentary Layer",
    metadata: [{ param1: [LAYER_PARAMETER], param2: [] }],
  },
  {
    id: KEY_ACTIONS_ID,
    displayName: "Dual-function",
    metadata: [
      {
        param1: [{ name: "Slot", range: { min: 0, max: KEY_ACTIONS_SLOTS - 1 } }],
        param2: [],
      },
    ],
  },
  { id: KEYMAP_FILE_HOLD_TAP, displayName: "Magic", metadata: [] },
];

// Compare two messages field by field
function isSame(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") {
    return a === b;
  }

  const [left, right] = [a, b] as Record<string, unknown>[];
  return Object.keys({ ...left, ...right }).every((key) =>
    isSame(left[key], right[key])
  );
}

const slotKey = (feature: FeatureId, slot: number) => `${feature}:${slot}`;
const readSlotKey = (key: string) =>
  key.split(":").map(Number) as [FeatureId, number];

const plainKeys = (keyCount: number): BehaviorBinding[] =>
  Array.from({ length: keyCount }, () => ({
    behaviorId: PLAIN,
    param1: 0,
    param2: 0,
  }));

// Describe a firmware with combos, whose limits differ from those of the real keyboards
export const infoWithCombos = (slotCount: number) =>
  Info.fromPartial({
    features: [{ id: FeatureId.FEATURE_COMBOS, slotCount }],
    limits: {
      comboMaxKeys: COMBO_MAX_KEYS,
      comboWindowMinMs: 5,
      comboWindowMaxMs: 400,
      comboIdleMaxMs: 900,
    },
  });

// Describe a firmware with backup and restore, whose sizes differ from those of the real keyboards
export const infoWithBackup = () =>
  Info.fromPartial({
    features: [
      {
        id: FeatureId.FEATURE_KEYMAP,
        formatVersion: 1,
        slotCount: LAYER_SLOTS,
      },
      { id: FeatureId.FEATURE_COMBOS, formatVersion: 1, slotCount: 4 },
    ],
    limits: {
      comboMaxKeys: COMBO_MAX_KEYS,
      comboWindowMinMs: 5,
      comboWindowMaxMs: 400,
      comboIdleMaxMs: 900,
      layerCount: LAYER_SLOTS,
      recordChunkBytes: 40,
    },
    firmware: {
      buildId: "11111111.22222222.33333333",
      builtAt: 1700000000,
      variant: "studio",
      board: "testboard",
    },
  });

const HOLD_TAP_LIMITS = {
  keyActionsMax: 2,
  holdTapHoldMinMs: 10,
  holdTapHoldMaxMs: 1500,
  holdTapQuickTapMaxMs: 700,
  holdTapPriorIdleMaxMs: 800,
  holdTapFlowMaxMs: 240,
};

// Describe a firmware with dual-function keys, whose sizes differ from those of the real keyboards
export function infoWithDualFunction(): Info {
  const info = infoWithBackup();

  return Info.fromPartial({
    ...info,
    features: [
      ...info.features,
      {
        id: FeatureId.FEATURE_KEY_ACTIONS,
        formatVersion: 1,
        slotCount: KEY_ACTIONS_SLOTS,
      },
      { id: FeatureId.FEATURE_HOLD_TAP_GLOBAL, formatVersion: 1, slotCount: 1 },
      {
        id: FeatureId.FEATURE_HOLD_TAP_POSITIONS,
        formatVersion: 1,
        slotCount: KEY_COUNT,
      },
    ],
    limits: { ...info.limits, ...HOLD_TAP_LIMITS },
    keyActionRefusedBehaviors: [
      MOD_TAP_ID,
      LAYER_TAP_ID,
      KEY_ACTIONS_ID,
      KEYMAP_FILE_HOLD_TAP,
    ],
  });
}

const PALETTE_SIZE = 16;
const NO_COLOR = 255;
const DIGITS = 10;

// Describe a firmware with LED colours. Use it for a keyboard with LED_KEY_COUNT keys
export function infoWithLed(): Info {
  const info = infoWithDualFunction();

  return Info.fromPartial({
    ...info,
    features: [
      ...info.features.map((feature) =>
        feature.id === FeatureId.FEATURE_HOLD_TAP_POSITIONS
          ? { ...feature, slotCount: LED_KEY_COUNT }
          : feature
      ),
      {
        id: FeatureId.FEATURE_LED_COLORS,
        formatVersion: 1,
        slotCount: LAYER_SLOTS,
      },
      { id: FeatureId.FEATURE_LED_PALETTE, formatVersion: 1, slotCount: 1 },
      { id: FeatureId.FEATURE_LED_OPTIONS, formatVersion: 1, slotCount: 1 },
    ],
    limits: {
      ...info.limits,
      ledKeyCount: LED_KEY_COUNT,
      ledPaletteSize: PALETTE_SIZE,
      ledTimeoutMinS: 5,
      ledTimeoutMaxS: 3600,
    },
  });
}

// Sixteen different colours, which are not those of the real keyboards
const defaultPalette = (): number[] =>
  Array.from({ length: PALETTE_SIZE }, (_, i) => [i * 17, 0, 0]).flat();

export const defaultLedOptions = (): LedOptions => ({
  timeoutS: 30,
  digitPositions: [9, 0, 1, 2, 3, 4, 5, 6, 7, 8],
  tensColor: 10,
  onesColor: 6,
  bothColor: 4,
  backgroundColor: NO_COLOR,
});

const isPaletteIndex = (color: number) => color < PALETTE_SIZE;
const isColorOrNone = (color: number) =>
  isPaletteIndex(color) || color === NO_COLOR;

const USE_GLOBAL = 3;
const USE_GLOBAL_MS = 0xffff;

const isAllGlobal = (options: HoldTapOptions) =>
  options.mode === USE_GLOBAL &&
  options.chordalHold === USE_GLOBAL &&
  options.speculativeHold === USE_GLOBAL &&
  options.retroTapping === USE_GLOBAL &&
  options.holdMs === USE_GLOBAL_MS &&
  options.quickTapMs === USE_GLOBAL_MS &&
  options.priorIdleMs === USE_GLOBAL_MS;

const defaultOptions = (): HoldTapOptions => ({
  mode: 0,
  chordalHold: 0,
  speculativeHold: 0,
  retroTapping: 0,
  holdMs: 200,
  quickTapMs: 0,
  priorIdleMs: 0,
  flowMs: 0,
});

const ORDER_BYTES = 32;
const NO_LAYER = 0xff;

// Make a record of the fake. The app must not look into it, so it differs from the real ones
function encodeRecord(value: unknown): Uint8Array {
  const content = new TextEncoder().encode(JSON.stringify(value));
  const record = new Uint8Array(content.length + 4);
  record.set(content);
  new DataView(record.buffer).setUint32(content.length, crc32(content), true);
  return record;
}

const decodeRecord = (record: number[]) =>
  JSON.parse(new TextDecoder().decode(Uint8Array.from(record.slice(0, -4))));

function hasValidChecksum(record: number[]) {
  const bytes = Uint8Array.from(record);
  const end = bytes.length - 4;
  return (
    end > 0 &&
    new DataView(bytes.buffer).getUint32(end, true) ===
      crc32(bytes.slice(0, end))
  );
}

// Answer requests one at a time like the firmware does. Layers keep their content while they are removed
export class FakeKeyboard {
  // Close this controller to lose the connection
  notifications!: ReadableStreamDefaultController;
  readonly conn = {
    notification_readable: new ReadableStream({
      start: (c) => {
        this.notifications = c;
      },
    }),
  } as RpcConnection;
  readonly requests: FakeRequest[] = [];
  readonly behaviors = [
    describeBehavior(PLAIN, "Plain"),
    describeBehavior(UNLOCK, "Studio Unlock"),
    {
      ...describeBehavior(KEY_PRESS, "Key Press"),
      metadata: [
        {
          param1: [KEY_PARAMETER],
          param2: [],
        },
      ],
    },
  ];
  // Without the settings service the firmware behaves like stock ZMK
  info: Info | null = null;
  serial = Uint8Array.of(0xa1, 0xb2, 0xc3, 0xd4);
  locked = false;
  // Unsaved changes outside the slots, whose state follows from what they hold and what is stored
  private othersUnsaved = false;
  // The state at the boot or in the last notification
  private notifiedUnsaved = false;
  layoutCount = 1;
  activeLayout = 0;
  // Stock firmware does not see renamed layers when it is asked for unsaved changes
  private onlyNamesChanged = false;
  private queue: Promise<unknown> = Promise.resolve();
  private gates: [(req: FakeRequest) => boolean, Promise<void>][] = [];
  saveError: SaveChangesErrorCode | undefined;
  resetFails = false;
  // Called when a half gets the restart command
  onRestart: (half: number) => void = () => {};
  combos = new Map<number, Combo>();
  keyActions = new Map<number, KeyActions>();
  holdTapGlobal = defaultOptions();
  holdTapPositions = new Map<number, HoldTapOptions>();
  // One palette index or 255 for each key, by layer id
  ledColors = new Map<number, number[]>();
  // Red, green and blue of each colour
  ledPalette = defaultPalette();
  ledOptions = defaultLedOptions();
  // The layer the LEDs show for the app, which a lock ends. Set it before the app connects for one that an earlier app left
  previewLayer: number | undefined;
  previewStatus: LedPreviewResponse | undefined;
  // Outputs, taps and holds this firmware lacks, remembered per place since they were loaded
  private missingBindings = new Map<string, BehaviorBinding>();
  // The taps and holds whose record could not be read. Fill it through damageSlot
  private unreadableSlots = new Set<number>();
  // The slots changed since the last load or save
  private changedSlots = new Set<string>();
  // Set to refuse the next write, clear or read of slots
  writeStatus: WriteSlotResponse | undefined;
  clearStatus: ClearSlotResponse | undefined;
  readStatus: ReadSlotsStatus | undefined;
  // Set to damage the answers to the next reads of a record
  damagedReads = 0;
  // Set to end a restore with this status at one of its steps
  restoreStatus: Partial<Record<"begin" | "write" | "commit", RestoreStatus>> =
    {};
  // The records received so far, by feature and slot. Undefined without a restore
  private staged: Map<string, number[]> | undefined;
  // What storage holds
  private saved: ReturnType<FakeKeyboard["content"]> | undefined;
  order = [0, 1];
  // Set to pick the id of the next added layer, which is the lowest free one otherwise
  nextLayerId: number | undefined;
  readonly stored: Layer[];

  constructor(readonly keyCount = KEY_COUNT) {
    this.stored = Array.from({ length: LAYER_SLOTS }, (_, id) => ({
      id,
      name: `L${id}`,
      bindings: plainKeys(keyCount),
    }));
  }

  private keymap(): Keymap {
    return {
      layers: this.order.map((id) => this.layer(id)),
      availableLayers: LAYER_SLOTS - this.order.length,
      maxLayerNameLength: 20,
    };
  }

  private isMissing({ behaviorId }: BehaviorBinding) {
    return !this.behaviors.some((b) => b.id === behaviorId);
  }

  private layer(id: number): Layer {
    return structuredClone(this.stored[id]);
  }

  // Hold back the answers of matching requests, and of those behind them, until the returned function is called
  delay(matches: (req: FakeRequest) => boolean): () => void {
    let open!: () => void;
    this.gates.push([matches, new Promise((r) => (open = r))]);
    return open;
  }

  // Damage the record of a tap and hold before the keyboard starts
  damageSlot(slot: number) {
    this.keyActions.delete(slot);
    this.unreadableSlots.add(slot);
    this.info!.unreadableRecords++;
  }

  setLocked(locked: boolean) {
    this.locked = locked;
    if (locked) {
      this.previewLayer = undefined;
    }

    this.notifications.enqueue({ core: { lockStateChanged: locked ? 0 : 1 } });
  }

  get unsaved() {
    return this.othersUnsaved || this.hasUnsavedSlots();
  }

  set unsaved(unsaved: boolean) {
    this.othersUnsaved = unsaved;
  }

  private setUnsaved(unsaved: boolean, onlyNames = false) {
    this.onlyNamesChanged =
      onlyNames && (!this.unsaved || this.onlyNamesChanged);
    this.unsaved = unsaved;
    this.notifyUnsaved();
  }

  private notifyUnsaved() {
    // With the settings service the firmware tells only a new state
    if (this.info && this.unsaved === this.notifiedUnsaved) {
      return;
    }

    this.notifiedUnsaved = this.unsaved;
    this.notifications.enqueue({
      keymap: { unsavedChangesStatusChanged: this.unsaved },
    });
  }

  // Get what the keyboard holds in RAM
  private content() {
    return structuredClone({
      order: this.order,
      stored: this.stored,
      combos: this.combos,
      keyActions: this.keyActions,
      holdTapGlobal: this.holdTapGlobal,
      holdTapPositions: this.holdTapPositions,
      ledColors: this.ledColors,
      ledPalette: this.ledPalette,
      ledOptions: this.ledOptions,
    });
  }

  // Get what a save stores. It drops the unused taps and holds, which stay in RAM until the keyboard restarts
  private snapshot() {
    const content = this.content();
    return {
      ...content,
      keyActions: new Map(
        [...content.keyActions].filter(([slot]) =>
          this.isInUse(FeatureId.FEATURE_KEY_ACTIONS, slot)
        )
      ),
      ledColors: new Map(
        [...content.ledColors].filter(([slot]) =>
          this.isInUse(FeatureId.FEATURE_LED_COLORS, slot)
        )
      ),
    };
  }

  // Do what a boot does. The tests set up what storage holds
  private start() {
    this.saved = this.content();
    this.afterLoad();
    this.notifiedUnsaved = this.unsaved;
  }

  private markSaved() {
    this.saved = this.snapshot();
    this.changedSlots.clear();
    this.setUnsaved(false);
  }

  private afterLoad() {
    this.changedSlots.clear();
    this.missingBindings.clear();

    const remember = (place: string, binding: BehaviorBinding | undefined) => {
      if (binding && this.isMissing(binding)) {
        this.missingBindings.set(place, { ...binding });
      }
    };
    this.combos.forEach(({ binding }, slot) =>
      remember(`combo ${slot}`, binding)
    );
    this.keyActions.forEach(({ tap, hold }, slot) => {
      remember(`tap ${slot}`, tap);
      remember(`hold ${slot}`, hold);
    });
  }

  private hasRecord(feature: FeatureId, slot: number) {
    const saved = this.saved!;
    switch (feature) {
      case FeatureId.FEATURE_KEY_ACTIONS:
        return saved.keyActions.has(slot);
      case FeatureId.FEATURE_HOLD_TAP_GLOBAL:
        return !isSame(saved.holdTapGlobal, defaultOptions());
      case FeatureId.FEATURE_HOLD_TAP_POSITIONS:
        return saved.holdTapPositions.has(slot);
      case FeatureId.FEATURE_LED_COLORS:
        return saved.ledColors.has(slot);
      case FeatureId.FEATURE_LED_PALETTE:
        return !isSame(saved.ledPalette, defaultPalette());
      case FeatureId.FEATURE_LED_OPTIONS:
        return !isSame(saved.ledOptions, defaultLedOptions());
      default:
        return saved.combos.has(slot);
    }
  }

  // Tell whether a save stores the slot
  private isInUse(feature: FeatureId, slot: number) {
    switch (feature) {
      case FeatureId.FEATURE_KEY_ACTIONS:
        // An unreadable record can be the one that refers to a stored slot, so the keyboard keeps such slots
        return (
          this.keyActions.has(slot) &&
          (this.isReferenced(slot) ||
            (this.info!.unreadableRecords > 0 && this.hasRecord(feature, slot)))
        );
      case FeatureId.FEATURE_HOLD_TAP_GLOBAL:
        return !isSame(this.holdTapGlobal, defaultOptions());
      case FeatureId.FEATURE_HOLD_TAP_POSITIONS:
        return this.holdTapPositions.has(slot);
      case FeatureId.FEATURE_LED_COLORS:
        // A removed layer keeps its colours only until the keyboard restarts
        return (
          this.order.includes(slot) &&
          this.colorsOf(slot).some((color) => color !== NO_COLOR)
        );
      case FeatureId.FEATURE_LED_PALETTE:
        return !isSame(this.ledPalette, defaultPalette());
      case FeatureId.FEATURE_LED_OPTIONS:
        return !isSame(this.ledOptions, defaultLedOptions());
      default:
        return this.combos.has(slot);
    }
  }

  private colorsOf(layerId: number): number[] {
    return (
      this.ledColors.get(layerId) ??
      Array.from({ length: this.keyCount }, () => NO_COLOR)
    );
  }

  private isDirty(feature: FeatureId, slot: number) {
    return (
      this.changedSlots.has(slotKey(feature, slot)) ||
      (feature === FeatureId.FEATURE_KEY_ACTIONS &&
        this.keyActions.has(slot) &&
        this.isInUse(feature, slot) !== this.hasRecord(feature, slot))
    );
  }

  // A slot that was filled and emptied again has nothing to save or delete
  private hasUnsavedSlots() {
    if (!this.saved) {
      return false;
    }

    const actions = [
      ...this.keyActions.keys(),
      ...this.saved.keyActions.keys(),
    ];
    const slots = [
      ...[...this.changedSlots].map(readSlotKey),
      ...actions.map((slot) => [FeatureId.FEATURE_KEY_ACTIONS, slot] as const),
    ];
    return slots.some(
      ([feature, slot]) =>
        this.isDirty(feature, slot) &&
        (this.isInUse(feature, slot) || this.hasRecord(feature, slot))
    );
  }

  private isReferenced(slot: number) {
    return [
      ...this.order.flatMap((id) => this.stored[id].bindings),
      ...[...this.combos.values()].map((c) => c.binding),
    ].some((b) => b?.behaviorId === KEY_ACTIONS_ID && b.param1 === slot);
  }

  private returnToSaved() {
    const { stored, ...rest } = structuredClone(this.saved!);
    this.stored.splice(0, this.stored.length, ...stored);
    Object.assign(this, rest);
    this.afterLoad();
  }

  private checkBinding(
    place: string,
    binding: BehaviorBinding,
    refused: number[] = []
  ): WriteSlotResponse {
    const { behaviorId } = binding;
    if (behaviorId < 0 || behaviorId > MAX_BEHAVIOR_ID) {
      return WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR;
    }

    const behavior = this.behaviors.find((b) => b.id === behaviorId);
    if (!behavior) {
      return isSame(binding, this.missingBindings.get(place))
        ? WriteSlotResponse.WRITE_OK
        : WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR;
    }

    if (refused.includes(behaviorId)) {
      return WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR;
    }

    const { param1, param2 } = binding;
    const sets =
      behavior.metadata.length > 0
        ? behavior.metadata
        : [{ param1: [], param2: [] }];
    return sets.some(
      (set) =>
        isTakenParameter(set.param1, param1) &&
        isTakenParameter(set.param2, param2)
    )
      ? WriteSlotResponse.WRITE_OK
      : WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS;
  }

  // Get the slot count of a feature that can be read and written by slot
  private slotCountOf(feature: FeatureId) {
    return feature === FeatureId.FEATURE_KEYMAP
      ? undefined
      : this.info!.features.find((f) => f.id === feature)?.slotCount;
  }

  private readSlots({
    feature,
    start,
    count,
  }: ReadSlotsRequest): ReadSlotsResponse {
    const slotCount = this.slotCountOf(feature);
    if (slotCount === undefined) {
      return { status: ReadSlotsStatus.READ_ERR_INVALID_FEATURE, slots: [] };
    }

    if (start + count > slotCount) {
      return { status: ReadSlotsStatus.READ_ERR_INVALID_RANGE, slots: [] };
    }

    const slots = this.filledSlots(feature).filter(
      ({ slot }) => slot >= start && slot < start + count
    );
    return { status: ReadSlotsStatus.READ_OK, slots: structuredClone(slots) };
  }

  private filledSlots(feature: FeatureId): Slot[] {
    switch (feature) {
      case FeatureId.FEATURE_KEY_ACTIONS:
        return [...this.keyActions].map(([slot, keyActions]) => ({
          slot,
          keyActions,
        }));
      case FeatureId.FEATURE_HOLD_TAP_GLOBAL:
        return [{ slot: 0, holdTapOptions: this.holdTapGlobal }];
      case FeatureId.FEATURE_HOLD_TAP_POSITIONS:
        return [...this.holdTapPositions].map(([slot, holdTapOptions]) => ({
          slot,
          holdTapOptions,
        }));
      case FeatureId.FEATURE_LED_COLORS:
        // Every layer in use has colours to read, also when they are all empty
        return this.order.map((slot) => ({
          slot,
          ledLayerColors: { colors: Uint8Array.from(this.colorsOf(slot)) },
        }));
      case FeatureId.FEATURE_LED_PALETTE:
        return [
          { slot: 0, ledPalette: { rgb: Uint8Array.from(this.ledPalette) } },
        ];
      case FeatureId.FEATURE_LED_OPTIONS:
        return [{ slot: 0, ledOptions: this.ledOptions }];
      default:
        return [...this.combos].map(([slot, combo]) => ({ slot, combo }));
    }
  }

  private checkOptions(
    options: HoldTapOptions,
    isPosition: boolean
  ): WriteSlotResponse {
    const { holdTapHoldMinMs, ...max } = this.info!.limits!;
    const choices = [0, 1, ...(isPosition ? [USE_GLOBAL] : [])];
    const switches = [
      options.chordalHold,
      options.speculativeHold,
      options.retroTapping,
    ];
    if (
      ![...choices, 2].includes(options.mode) ||
      !switches.every((s) => choices.includes(s))
    ) {
      return WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS;
    }

    const isInRange = (value: number, low: number, high: number) =>
      (isPosition && value === USE_GLOBAL_MS) || (value >= low && value <= high);
    return isInRange(options.holdMs, holdTapHoldMinMs, max.holdTapHoldMaxMs) &&
      isInRange(options.quickTapMs, 0, max.holdTapQuickTapMaxMs) &&
      isInRange(options.priorIdleMs, 0, max.holdTapPriorIdleMaxMs) &&
      (isPosition || isInRange(options.flowMs, 0, max.holdTapFlowMaxMs))
      ? WriteSlotResponse.WRITE_OK
      : WriteSlotResponse.WRITE_ERR_INVALID_TIMING;
  }

  private checkColors(layerId: number, colors: number[]): WriteSlotResponse {
    if (colors.length !== this.info!.limits!.ledKeyCount) {
      return WriteSlotResponse.WRITE_ERR_INVALID_KEYS;
    }

    if (!colors.every(isColorOrNone)) {
      return WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS;
    }

    return this.order.includes(layerId)
      ? WriteSlotResponse.WRITE_OK
      : WriteSlotResponse.WRITE_ERR_INVALID_LAYERS;
  }

  private checkPalette(palette: number[]): WriteSlotResponse {
    return palette.length === 3 * PALETTE_SIZE
      ? WriteSlotResponse.WRITE_OK
      : WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS;
  }

  private checkLedOptions({
    timeoutS,
    digitPositions,
    tensColor,
    onesColor,
    bothColor,
    backgroundColor,
  }: LedOptions): WriteSlotResponse {
    const { ledTimeoutMinS, ledTimeoutMaxS } = this.info!.limits!;
    if (
      timeoutS !== 0 &&
      (timeoutS < ledTimeoutMinS || timeoutS > ledTimeoutMaxS)
    ) {
      return WriteSlotResponse.WRITE_ERR_INVALID_TIMING;
    }

    if (
      digitPositions.length !== DIGITS ||
      new Set(digitPositions).size !== DIGITS ||
      digitPositions.some((position) => position >= this.keyCount)
    ) {
      return WriteSlotResponse.WRITE_ERR_INVALID_KEYS;
    }

    return [tensColor, onesColor, bothColor].every(isPaletteIndex) &&
      isColorOrNone(backgroundColor)
      ? WriteSlotResponse.WRITE_OK
      : WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS;
  }

  private checkCombo(
    { keyPositions, binding, layerMask, windowMs, idleMs }: Combo,
    checkOutput: (output: BehaviorBinding) => WriteSlotResponse
  ): WriteSlotResponse {
    const { comboMaxKeys, comboWindowMinMs, comboWindowMaxMs, comboIdleMaxMs } =
      this.info!.limits!;
    if (
      keyPositions.length < 2 ||
      keyPositions.length > comboMaxKeys ||
      keyPositions.some((position) => position >= this.keyCount) ||
      new Set(keyPositions).size < keyPositions.length
    ) {
      return WriteSlotResponse.WRITE_ERR_INVALID_KEYS;
    }

    const status = checkOutput(
      binding ?? { behaviorId: 0, param1: 0, param2: 0 }
    );
    if (status !== WriteSlotResponse.WRITE_OK) {
      return status;
    }

    if (layerMask >>> LAYER_SLOTS !== 0) {
      return WriteSlotResponse.WRITE_ERR_INVALID_LAYERS;
    }

    return windowMs >= comboWindowMinMs &&
      windowMs <= comboWindowMaxMs &&
      idleMs <= comboIdleMaxMs
      ? WriteSlotResponse.WRITE_OK
      : WriteSlotResponse.WRITE_ERR_INVALID_TIMING;
  }

  // Get what a slot holds
  private slotContent(feature: FeatureId, slot: number) {
    switch (feature) {
      case FeatureId.FEATURE_KEY_ACTIONS:
        return this.keyActions.get(slot);
      case FeatureId.FEATURE_HOLD_TAP_GLOBAL:
        return this.holdTapGlobal;
      case FeatureId.FEATURE_HOLD_TAP_POSITIONS:
        return this.holdTapPositions.get(slot);
      case FeatureId.FEATURE_LED_COLORS:
        return this.colorsOf(slot);
      case FeatureId.FEATURE_LED_PALETTE:
        return this.ledPalette;
      case FeatureId.FEATURE_LED_OPTIONS:
        return this.ledOptions;
      default:
        return this.combos.get(slot);
    }
  }

  // Change a slot. An equal content is no change
  private changeSlot(feature: FeatureId, slot: number, change: () => void) {
    const old = structuredClone(this.slotContent(feature, slot));
    change();
    if (!isSame(old, this.slotContent(feature, slot))) {
      this.changedSlots.add(slotKey(feature, slot));
    }
  }

  // Check a write like the firmware does, and carry it out when it is fine
  private writeSlot(request: WriteSlotRequest): WriteSlotResponse {
    const {
      feature,
      slot,
      combo,
      keyActions,
      holdTapOptions,
      ledLayerColors,
      ledPalette,
      ledOptions,
    } = structuredClone(request);
    const slotCount = this.slotCountOf(feature);
    if (slotCount === undefined) {
      return WriteSlotResponse.WRITE_ERR_INVALID_FEATURE;
    }

    const record = {
      [FeatureId.FEATURE_COMBOS]: combo,
      [FeatureId.FEATURE_KEY_ACTIONS]: keyActions,
      [FeatureId.FEATURE_HOLD_TAP_GLOBAL]: holdTapOptions,
      [FeatureId.FEATURE_HOLD_TAP_POSITIONS]: holdTapOptions,
      [FeatureId.FEATURE_LED_COLORS]: ledLayerColors,
      [FeatureId.FEATURE_LED_PALETTE]: ledPalette,
      [FeatureId.FEATURE_LED_OPTIONS]: ledOptions,
    }[feature as number];
    if (!record) {
      return WriteSlotResponse.WRITE_ERR_GENERIC;
    }

    if (slot >= slotCount) {
      return WriteSlotResponse.WRITE_ERR_INVALID_SLOT;
    }

    switch (feature) {
      case FeatureId.FEATURE_KEY_ACTIONS: {
        if (!keyActions?.tap || !keyActions.hold) {
          return WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS;
        }

        const { tap, hold } = keyActions;
        const refused = this.info!.keyActionRefusedBehaviors;
        const status =
          this.checkBinding(`tap ${slot}`, tap, refused) ||
          this.checkBinding(`hold ${slot}`, hold, refused);
        if (status !== WriteSlotResponse.WRITE_OK) {
          return status;
        }

        // A save would replace the record, so the keyboard refuses the write
        if (this.unreadableSlots.has(slot)) {
          return WriteSlotResponse.WRITE_ERR_GENERIC;
        }

        this.changeSlot(feature, slot, () =>
          this.keyActions.set(slot, keyActions)
        );

        return status;
      }

      case FeatureId.FEATURE_HOLD_TAP_GLOBAL:
      case FeatureId.FEATURE_HOLD_TAP_POSITIONS: {
        const isPosition = feature === FeatureId.FEATURE_HOLD_TAP_POSITIONS;
        const status = this.checkOptions(holdTapOptions!, isPosition);
        if (status === WriteSlotResponse.WRITE_OK) {
          this.changeSlot(feature, slot, () => {
            if (!isPosition) {
              this.holdTapGlobal = holdTapOptions!;
            } else if (isAllGlobal(holdTapOptions!)) {
              this.holdTapPositions.delete(slot);
            } else {
              // A key position has no flow term
              this.holdTapPositions.set(slot, {
                ...holdTapOptions!,
                flowMs: 0,
              });
            }
          });
        }

        return status;
      }

      case FeatureId.FEATURE_LED_COLORS: {
        const colors = [...ledLayerColors!.colors];
        const status = this.checkColors(slot, colors);
        if (status === WriteSlotResponse.WRITE_OK) {
          this.changeSlot(feature, slot, () =>
            this.ledColors.set(slot, colors)
          );
        }

        return status;
      }

      case FeatureId.FEATURE_LED_PALETTE: {
        const palette = [...ledPalette!.rgb];
        const status = this.checkPalette(palette);
        if (status === WriteSlotResponse.WRITE_OK) {
          this.changeSlot(feature, slot, () => (this.ledPalette = palette));
        }

        return status;
      }

      case FeatureId.FEATURE_LED_OPTIONS: {
        const status = this.checkLedOptions(ledOptions!);
        if (status === WriteSlotResponse.WRITE_OK) {
          this.changeSlot(feature, slot, () => (this.ledOptions = ledOptions!));
        }

        return status;
      }

      default: {
        const status = this.checkCombo(combo!, (output) =>
          this.checkBinding(`combo ${slot}`, output)
        );
        if (status === WriteSlotResponse.WRITE_OK) {
          this.changeSlot(feature, slot, () => this.combos.set(slot, combo!));
        }

        return status;
      }
    }
  }

  private clearSlot(feature: FeatureId, slot: number): ClearSlotResponse {
    const slotCount = this.slotCountOf(feature);
    if (slotCount === undefined) {
      return ClearSlotResponse.CLEAR_ERR_INVALID_FEATURE;
    }

    if (slot >= slotCount) {
      return ClearSlotResponse.CLEAR_ERR_INVALID_SLOT;
    }

    this.changeSlot(feature, slot, () => {
      switch (feature) {
        case FeatureId.FEATURE_KEY_ACTIONS:
          this.keyActions.delete(slot);
          break;
        case FeatureId.FEATURE_HOLD_TAP_GLOBAL:
          this.holdTapGlobal = defaultOptions();
          break;
        case FeatureId.FEATURE_HOLD_TAP_POSITIONS:
          this.holdTapPositions.delete(slot);
          break;
        case FeatureId.FEATURE_LED_COLORS:
          this.ledColors.delete(slot);
          break;
        case FeatureId.FEATURE_LED_PALETTE:
          this.ledPalette = defaultPalette();
          break;
        case FeatureId.FEATURE_LED_OPTIONS:
          this.ledOptions = defaultLedOptions();
          break;
        default:
          this.combos.delete(slot);
      }
    });

    return ClearSlotResponse.CLEAR_OK;
  }

  private encodeSlot(feature: FeatureId, slot: number): Uint8Array {
    if (feature === FeatureId.FEATURE_KEYMAP) {
      return this.order.includes(slot)
        ? encodeRecord(this.stored[slot])
        : new Uint8Array();
    }

    const {
      combos,
      keyActions,
      holdTapPositions,
      holdTapGlobal,
      ledColors,
      ledPalette,
      ledOptions,
    } = this.snapshot();
    const record = {
      [FeatureId.FEATURE_COMBOS]: combos.get(slot),
      [FeatureId.FEATURE_KEY_ACTIONS]: keyActions.get(slot),
      [FeatureId.FEATURE_HOLD_TAP_GLOBAL]: this.isInUse(feature, slot)
        ? holdTapGlobal
        : undefined,
      [FeatureId.FEATURE_HOLD_TAP_POSITIONS]: holdTapPositions.get(slot),
      [FeatureId.FEATURE_LED_COLORS]: ledColors.get(slot),
      [FeatureId.FEATURE_LED_PALETTE]: this.isInUse(feature, slot)
        ? ledPalette
        : undefined,
      [FeatureId.FEATURE_LED_OPTIONS]: this.isInUse(feature, slot)
        ? ledOptions
        : undefined,
    }[feature as number];

    return record ? encodeRecord(record) : new Uint8Array();
  }

  private backupRead(feature: FeatureId, slot: number, offset: number) {
    this.staged = undefined;

    const { features, limits } = this.info!;
    const slotCount = features.find((f) => f.id === feature)?.slotCount;
    if (slotCount === undefined || slot >= slotCount) {
      return {
        status:
          slotCount === undefined
            ? BackupReadStatus.BACKUP_READ_ERR_INVALID_FEATURE
            : BackupReadStatus.BACKUP_READ_ERR_INVALID_SLOT,
        totalSize: 0,
        data: new Uint8Array(),
      };
    }

    const record = this.encodeSlot(feature, slot);
    if (offset > record.length) {
      return {
        status: BackupReadStatus.BACKUP_READ_ERR_INVALID_OFFSET,
        totalSize: 0,
        data: new Uint8Array(),
      };
    }

    const data = record.slice(offset, offset + limits!.recordChunkBytes);
    if (this.damagedReads > 0 && data.length > 0) {
      this.damagedReads--;
      data[0] ^= 1;
    }

    return {
      status: BackupReadStatus.BACKUP_READ_OK,
      totalSize: record.length,
      data,
    };
  }

  private restoreWrite(
    feature: FeatureId,
    slot: number,
    offset: number,
    data: Uint8Array
  ): RestoreStatus {
    if (!this.staged) {
      return RestoreStatus.RESTORE_ERR_NO_SESSION;
    }

    const slotCount = this.info!.features.find(
      (f) => f.id === feature
    )?.slotCount;
    if (slotCount === undefined || slot >= slotCount) {
      this.staged = undefined;
      return slotCount === undefined
        ? RestoreStatus.RESTORE_ERR_INVALID_FEATURE
        : RestoreStatus.RESTORE_ERR_INVALID_SLOT;
    }

    const key = slotKey(feature, slot);
    const record = this.staged.get(key) ?? [];
    const isMisfit =
      data.length === 0 ||
      offset !== record.length ||
      data.length > this.info!.limits!.recordChunkBytes;
    const status =
      this.restoreStatus.write ??
      (isMisfit
        ? RestoreStatus.RESTORE_ERR_INVALID_OFFSET
        : RestoreStatus.RESTORE_OK);

    if (status === RestoreStatus.RESTORE_OK) {
      this.staged.set(key, [...record, ...data]);
    } else {
      this.staged = undefined;
    }

    return status;
  }

  private loadStaged(staged: Map<string, number[]>, layerOrder: Uint8Array) {
    this.order = [...layerOrder].filter((id) => id !== NO_LAYER);
    this.stored.forEach((layer) =>
      Object.assign(layer, {
        name: `L${layer.id}`,
        bindings: plainKeys(this.keyCount),
      })
    );
    this.combos.clear();
    this.keyActions.clear();
    this.holdTapPositions.clear();
    this.holdTapGlobal = defaultOptions();
    this.ledColors.clear();
    this.ledPalette = defaultPalette();
    this.ledOptions = defaultLedOptions();

    for (const [key, record] of staged) {
      const [feature, slot] = readSlotKey(key);
      const value = decodeRecord(record);

      switch (feature) {
        case FeatureId.FEATURE_KEYMAP:
          this.stored[slot] = value;
          break;
        case FeatureId.FEATURE_KEY_ACTIONS:
          this.keyActions.set(slot, value);
          break;
        case FeatureId.FEATURE_HOLD_TAP_GLOBAL:
          this.holdTapGlobal = value;
          break;
        case FeatureId.FEATURE_HOLD_TAP_POSITIONS:
          this.holdTapPositions.set(slot, value);
          break;
        case FeatureId.FEATURE_LED_COLORS:
          // Leave out the keys this keyboard lacks, and give the ones it has more no colour
          this.ledColors.set(
            slot,
            Array.from(
              { length: this.keyCount },
              (_, i) => value[i] ?? NO_COLOR
            )
          );
          break;
        case FeatureId.FEATURE_LED_PALETTE:
          this.ledPalette = value;
          break;
        case FeatureId.FEATURE_LED_OPTIONS:
          this.ledOptions = value;
          break;
        default:
          this.combos.set(slot, value);
      }
    }

    this.afterLoad();
  }

  // Hold a received record to the ranges of a write, except for a behavior this firmware lacks
  private isRecordValid(key: string, record: number[]) {
    if (!hasValidChecksum(record)) {
      return false;
    }

    const [feature] = readSlotKey(key);
    const value = decodeRecord(record);
    switch (feature) {
      case FeatureId.FEATURE_KEYMAP:
        return true;
      case FeatureId.FEATURE_KEY_ACTIONS: {
        const refused = this.info!.keyActionRefusedBehaviors;
        return [value.tap, value.hold].every(
          (a) => this.isMissing(a) || !refused.includes(a.behaviorId)
        );
      }

      case FeatureId.FEATURE_HOLD_TAP_GLOBAL:
      case FeatureId.FEATURE_HOLD_TAP_POSITIONS:
        return (
          this.checkOptions(
            value,
            feature === FeatureId.FEATURE_HOLD_TAP_POSITIONS
          ) === WriteSlotResponse.WRITE_OK
        );
      case FeatureId.FEATURE_LED_COLORS:
        // A record can come from a keymap with another number of keys
        return value.every(isColorOrNone);
      case FeatureId.FEATURE_LED_PALETTE:
        return this.checkPalette(value) === WriteSlotResponse.WRITE_OK;
      case FeatureId.FEATURE_LED_OPTIONS:
        return this.checkLedOptions(value) === WriteSlotResponse.WRITE_OK;
      default:
        return (
          this.checkCombo(value, () => WriteSlotResponse.WRITE_OK) ===
          WriteSlotResponse.WRITE_OK
        );
    }
  }

  // Get the first received record that is not valid, by feature and slot
  private findInvalidRecord(staged: Map<string, number[]>) {
    return [...staged]
      .filter(([key, record]) => !this.isRecordValid(key, record))
      .map(([key]) => readSlotKey(key))
      .sort(([f1, s1], [f2, s2]) => f1 - f2 || s1 - s2)[0];
  }

  private restoreCommit(layerOrder: Uint8Array) {
    const forced = this.restoreStatus.commit;
    const invalid =
      this.staged && forced === undefined
        ? this.findInvalidRecord(this.staged)
        : undefined;
    if (invalid) {
      this.staged = undefined;
      const [feature, slot] = invalid;
      return {
        status: RestoreStatus.RESTORE_ERR_INVALID_RECORD,
        feature,
        slot,
      };
    }

    return { status: this.finishRestore(layerOrder), feature: 1, slot: 3 };
  }

  private finishRestore(layerOrder: Uint8Array): RestoreStatus {
    const { staged } = this;
    this.staged = undefined;
    if (!staged) {
      return RestoreStatus.RESTORE_ERR_NO_SESSION;
    }

    const status = this.restoreStatus.commit ?? RestoreStatus.RESTORE_OK;

    switch (status) {
      case RestoreStatus.RESTORE_OK:
        this.loadStaged(staged, layerOrder);
        this.markSaved();
        break;
      case RestoreStatus.RESTORE_ERR_NOT_SAVED:
        this.loadStaged(staged, layerOrder);
        this.setUnsaved(true);
        break;
      case RestoreStatus.RESTORE_ERR_SAVE_UNKNOWN:
        this.loadStaged(staged, layerOrder);
        this.info!.storageState = StorageState.STORAGE_CORRUPT;
        this.setUnsaved(true);
        break;
      case RestoreStatus.RESTORE_ERR_SAVE_FAILED:
      case RestoreStatus.RESTORE_ERR_NO_SPACE:
        this.returnToSaved();
        this.setUnsaved(false);
        break;
    }

    return status;
  }

  private showPreview({ active, layerId }: LedPreviewRequest) {
    if (active && !this.order.includes(layerId)) {
      return LedPreviewResponse.LED_PREVIEW_ERR_INVALID_LAYER;
    }

    this.previewLayer = active ? layerId : undefined;
    return LedPreviewResponse.LED_PREVIEW_OK;
  }

  call = (_conn: RpcConnection, req: FakeRequest): Promise<RequestResponse> => {
    const result = this.queue.then(() => this.handle(req));
    this.queue = result.catch(() => {});
    return result;
  };

  private async handle(req: FakeRequest): Promise<RequestResponse> {
    await this.gates.find(([matches]) => matches(req))?.[1];
    this.requests.push(structuredClone(req));

    if (!this.saved) {
      this.start();
    } else if (!this.unsaved) {
      this.saved = this.snapshot();
    }

    const { behaviors, core, keymap, settings } = req;
    const answer = (resp: Partial<RequestResponse>) => ({
      requestId: 0,
      ...resp,
    });

    const isSecured =
      keymap ||
      behaviors ||
      core?.resetSettings ||
      (settings && !settings.getInfo);
    if (this.locked && isSecured) {
      throw new MetaError(ErrorConditions.UNLOCK_REQUIRED);
    }

    if (core?.resetSettings || keymap?.saveChanges || keymap?.discardChanges) {
      this.staged = undefined;
    }

    if (core?.resetSettings) {
      if (!this.resetFails) {
        this.saved = this.snapshot();
        this.changedSlots.clear();
        this.unsaved = false;

        // Stock firmware does not tell that a reset cleared the changes
        if (this.info) {
          this.notifyUnsaved();
        }
      }

      return answer({ core: { resetSettings: !this.resetFails } });
    }

    if (core?.getDeviceInfo) {
      return answer({
        core: {
          getDeviceInfo: { name: "Keyboard", serialNumber: this.serial },
        },
      });
    }

    if (core?.getLockState) {
      return answer({
        core: {
          getLockState: this.locked
            ? LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED
            : LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED,
        },
      });
    }

    if (settings) {
      if (!this.info) {
        throw new MetaError(ErrorConditions.RPC_NOT_FOUND);
      }

      if (settings.restart) {
        this.onRestart(settings.restart.half);
        return answer({ settings: { restart: 0 } });
      }

      if (settings.backupRead) {
        const { feature, slot, offset } = settings.backupRead;
        return answer({
          settings: { backupRead: this.backupRead(feature, slot, offset) },
        });
      }

      if (settings.backupReadOrder) {
        const layerOrder = new Uint8Array(ORDER_BYTES).fill(NO_LAYER);
        layerOrder.set(this.order);
        return answer({ settings: { backupReadOrder: { layerOrder } } });
      }

      if (settings.restoreBegin) {
        const status = this.restoreStatus.begin ?? RestoreStatus.RESTORE_OK;
        this.staged =
          status === RestoreStatus.RESTORE_OK ? new Map() : undefined;
        return answer({ settings: { restoreBegin: status } });
      }

      if (settings.restoreWrite) {
        const { feature, slot, offset, data } = settings.restoreWrite;
        return answer({
          settings: {
            restoreWrite: this.restoreWrite(feature, slot, offset, data),
          },
        });
      }

      if (settings.restoreCommit) {
        const { layerOrder } = settings.restoreCommit;
        return answer({
          settings: { restoreCommit: this.restoreCommit(layerOrder) },
        });
      }

      if (settings.ledPreview) {
        const status =
          this.previewStatus ?? this.showPreview(settings.ledPreview);
        this.previewStatus = undefined;
        return answer({ settings: { ledPreview: status } });
      }

      if (settings.readSlots) {
        const { readStatus } = this;
        this.readStatus = undefined;

        return answer({
          settings: {
            readSlots: readStatus
              ? { status: readStatus, slots: [] }
              : this.readSlots(settings.readSlots),
          },
        });
      }

      if (settings.writeSlot) {
        const status = this.writeStatus ?? this.writeSlot(settings.writeSlot);
        this.writeStatus = undefined;

        if (status === WriteSlotResponse.WRITE_OK) {
          this.notifyUnsaved();
        }

        return answer({ settings: { writeSlot: status } });
      }

      if (settings.clearSlot) {
        const { feature, slot } = settings.clearSlot;
        const status = this.clearStatus ?? this.clearSlot(feature, slot);
        this.clearStatus = undefined;

        if (status === ClearSlotResponse.CLEAR_OK) {
          this.notifyUnsaved();
        }

        return answer({ settings: { clearSlot: status } });
      }

      return answer({
        settings: { getInfo: { ...this.info, unsaved: this.unsaved } },
      });
    }

    if (behaviors?.listAllBehaviors) {
      return answer({
        behaviors: {
          listAllBehaviors: { behaviors: this.behaviors.map((b) => b.id) },
        },
      });
    }

    if (behaviors?.getBehaviorDetails) {
      const { behaviorId } = behaviors.getBehaviorDetails;
      return answer({
        behaviors: {
          getBehaviorDetails: this.behaviors.find((b) => b.id === behaviorId),
        },
      });
    }

    if (keymap?.getKeymap) {
      return answer({ keymap: { getKeymap: this.keymap() } });
    }

    if (keymap?.getPhysicalLayouts) {
      const keys = Array.from({ length: this.keyCount }, (_, i) => ({
        width: 100,
        height: 100,
        x: (i % KEYS_PER_ROW) * 100,
        y: Math.floor(i / KEYS_PER_ROW) * 100,
        r: 0,
        rx: 0,
        ry: 0,
      }));

      return answer({
        keymap: {
          getPhysicalLayouts: {
            activeLayoutIndex: this.activeLayout,
            layouts: Array.from({ length: this.layoutCount }, (_, i) => ({
              name: `Layout ${i}`,
              keys,
            })),
          },
        },
      });
    }

    if (keymap?.checkUnsavedChanges) {
      return answer({
        keymap: {
          checkUnsavedChanges:
            this.hasUnsavedSlots() ||
            (this.othersUnsaved && !this.onlyNamesChanged),
        },
      });
    }

    if (keymap?.saveChanges) {
      const { saveError } = this;
      if (saveError === undefined) {
        this.markSaved();
      }

      return answer({
        keymap: {
          saveChanges: saveError === undefined ? { ok: true } : { err: saveError },
        },
      });
    }

    if (keymap?.discardChanges) {
      this.returnToSaved();
      this.setUnsaved(false);
      return answer({ keymap: { discardChanges: true } });
    }

    if (keymap?.setLayerBinding) {
      const { layerId, keyPosition, binding } = keymap.setLayerBinding;
      this.stored[layerId].bindings[keyPosition] = binding!;
      this.setUnsaved(true);
      return answer({ keymap: { setLayerBinding: 0 } });
    }

    if (keymap?.setLayerProps) {
      const { layerId, name } = keymap.setLayerProps;

      // Stock firmware answers OK to an empty name and keeps the old one
      if (name !== "" || this.info) {
        this.stored[layerId].name = name;
      }

      this.setUnsaved(true, true);
      return answer({ keymap: { setLayerProps: 0 } });
    }

    if (keymap?.setActivePhysicalLayout !== undefined) {
      this.activeLayout = keymap.setActivePhysicalLayout;
      this.setUnsaved(true);
      return answer({
        keymap: { setActivePhysicalLayout: { ok: this.keymap() } },
      });
    }

    if (keymap?.addLayer) {
      const free = this.stored.findIndex((l) => !this.order.includes(l.id));
      const id = this.nextLayerId ?? free;
      this.nextLayerId = undefined;
      this.order.push(id);
      this.combos.forEach((c) => (c.layerMask &= ~(1 << id)));
      this.changeSlot(FeatureId.FEATURE_LED_COLORS, id, () =>
        this.ledColors.delete(id)
      );
      this.setUnsaved(true);

      return answer({
        keymap: {
          addLayer: {
            ok: { index: this.order.length - 1, layer: this.layer(id) },
          },
        },
      });
    }

    if (keymap?.removeLayer) {
      this.order.splice(keymap.removeLayer.layerIndex, 1);
      this.setUnsaved(true);
      return answer({ keymap: { removeLayer: { ok: {} } } });
    }

    if (keymap?.moveLayer) {
      const { startIndex, destIndex } = keymap.moveLayer;
      this.order.splice(destIndex, 0, ...this.order.splice(startIndex, 1));
      this.setUnsaved(true);
      return answer({ keymap: { moveLayer: { ok: this.keymap() } } });
    }

    if (keymap?.restoreLayer) {
      const { layerId, atIndex } = keymap.restoreLayer;
      this.order.splice(atIndex, 0, layerId);
      this.setUnsaved(true);
      return answer({ keymap: { restoreLayer: { ok: this.layer(layerId) } } });
    }

    throw new Error(`Unexpected request ${JSON.stringify(req)}`);
  }

  // Get the layers the app asked to show on the LEDs. Undefined ends the preview
  previews() {
    return this.requests.flatMap(({ settings }) =>
      settings?.ledPreview
        ? [settings.ledPreview.active ? settings.ledPreview.layerId : undefined]
        : []
    );
  }

  // Get the requests that change a combo, a tap and hold or an option
  slotEdits() {
    return this.requests.flatMap(({ settings }) =>
      settings?.writeSlot || settings?.clearSlot ? settings : []
    );
  }

  comboEdits() {
    return this.slotEdits().filter(
      ({ writeSlot, clearSlot }) =>
        (writeSlot ?? clearSlot)?.feature === FeatureId.FEATURE_COMBOS
    );
  }

  // Get the requests that change the keymap
  edits() {
    return this.requests.flatMap(({ keymap }) =>
      keymap?.addLayer ||
      keymap?.removeLayer ||
      keymap?.moveLayer ||
      keymap?.restoreLayer ||
      keymap?.setLayerBinding ||
      keymap?.setLayerProps ||
      keymap?.setActivePhysicalLayout !== undefined
        ? keymap
        : []
    );
  }
}
