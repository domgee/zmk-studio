import type { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { storageWarningText } from "../rpc/errors";
import { isStorageBroken } from "./featureDetect";

export interface StorageWarningProps {
  settingsInfo: Info | null | undefined;
  // Whether the user tried to restore the stock settings on this connection
  restoreTried: boolean;
}

// Stay until the storage works again, since nothing the user changes can be saved before that
export const StorageWarning = ({
  settingsInfo,
  restoreTried,
}: StorageWarningProps) => {
  if (!isStorageBroken(settingsInfo)) {
    return null;
  }

  return (
    <p
      role="alert"
      className="mx-3 mb-1 rounded p-2 bg-base-200 border border-solid border-accent"
    >
      {storageWarningText(settingsInfo, restoreTried)}
    </p>
  );
};
