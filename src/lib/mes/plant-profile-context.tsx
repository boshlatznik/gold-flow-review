/**
 * The client side of the plant's identity on documents (rules/plant-profile.ts, server: plant-profile.server.ts).
 * • PlantProfileProvider — PlantProvider (components/mes-ui.tsx) gives every signed-in screen the profile that came with bootstrap;
 *   a public page (signing link, WhatsApp page, agent's quote page) wraps its document in the profile its server call returned.
 * • usePlantProfile(own?) — what a document prints: the profile passed with the document itself when there is one (a public note), else
 *   the nearest provider, else empty. Empty prints blank fields, never another plant's details.
 */
import { createContext, useContext, type ReactNode } from "react";
import { emptyDocProfile, type PlantDocProfile } from "@/lib/mes/rules/plant-profile";

const EMPTY = emptyDocProfile();
const Ctx = createContext<PlantDocProfile | null>(null);

export function PlantProfileProvider({ value, children }: { value: PlantDocProfile | null | undefined; children: ReactNode }) {
  return <Ctx.Provider value={value ?? null}>{children}</Ctx.Provider>;
}

export function usePlantProfile(own?: PlantDocProfile | null): PlantDocProfile {
  const near = useContext(Ctx);
  return own ?? near ?? EMPTY;
}
