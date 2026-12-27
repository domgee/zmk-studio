import { useCallback, useContext, useEffect, useMemo, useState } from "react";

import type { Request } from "@zmkfirmware/zmk-studio-ts-client";
import { call_rpc } from "../rpc/logging";
import {
  SetLayerBindingResponse,
  SetLayerPropsResponse,
  BehaviorBinding,
  Keymap,
  Layer,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";

import { LayerPicker } from "./LayerPicker";
import { PhysicalLayoutPicker } from "./PhysicalLayoutPicker";
import { Keymap as KeymapComp } from "./Keymap";
import { ConnectionContext } from "../rpc/ConnectionContext";
import {
  ConnectionClosedError,
  LAYER_GONE_TEXT,
  LAYER_REFUSED_TEXT,
  LAYER_REUSED_TEXT,
  UserError,
} from "../rpc/errors";
import { UndoRedoContext } from "../undoRedo";
import { BindingEditor } from "../dualFunction/BindingEditor";
import {
  isDualFunction,
  type KeyOutput,
  readDualFunction,
  slotBinding,
} from "../dualFunction/model";
import { PositionTiming } from "../dualFunction/PositionTiming";
import type { KeptSlot } from "../dualFunction/useKeyActions";
import { useNotices } from "../misc/Notices";
import { useDevice } from "../device/DeviceContext";
import { ConfirmDialog } from "../misc/ConfirmDialog";
import { namedLayers } from "./namedLayers";
import { losesLastUnlockKey, type KeymapChange } from "./unlockKey";
import { produce } from "immer";
import { deserializeLayoutZoom, LayoutZoom } from "./PhysicalLayout";
import { useLocalStorageState } from "../misc/useLocalStorageState";

function findLayer(keymap: Keymap | undefined, layerId: number): Layer {
  const layer = keymap?.layers.find((l) => l.id === layerId);
  if (!layer) {
    throw new UserError(LAYER_GONE_TEXT);
  }

  return layer;
}

export default function Keyboard() {
  const {
    behaviors,
    layouts,
    selectedPhysicalLayoutIndex,
    getSelectedPhysicalLayoutIndex,
    setSelectedPhysicalLayoutIndex,
    keymap,
    getKeymap,
    setKeymap,
    selectedLayerIndex,
    setSelectedLayerIndex,
    refreshCombos,
    refreshLedSettings,
    noteNewLayer,
    dualFunctions,
    placeOutput,
    pendingOutputs,
    trackOutput,
  } = useDevice();

  const [keymapScale, setKeymapScale] = useLocalStorageState<LayoutZoom>("keymapScale", "auto", {
    deserialize: deserializeLayoutZoom,
  });

  const [selectedKeyPosition, setSelectedKeyPosition] = useState<
    number | undefined
  >(undefined);
  const [pickerVersion, setPickerVersion] = useState(0);
  const [unlockWarning, setUnlockWarning] = useState<
    { label: string; goOn: () => void } | undefined
  >(undefined);

  const conn = useContext(ConnectionContext);
  const undoRedo = useContext(UndoRedoContext);
  const { notify } = useNotices();

  useEffect(() => {
    setSelectedKeyPosition(undefined);
    setUnlockWarning(undefined);
  }, [conn]);

  // Show the value the keyboard has, after a choice that was not applied
  const resetPicker = useCallback(() => setPickerVersion((v) => v + 1), []);

  const callKeymap = useCallback(
    async (request: NonNullable<Request["keymap"]>) => {
      if (!conn.conn) {
        throw new ConnectionClosedError();
      }

      return (await call_rpc(conn.conn, { keymap: request })).keymap;
    },
    [conn]
  );

  const editKeymap = useCallback(
    (recipe: (draft: Keymap) => void) => {
      setKeymap((old) => old && produce(old, recipe));
    },
    [setKeymap]
  );

  // Check the keymap after every edit before this one, so call it when the edit runs
  const losesUnlockKey = useCallback(
    (change: KeymapChange) => {
      const current = getKeymap();
      return !!current && losesLastUnlockKey(current, behaviors, change);
    },
    [behaviors, getKeymap]
  );

  const doSelectPhysicalLayout = useCallback(
    (i: number) => {
      async function select(index: number) {
        const resp = await callKeymap({ setActivePhysicalLayout: index });

        const newKeymap = resp?.setActivePhysicalLayout?.ok;
        if (!newKeymap) {
          throw new UserError("The keyboard refused the layout.");
        }

        setKeymap(newKeymap);
        setSelectedPhysicalLayoutIndex(index);
      }

      undoRedo?.doIt(async () => {
        const oldLayout = getSelectedPhysicalLayoutIndex();
        if (i === oldLayout) {
          return null;
        }

        await select(i);
        return () => select(oldLayout);
      });
    },
    [
      callKeymap,
      setKeymap,
      undoRedo,
      getSelectedPhysicalLayoutIndex,
      setSelectedPhysicalLayoutIndex,
    ]
  );

  const doUpdateBinding = useCallback(
    (output: KeyOutput) => {
      if (!keymap || selectedKeyPosition === undefined) {
        console.error(
          "Can't update binding without a selected key position and loaded keymap"
        );
        return;
      }

      const layerId = keymap.layers[selectedLayerIndex].id;
      const keyPosition = selectedKeyPosition;
      const kept: KeptSlot = {};

      async function setBinding(newBinding: BehaviorBinding) {
        const resp = await callKeymap({
          setLayerBinding: { layerId, keyPosition, binding: newBinding },
        });

        if (
          resp?.setLayerBinding !==
          SetLayerBindingResponse.SET_LAYER_BINDING_RESP_OK
        ) {
          throw new UserError("The keyboard refused this key's new behavior.");
        }

        editKeymap((draft) => {
          findLayer(draft, layerId).bindings[keyPosition] = newBinding;
        });
      }

      async function update(confirmed: boolean) {
        const untrack = trackOutput({ layerId, keyPosition, output });

        const done = await undoRedo?.doIt(async () => {
          // Read the old value here, since an edit queued before this one may have changed it
          const oldBinding = findLayer(getKeymap(), layerId).bindings[
            keyPosition
          ];

          if (
            !confirmed &&
            losesUnlockKey({
              layerId,
              keyPosition,
              // An unlock key as a tap or hold does not count, so any slot will do here
              binding: isDualFunction(output) ? slotBinding(0) : output,
            })
          ) {
            // Leave the queue while the user decides
            setUnlockWarning({
              label: "Replace anyway",
              goOn: () => update(true),
            });
            return null;
          }

          const { binding, undo } = await placeOutput(output, oldBinding, kept);
          if (undo) {
            return undo;
          }

          await setBinding(binding);
          return () => setBinding(oldBinding);
        });

        untrack();
        if (!done) {
          resetPicker();
        }
      }

      update(false);
    },
    [
      callKeymap,
      editKeymap,
      getKeymap,
      keymap,
      losesUnlockKey,
      placeOutput,
      resetPicker,
      trackOutput,
      undoRedo,
      selectedLayerIndex,
      selectedKeyPosition,
    ]
  );

  let selectedBinding = useMemo(() => {
    if (keymap == null || selectedKeyPosition == null || !keymap.layers[selectedLayerIndex]) {
      return null;
    }

    return keymap.layers[selectedLayerIndex].bindings[selectedKeyPosition];
  }, [keymap, selectedLayerIndex, selectedKeyPosition]);

  // Edit what was chosen last, so a choice that goes back to the confirmed binding is sent too
  const editedOutput = useMemo(() => {
    const layerId = keymap?.layers[selectedLayerIndex]?.id;
    const pending = pendingOutputs.filter(
      (o) => o.layerId === layerId && o.keyPosition === selectedKeyPosition
    );
    return pending.pop()?.output ?? selectedBinding;
  }, [
    keymap,
    pendingOutputs,
    selectedBinding,
    selectedKeyPosition,
    selectedLayerIndex,
  ]);

  const moveLayer = useCallback(
    (start: number, end: number) => {
      async function doMove(startIndex: number, destIndex: number) {
        const resp = await callKeymap({ moveLayer: { startIndex, destIndex } });

        const newKeymap = resp?.moveLayer?.ok;
        if (!newKeymap) {
          throw new UserError("The keyboard could not move the layer.");
        }

        setKeymap(newKeymap);
        setSelectedLayerIndex(destIndex);
      }

      undoRedo?.doIt(async () => {
        await doMove(start, end);
        return () => doMove(end, start);
      });
    },
    [callKeymap, setKeymap, setSelectedLayerIndex, undoRedo]
  );

  const doAddLayer = useCallback(async () => {
    const resp = await callKeymap({ addLayer: {} });

    const added = resp?.addLayer?.ok;
    if (!added?.layer) {
      throw new UserError("The keyboard could not add a layer.");
    }

    noteNewLayer(added.layer.id);

    // The keyboard takes a reused layer id out of the combos that had it and clears its colours, so none of them can be edited until they are read
    const slotsRead = Promise.all([refreshCombos(), refreshLedSettings()]);

    const { index, layer } = added;
    editKeymap((draft) => {
      draft.layers.splice(index, 0, layer);
      draft.availableLayers--;
    });
    setSelectedLayerIndex(index);

    await slotsRead;
    return { index, layerId: layer.id };
  }, [
    callKeymap,
    editKeymap,
    noteNewLayer,
    refreshCombos,
    refreshLedSettings,
    setSelectedLayerIndex,
  ]);

  // Remove a layer and get the index it had
  const doRemoveLayer = useCallback(
    async (layerId: number) => {
      const layers = getKeymap()?.layers ?? [];
      const layerIndex = layers.indexOf(findLayer(getKeymap(), layerId));
      const resp = await callKeymap({ removeLayer: { layerIndex } });

      if (!resp?.removeLayer?.ok) {
        throw new UserError(LAYER_REFUSED_TEXT);
      }

      editKeymap((draft) => {
        draft.layers.splice(layerIndex, 1);
        draft.availableLayers++;
      });

      return layerIndex;
    },
    [callKeymap, editKeymap, getKeymap]
  );

  const doRestoreLayer = useCallback(
    async (layerId: number, atIndex: number) => {
      const resp = await callKeymap({ restoreLayer: { layerId, atIndex } });

      const layer = resp?.restoreLayer?.ok;
      if (!layer) {
        throw new UserError("The keyboard could not restore the layer.");
      }

      // The app read no colours for the layer while it was removed
      const colorsRead = refreshLedSettings();

      editKeymap((draft) => {
        draft.layers.splice(atIndex, 0, layer);
        draft.availableLayers--;
      });
      setSelectedLayerIndex(atIndex);

      await colorsRead;
    },
    [callKeymap, editKeymap, refreshLedSettings, setSelectedLayerIndex]
  );

  const addLayer = useCallback(() => {
    let added: { layerId: number; index: number } | undefined;

    undoRedo?.doIt(async () => {
      if (added) {
        // Redo with the same id, since the redo steps after this one refer to it and a new add can get another one
        await doRestoreLayer(added.layerId, added.index);
      } else {
        added = await doAddLayer();

        // The new layer took the place of a removed one, so that removal cannot be undone anymore
        if (undoRedo.removedLayerIds().includes(added.layerId)) {
          undoRedo.reset();
          notify(LAYER_REUSED_TEXT);
        }
      }

      const { layerId } = added;
      return async () => {
        await doRemoveLayer(layerId);
      };
    });
  }, [undoRedo, doAddLayer, doRemoveLayer, doRestoreLayer, notify]);

  const removeLayer = useCallback(() => {
    const layerId = keymap?.layers[selectedLayerIndex]?.id;
    if (layerId === undefined) {
      return;
    }

    const remove = (confirmed: boolean) => {
      undoRedo?.doIt(async () => {
        if (!confirmed && losesUnlockKey({ removedLayerId: layerId })) {
          // Leave the queue while the user decides
          setUnlockWarning({
            label: "Remove layer anyway",
            goOn: () => remove(true),
          });
          return null;
        }

        const index = await doRemoveLayer(layerId);
        return () => doRestoreLayer(layerId, index);
      }, layerId);
    };

    remove(false);
  }, [
    undoRedo,
    keymap,
    losesUnlockKey,
    selectedLayerIndex,
    doRemoveLayer,
    doRestoreLayer,
  ]);

  const changeLayerName = useCallback(
    (layerId: number, _oldName: string, newName: string) => {
      async function changeName(name: string) {
        const resp = await callKeymap({ setLayerProps: { layerId, name } });

        if (
          resp?.setLayerProps !== SetLayerPropsResponse.SET_LAYER_PROPS_RESP_OK
        ) {
          throw new UserError("The keyboard could not change the layer's name.");
        }

        // Read the name back, since a stock firmware accepts an empty name and keeps the old one
        if (name === "") {
          const kept = findLayer(
            (await callKeymap({ getKeymap: true }))?.getKeymap,
            layerId
          ).name;

          if (kept !== "") {
            throw new UserError(
              `This keyboard's firmware cannot remove the name of a layer. The layer keeps the name "${kept}".`
            );
          }
        }

        editKeymap((draft) => {
          findLayer(draft, layerId).name = name;
        });
      }

      undoRedo?.doIt(async () => {
        // The picker shows a number for a layer without a name, so take the old name from the keymap
        const oldName = findLayer(getKeymap(), layerId).name;

        await changeName(newName);
        return () => changeName(oldName);
      });
    },
    [callKeymap, editKeymap, getKeymap, undoRedo]
  );

  return (
    <div className="grid grid-cols-[auto_1fr] grid-rows-[1fr_minmax(10em,auto)] bg-base-300 max-w-full min-w-0 min-h-0">
      <ConfirmDialog
        open={!!unlockWarning}
        title="Last Studio unlock key"
        buttons={[
          {
            label: unlockWarning?.label ?? "",
            onClick: () => {
              setUnlockWarning(undefined);
              unlockWarning?.goOn();
            },
          },
        ]}
        onCancel={() => setUnlockWarning(undefined)}
      >
        <p>
          This is the only key that unlocks the keyboard for this app. Without
          it the keyboard cannot be unlocked again after it locks. Only a
          configuration factory reset brings it back, and that also removes the
          Bluetooth pairings.
        </p>
      </ConfirmDialog>
      <div className="p-2 flex flex-col gap-2 bg-base-200 row-span-2">
        {layouts && (
          <div className="col-start-3 row-start-1 row-end-2">
            <PhysicalLayoutPicker
              layouts={layouts}
              selectedPhysicalLayoutIndex={selectedPhysicalLayoutIndex}
              onPhysicalLayoutClicked={doSelectPhysicalLayout}
            />
          </div>
        )}

        {keymap && (
          <div className="col-start-1 row-start-1 row-end-2">
            <LayerPicker
              layers={keymap.layers}
              selectedLayerIndex={selectedLayerIndex}
              onLayerClicked={setSelectedLayerIndex}
              onLayerMoved={moveLayer}
              canAdd={(keymap.availableLayers || 0) > 0}
              canRemove={
                // Wait for the behaviors, since they tell which key is the unlock key
                keymap.layers.length > 1 && Object.keys(behaviors).length > 0
              }
              onAddClicked={addLayer}
              onRemoveClicked={removeLayer}
              onLayerNameChanged={changeLayerName}
            />
          </div>
        )}
      </div>
      {layouts && keymap && behaviors && (
        <div className="p-2 col-start-2 row-start-1 grid items-center justify-center relative min-w-0">
          <KeymapComp
            keymap={keymap}
            layout={layouts[selectedPhysicalLayoutIndex]}
            behaviors={behaviors}
            dualFunctions={dualFunctions}
            scale={keymapScale}
            selectedLayerIndex={selectedLayerIndex}
            selectedKeyPosition={selectedKeyPosition}
            onKeyPositionClicked={setSelectedKeyPosition}
          />
          <select
            className="absolute top-2 right-2 h-8 rounded px-2"
            value={keymapScale}
            onChange={(e) => {
              const value = deserializeLayoutZoom(e.target.value);
              setKeymapScale(value);
            }}
          >
            <option value="auto">Auto</option>
            <option value={0.25}>25%</option>
            <option value={0.5}>50%</option>
            <option value={0.75}>75%</option>
            <option value={1}>100%</option>
            <option value={1.25}>125%</option>
            <option value={1.5}>150%</option>
            <option value={2}>200%</option>
          </select>
        </div>
      )}
      {keymap && selectedBinding && editedOutput && (
        <div className="p-2 flex flex-col gap-3 col-start-2 row-start-2 bg-base-200 max-h-[50vh] overflow-auto">
          <BindingEditor
            key={`${keymap.layers[selectedLayerIndex].id}-${selectedKeyPosition}-${pickerVersion}`}
            output={editedOutput}
            behaviors={behaviors}
            layers={namedLayers(keymap)}
            dualFunctions={dualFunctions}
            onChange={doUpdateBinding}
          />
          {selectedKeyPosition !== undefined &&
            readDualFunction(selectedBinding, dualFunctions) && (
              <PositionTiming
                key={selectedKeyPosition}
                position={selectedKeyPosition}
              />
            )}
        </div>
      )}
    </div>
  );
}
