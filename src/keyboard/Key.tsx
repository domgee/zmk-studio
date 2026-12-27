import { PropsWithChildren } from "react";
import { type HexColor, readableOn } from "../misc/color";
import BehaviorShortNames from "./behavior-short-names.json";

interface KeyProps {
  selected?: boolean;
  width: number;
  height: number;
  oneU: number;
  header?: string;
  // Shown small at the top right, for a second thing the key does
  corner?: string;
  // Replaces the text on the key for a screen reader
  label?: string;
  // Set only for a key that can be switched on and off
  pressed?: boolean;
  // The colour of the key, or null to show that it has none. Leave it out where keys have no colours
  fill?: HexColor | null;
  hoverZoom?: boolean;
  onClick?: () => void;
}

interface BehaviorShortName {
  short?: string;
}

const MAX_HEADER_LENGTH = 9;
const shortNames: Record<string, BehaviorShortName> = BehaviorShortNames;

const shortenHeader = (header: string | undefined) => {
  if(typeof header === "undefined"){
    return "";
  }
  // Empty string is a valid header for behaviors where we don't want to see a header, which is falsy
  // So we use an undefined check here
  if(typeof shortNames[header]?.short !== "undefined"){
    return shortNames[header].short;
  } else if(header.length > MAX_HEADER_LENGTH){
    const words = header.split(/[\s,-]+/);
    const lettersPerWord = Math.trunc(MAX_HEADER_LENGTH / words.length);
    return words.map((word) => (word.substring(0,lettersPerWord))).join("");
  } else {
    return header;
  }
}

// A dashed outline without a face tells a key without a colour from a black one
const faceClass = (selected: boolean, fill: HexColor | null | undefined) => {
  if (selected) {
    return "bg-primary text-primary-content";
  }

  if (fill === undefined) {
    return "bg-base-100 text-base-content";
  }

  return fill === null
    ? "bg-transparent text-base-content border-2 border-dashed border-gray-400"
    : "border border-solid border-gray-400";
};

export const Key = ({
  selected = false,
  width,
  height,
  oneU,
  header,
  corner,
  label,
  pressed,
  fill,
  hoverZoom = true,
  onClick,
  children,
}: PropsWithChildren<KeyProps>) => {
  const pixelWidth = width * oneU - 2;
  const pixelHeight = height * oneU - 2;

  // Let the labels take the text colour of the key when it has a fill
  const labelClass = fill
    ? ""
    : selected
      ? "text-primary-content"
      : "text-base-content";

  return (
    <button
      className={`group rounded relative flex justify-center items-center cursor-pointer transition-all hover:shadow-xl hover:ring-1 hover:ring-gray-300 ${hoverZoom ? "hover:scale-125" : ""} ${faceClass(selected, fill)}`}
      style={{
        width: `${pixelWidth}px`,
        height: `${pixelHeight}px`,
        ...(fill && { backgroundColor: fill, color: readableOn(fill) }),
      }}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <div className={`absolute text-xs ${labelClass} opacity-80 top-1 text-nowrap left-1/2 font-light -translate-x-1/2 text-center`}>{shortenHeader(header)}</div>
      {corner && (
        <div
          className={`absolute text-xs top-1 right-1 max-w-[90%] truncate opacity-80 ${labelClass}`}
        >
          {corner}
        </div>
      )}
      {children}
    </button>
  );
};
