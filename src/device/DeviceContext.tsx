import { createContext, PropsWithChildren, useContext } from "react";
import { DeviceData, useDeviceData } from "./useDeviceData";

export const DeviceContext = createContext<DeviceData | null>(null);

// Load what the connected keyboard reports once, and share it between the sections
export const DeviceProvider = ({ children }: PropsWithChildren) => (
  <DeviceContext.Provider value={useDeviceData()}>
    {children}
  </DeviceContext.Provider>
);

export function useDevice(): DeviceData {
  const device = useContext(DeviceContext);
  if (!device) {
    throw new Error("No DeviceProvider");
  }

  return device;
}
