import type { BoardFirmware } from "./firmwareTypes";
import { findBoard } from "./startScreen";
import { noticeText } from "./texts";
import { compareFirmware, type KeyboardInfo } from "./version";

export interface FirmwareNoticeProps {
  boards: BoardFirmware[];
  info: KeyboardInfo | null | undefined;
  // Block the update while something else runs
  busy: boolean;
  onUpdate: () => void;
}

// Tell when the keyboard runs another firmware than the one in this app
export const FirmwareNotice = ({
  boards,
  info,
  busy,
  onUpdate,
}: FirmwareNoticeProps) => {
  const target = info && findBoard(boards, info)?.firmware;
  const comparison = target && compareFirmware(info, target);
  const text = comparison && noticeText(comparison);

  if (!text) {
    return null;
  }

  return (
    <div className="mx-3 mb-1 flex items-center gap-3 rounded p-2 bg-base-200 border border-solid border-accent">
      <p className="flex-1">{text}</p>
      {comparison !== "newer" && (
        <button
          type="button"
          disabled={busy}
          className="rounded bg-base-100 hover:bg-base-300 disabled:opacity-50 px-3 py-1"
          onClick={onUpdate}
        >
          Update
        </button>
      )}
    </div>
  );
};
