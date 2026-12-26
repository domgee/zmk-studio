import type { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { storageWarningText } from "../rpc/errors";
import { isStorageBroken } from "./featureDetect";

export interface StorageWarningProps {
  settingsInfo: Info | null | undefined;
  // Whether the saved settings can be lost, after a try to restore the stock settings or a restore with an unknown end
  savedSettingsUnsure: boolean;
}

// Stay until the storage works again, since nothing the user changes can be saved before that
export const StorageWarning = ({
  settingsInfo,
  savedSettingsUnsure,
}: StorageWarningProps) => {
  if (!isStorageBroken(settingsInfo)) {
    return null;
  }

  return (
    <p
      role="alert"
      className="mx-3 mb-1 rounded p-2 bg-base-200 border border-solid border-accent"
    >
      {storageWarningText(settingsInfo, savedSettingsUnsure)}
    </p>
  );
};
