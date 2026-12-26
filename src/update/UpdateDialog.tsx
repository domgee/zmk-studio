import { ConfirmDialog, type DialogButton } from "../misc/ConfirmDialog";
import { NoticeList } from "../misc/Notices";
import { type FlowState, isCopying } from "./flow";
import type { StartScreen } from "./startScreen";
import { flowLines, flowNotes, halfName } from "./texts";
import type { Update } from "./useUpdate";

export interface UpdateDialogProps {
  update: Update;
}

const StartContent = ({
  start,
  choices: { pickedBoard, pickBoard, problem },
}: {
  start: StartScreen;
  choices: Update["choices"];
}) => (
  <>
    {start.boardChoices.length > 0 && (
      <label className="flex gap-2">
        Keyboard to update
        <select
          className="rounded bg-base-200 px-1"
          value={pickedBoard ?? ""}
          onChange={(e) => pickBoard(e.target.value)}
        >
          <option value="" disabled />
          {start.boardChoices.map(({ board, name }) => (
            <option key={board} value={board}>
              {name}
            </option>
          ))}
        </select>
      </label>
    )}
    {start.lines.map((text) => (
      <p key={text}>{text}</p>
    ))}
    {problem && <p role="alert">{problem}</p>}
  </>
);

function startButtons(start: StartScreen, update: Update): DialogButton[] {
  const { choices } = update;

  return [
    {
      label: start.updateLabel,
      onClick: update.update,
      disabled: !start.plan || choices.isChoosing,
    },
    {
      label: "Choose a file…",
      onClick: update.chooseFile,
      disabled: !start.canChooseFile || choices.isChoosing,
    },
    ...(choices.chosen
      ? [
          {
            label: "Use the app's firmware",
            onClick: choices.dropFile,
            disabled: choices.isChoosing,
          },
        ]
      : []),
  ];
}

function flowButtons(state: FlowState, update: Update): DialogButton[] {
  const tryAgain = { label: "Try again", onClick: update.tryAgain };

  switch (state.phase) {
    case "ask_older":
      return [{ label: "Install it anyway", onClick: update.confirm }];
    case "ask_no_backup":
      return [
        { label: "Update without a backup", onClick: update.confirm },
        ...(state.run.plan.mode === "normal" ? [tryAgain] : []),
      ];
    case "wait_drive":
      return state.otherHalf === undefined || state.problem
        ? [tryAgain]
        : [
            {
              label: `Update the ${halfName(state.run.plan.board, state.otherHalf)} half first`,
              onClick: update.otherHalfFirst,
            },
            tryAgain,
          ];
    case "foreign":
    case "retry":
      return [tryAgain];
    case "ask_uncertain":
      return [
        { label: "Copy again", onClick: update.tryAgain },
        { label: "Continue", onClick: update.confirm },
      ];
    case "ask_back":
      return [{ label: "Continue", onClick: update.confirm }];
    case "failed":
      return state.reason.kind === "timeout" ? [tryAgain] : [];
    default:
      return [];
  }
}

export const UpdateDialog = ({ update }: UpdateDialogProps) => {
  const { state, start, choices } = update;
  const isEnded = state.phase === "done" || state.phase === "failed";

  return (
    <ConfirmDialog
      open={update.isOpen}
      title="Firmware update"
      busy={isCopying(state)}
      buttons={start ? startButtons(start, update) : flowButtons(state, update)}
      cancelLabel={isEnded ? "Close" : undefined}
      onCancel={update.cancel}
    >
      {start && <StartContent start={start} choices={choices} />}
      {"run" in state && (
        <>
          {flowNotes(state).map((text) => (
            <p key={text}>{text}</p>
          ))}
          <div role="status" className="flex flex-col gap-2">
            {flowLines(state).map((text, i) => (
              <p key={i}>{text}</p>
            ))}
          </div>
        </>
      )}
      <NoticeList />
    </ConfirmDialog>
  );
};
