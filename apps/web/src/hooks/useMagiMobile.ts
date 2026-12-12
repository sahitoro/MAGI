import { isElectron } from "../env";
import { useMediaQuery } from "./useMediaQuery";

// Keep the phone landing page mounted when the user rotates to landscape.
export function useMagiMobile() {
  const phone = useMediaQuery("(max-width: 767px), (pointer: coarse) and (max-height: 540px)");
  return !isElectron && phone;
}
