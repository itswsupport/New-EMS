"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { PlantInfo } from "@/lib/topology";

/**
 * Carries the plant list + current selection from the server layout down to the
 * Filters header (a per-page client component), so the plant switcher can live in
 * the filter row without every page having to prop-drill it. The plant selection
 * itself still lives in the `ems_plant` cookie (see PlantSelect); this is only the
 * read-side list needed to render the control.
 */
type PlantCtx = { plants: PlantInfo[]; selected: string };
const Ctx = createContext<PlantCtx>({ plants: [], selected: "" });

export function PlantProvider({
  plants,
  selected,
  children,
}: {
  plants: PlantInfo[];
  selected: string;
  children: ReactNode;
}) {
  return <Ctx.Provider value={{ plants, selected }}>{children}</Ctx.Provider>;
}

export const usePlant = () => useContext(Ctx);
