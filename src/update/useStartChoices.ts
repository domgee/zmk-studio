import { useCallback, useState } from "react";
import { errorText } from "../rpc/errors";
import { chooseFirmwareFile, clearChosenFirmware } from "../tauri/firmware";
import type { BoardFirmware } from "./firmwareTypes";
import type { ChosenFirmware } from "./startScreen";
import { choiceProblemText, otherBoardText } from "./texts";

// Keep what the user picks on the start screen of the update
export function useStartChoices(boards: BoardFirmware[]) {
  const [chosen, setChosen] = useState<ChosenFirmware | undefined>();
  // Why the last file is not used
  const [problem, setProblem] = useState<string | undefined>();
  const [pickedBoard, setPickedBoard] = useState<string | undefined>();
  const [isChoosing, setIsChoosing] = useState(false);

  // Go back to the firmware in the app, also on the desktop side
  const dropChosen = useCallback(() => {
    setChosen(undefined);
    clearChosenFirmware().catch((e) =>
      console.warn("Failed to drop the chosen file", e)
    );
  }, []);

  const clear = useCallback(() => {
    dropChosen();
    setProblem(undefined);
    setPickedBoard(undefined);
  }, [dropChosen]);

  const pickBoard = (board: string) => {
    setPickedBoard(board);
    setProblem(undefined);

    if (chosen && chosen.board !== board) {
      dropChosen();
    }
  };

  // Let the user choose a file for this board. A file that cannot be used leaves the one chosen before, as on the desktop side
  const chooseFile = async (
    board: BoardFirmware | undefined,
    isStillOpen: () => boolean
  ) => {
    setIsChoosing(true);
    setProblem(undefined);

    try {
      const choice = await chooseFirmwareFile();

      if (!choice) {
        return;
      }

      if (choice.status !== "chosen") {
        setProblem(choiceProblemText(choice));
      } else if (!isStillOpen()) {
        dropChosen();
      } else if (board && choice.board !== board.board) {
        // The desktop side holds this file now, so the one chosen before is gone
        dropChosen();
        const name = boards.find((b) => b.board === choice.board)?.name;
        setProblem(otherBoardText(name ?? choice.board));
      } else {
        setChosen(choice);
        setPickedBoard(choice.board);
      }
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setIsChoosing(false);
    }
  };

  const dropFile = () => {
    dropChosen();
    setProblem(undefined);
  };

  return {
    chosen,
    problem,
    pickedBoard,
    isChoosing,
    clear,
    pickBoard,
    chooseFile,
    dropFile,
  };
}
