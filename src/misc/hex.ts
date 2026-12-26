export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

// Get the bytes of a text of lowercase hex digits, or undefined when it is something else
export const fromHex = (text: string): Uint8Array | undefined =>
  /^([0-9a-f]{2})*$/.test(text)
    ? Uint8Array.from({ length: text.length / 2 }, (_, i) =>
        parseInt(text.slice(i * 2, i * 2 + 2), 16)
      )
    : undefined;
