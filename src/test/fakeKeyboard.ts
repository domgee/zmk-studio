import type {
  Request,
  RequestResponse,
  RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import { ErrorConditions, MetaError } from "@zmkfirmware/zmk-studio-ts-client";
import type { GetBehaviorDetailsResponse } from "@zmkfirmware/zmk-studio-ts-client/behaviors";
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
  Info,
  ReadSlotsStatus,
  RestoreStatus,
  StorageState,
  type Combo,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { crc32 } from "../backup/crc32";

export const PLAIN = 1;
export const UNLOCK = 2;
export const KEY_PRESS = 3;

type FakeRequest = Omit<Request, "requestId">;

const LAYER_SLOTS = 8;
const KEY_COUNT = 5;
const COMBO_MAX_KEYS = 3;

const describeBehavior = (
  id: number,
  displayName: string
): GetBehaviorDetailsResponse => ({ id, displayName, metadata: [] });

// Add this to the behaviors of a keyboard to use it
export const LAYER_TAP: GetBehaviorDetailsResponse = {
  id: 4,
  displayName: "Layer-Tap",
  metadata: [
    {
      param1: [{ name: "Layer", layerId: {} }],
      param2: [
        { name: "Key", hidUsage: { keyboardMax: 255, consumerMax: 4095 } },
      ],
    },
  ],
};

const isSameBinding = (a: BehaviorBinding, b: BehaviorBinding | undefined) =>
  a.behaviorId === b?.behaviorId &&
  a.param1 === b.param1 &&
  a.param2 === b.param2;

const plainKeys = (): BehaviorBinding[] =>
  Array.from({ length: KEY_COUNT }, () => ({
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
          param1: [
            { name: "Key", hidUsage: { keyboardMax: 255, consumerMax: 4095 } },
          ],
          param2: [],
        },
      ],
    },
  ];
  // Without the settings service the firmware behaves like stock ZMK
  info: Info | null = null;
  serial = Uint8Array.of(0xa1, 0xb2, 0xc3, 0xd4);
  locked = false;
  unsaved = false;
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
  // Outputs this firmware lacks, remembered per slot since the combos were loaded
  private missingOutputs = new Map<number, BehaviorBinding>();
  // Set to refuse the next write, clear or read of combos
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
  private saved: ReturnType<FakeKeyboard["snapshot"]> | undefined;
  order = [0, 1];
  // Set to pick the id of the next added layer, which is the lowest free one otherwise
  nextLayerId: number | undefined;
  readonly stored: Layer[] = Array.from({ length: LAYER_SLOTS }, (_, id) => ({
    id,
    name: `L${id}`,
    bindings: plainKeys(),
  }));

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

  setLocked(locked: boolean) {
    this.locked = locked;
    this.notifications.enqueue({ core: { lockStateChanged: locked ? 0 : 1 } });
  }

  private setUnsaved(unsaved: boolean, onlyNames = false) {
    this.onlyNamesChanged =
      onlyNames && (!this.unsaved || this.onlyNamesChanged);
    this.unsaved = unsaved;
    this.notifications.enqueue({
      keymap: { unsavedChangesStatusChanged: unsaved },
    });
  }

  private snapshot() {
    return structuredClone({
      order: this.order,
      stored: this.stored,
      combos: this.combos,
    });
  }

  private returnToSaved() {
    const { order, stored, combos } = structuredClone(this.saved!);
    this.order = order;
    this.stored.splice(0, this.stored.length, ...stored);
    this.combos = combos;
  }

  private encodeSlot(feature: FeatureId, slot: number): Uint8Array {
    if (feature === FeatureId.FEATURE_KEYMAP) {
      return this.order.includes(slot)
        ? encodeRecord(this.stored[slot])
        : new Uint8Array();
    }

    const combo = this.combos.get(slot);
    return combo ? encodeRecord(combo) : new Uint8Array();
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

    const key = `${feature}:${slot}`;
    const record = this.staged.get(key) ?? [];
    const isMisfit =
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
      Object.assign(layer, { name: `L${layer.id}`, bindings: plainKeys() })
    );
    this.combos.clear();

    for (const [key, record] of staged) {
      const [feature, slot] = key.split(":").map(Number);
      if (feature === FeatureId.FEATURE_KEYMAP) {
        this.stored[slot] = decodeRecord(record);
      } else {
        this.combos.set(slot, decodeRecord(record));
      }
    }
  }

  private restoreCommit(layerOrder: Uint8Array): RestoreStatus {
    const { staged } = this;
    this.staged = undefined;
    if (!staged) {
      return RestoreStatus.RESTORE_ERR_NO_SESSION;
    }

    const status = this.restoreStatus.commit ?? RestoreStatus.RESTORE_OK;

    switch (status) {
      case RestoreStatus.RESTORE_OK:
        this.loadStaged(staged, layerOrder);
        this.setUnsaved(false);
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

  call = (_conn: RpcConnection, req: FakeRequest): Promise<RequestResponse> => {
    const result = this.queue.then(() => this.handle(req));
    this.queue = result.catch(() => {});
    return result;
  };

  private async handle(req: FakeRequest): Promise<RequestResponse> {
    await this.gates.find(([matches]) => matches(req))?.[1];
    this.requests.push(structuredClone(req));

    if (!this.unsaved || !this.saved) {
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
        this.unsaved = false;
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
        const status = this.restoreCommit(settings.restoreCommit.layerOrder);
        return answer({
          settings: { restoreCommit: { status, feature: 1, slot: 3 } },
        });
      }

      if (settings.readSlots) {
        const slots = [...this.combos].map(([slot, combo]) => ({
          slot,
          combo: structuredClone(combo),
        }));
        const status = this.readStatus ?? 0;
        this.readStatus = undefined;

        if (status !== 0) {
          return answer({ settings: { readSlots: { status, slots: [] } } });
        }

        for (const { slot, combo } of slots) {
          if (this.isMissing(combo.binding!) && !this.missingOutputs.has(slot)) {
            this.missingOutputs.set(slot, combo.binding!);
          }
        }

        return answer({ settings: { readSlots: { status, slots } } });
      }

      if (settings.writeSlot) {
        const { slot, combo } = settings.writeSlot;
        const isRefused =
          this.isMissing(combo!.binding!) &&
          !isSameBinding(combo!.binding!, this.missingOutputs.get(slot));
        const status =
          this.writeStatus ??
          (isRefused ? WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR : 0);
        this.writeStatus = undefined;

        if (status === 0) {
          this.combos.set(slot, structuredClone(combo!));
          this.setUnsaved(true);
        }

        return answer({ settings: { writeSlot: status } });
      }

      if (settings.clearSlot) {
        const status = this.clearStatus ?? 0;
        this.clearStatus = undefined;

        if (status === 0) {
          this.combos.delete(settings.clearSlot.slot);
          this.setUnsaved(true);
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
      const keys = Array.from({ length: KEY_COUNT }, (_, i) => ({
        width: 100,
        height: 100,
        x: i * 100,
        y: 0,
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
        keymap: { checkUnsavedChanges: this.unsaved && !this.onlyNamesChanged },
      });
    }

    if (keymap?.saveChanges) {
      const { saveError } = this;
      if (saveError === undefined) {
        this.setUnsaved(false);
      }

      return answer({
        keymap: {
          saveChanges: saveError === undefined ? { ok: true } : { err: saveError },
        },
      });
    }

    if (keymap?.discardChanges) {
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

  // Get the requests that change a combo
  comboEdits() {
    return this.requests.flatMap(({ settings }) =>
      settings?.writeSlot || settings?.clearSlot ? settings : []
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
