import {
  type Info,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { storageWarningText } from "../rpc/errors";

export interface StorageWarningProps {
  settingsInfo: Info | null | undefined;
}

// Stay until the storage works again, since nothing the user changes can be saved before that
export const StorageWarning = ({ settingsInfo }: StorageWarningProps) => {
  if (
    !settingsInfo ||
    settingsInfo.storageState === StorageState.STORAGE_READY
  ) {
    return null;
  }

  return (
    <p
      role="alert"
      className="mx-3 mb-1 rounded p-2 bg-base-200 border border-solid border-accent"
    >
      {storageWarningText(settingsInfo)}
    </p>
  );
};
