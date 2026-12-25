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
  Layer,
  SaveChangesErrorCode,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";

export const PLAIN = 1;
export const UNLOCK = 2;

const LAYER_SLOTS = 8;
const KEY_COUNT = 3;

const describeBehavior = (
  id: number,
  displayName: string
): GetBehaviorDetailsResponse => ({ id, displayName, metadata: [] });

const plainKeys = (): BehaviorBinding[] =>
  Array.from({ length: KEY_COUNT }, () => ({
    behaviorId: PLAIN,
    param1: 0,
    param2: 0,
  }));

// Answer requests like the firmware does. Layers keep their content while they are removed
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
  readonly requests: Omit<Request, "requestId">[] = [];
  readonly behaviors = [
    describeBehavior(PLAIN, "Plain"),
    describeBehavior(UNLOCK, "Studio Unlock"),
  ];
  info: Info | null = null;
  unsaved = false;
  saveError: SaveChangesErrorCode | undefined;
  order = [0, 1];
  // Set to pick the id of the next added layer, which is the lowest free one otherwise
  nextLayerId: number | undefined;
  readonly stored: Layer[] = Array.from({ length: LAYER_SLOTS }, (_, id) => ({
    id,
    name: `L${id}`,
    bindings: plainKeys(),
  }));

  private layer(id: number): Layer {
    return structuredClone(this.stored[id]);
  }

  call = async (
    _conn: RpcConnection,
    req: Omit<Request, "requestId">
  ): Promise<RequestResponse> => {
    this.requests.push(structuredClone(req));

    const { behaviors, core, keymap, settings } = req;
    const answer = (resp: Partial<RequestResponse>) => ({
      requestId: 0,
      ...resp,
    });

    if (core?.getDeviceInfo) {
      return answer({
        core: {
          getDeviceInfo: { name: "Keyboard", serialNumber: new Uint8Array() },
        },
      });
    }

    if (core?.getLockState) {
      return answer({
        core: { getLockState: LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED },
      });
    }

    if (settings) {
      if (!this.info) {
        throw new MetaError(ErrorConditions.RPC_NOT_FOUND);
      }

      if (settings.restart) {
        return answer({ settings: { restart: 0 } });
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
      return answer({
        keymap: {
          getKeymap: {
            layers: this.order.map((id) => this.layer(id)),
            availableLayers: LAYER_SLOTS - this.order.length,
            maxLayerNameLength: 20,
          },
        },
      });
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
            activeLayoutIndex: 0,
            layouts: [{ name: "Row", keys }],
          },
        },
      });
    }

    if (keymap?.checkUnsavedChanges) {
      return answer({ keymap: { checkUnsavedChanges: this.unsaved } });
    }

    if (keymap?.saveChanges) {
      const { saveError } = this;
      this.unsaved = saveError !== undefined;
      return answer({
        keymap: {
          saveChanges: saveError === undefined ? { ok: true } : { err: saveError },
        },
      });
    }

    if (keymap?.discardChanges) {
      this.unsaved = false;
      return answer({ keymap: { discardChanges: true } });
    }

    if (keymap?.setLayerBinding) {
      const { layerId, keyPosition, binding } = keymap.setLayerBinding;
      this.stored[layerId].bindings[keyPosition] = binding!;
      return answer({ keymap: { setLayerBinding: 0 } });
    }

    if (keymap?.addLayer) {
      const free = this.stored.findIndex((l) => !this.order.includes(l.id));
      const id = this.nextLayerId ?? free;
      this.nextLayerId = undefined;
      this.order.push(id);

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
      return answer({ keymap: { removeLayer: { ok: {} } } });
    }

    if (keymap?.restoreLayer) {
      const { layerId, atIndex } = keymap.restoreLayer;
      this.order.splice(atIndex, 0, layerId);
      return answer({ keymap: { restoreLayer: { ok: this.layer(layerId) } } });
    }

    throw new Error(`Unexpected request ${JSON.stringify(req)}`);
  };

  // Get the requests that change the keymap
  edits() {
    return this.requests.flatMap(({ keymap }) =>
      keymap?.addLayer ||
      keymap?.removeLayer ||
      keymap?.restoreLayer ||
      keymap?.setLayerBinding
        ? keymap
        : []
    );
  }
}
