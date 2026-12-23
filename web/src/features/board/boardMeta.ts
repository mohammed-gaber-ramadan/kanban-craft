// Board-level lookups for card tiles (labels and people by id), provided once
// by the board page instead of passed through every lane.
import { createContext, useContext } from "react";
import type { Label, Person } from "@/lib/api";

export interface BoardMeta {
  labels: Map<string, Label>;
  people: Map<string, Person>;
}

export const BoardMetaContext = createContext<BoardMeta>({ labels: new Map(), people: new Map() });

export const useBoardMeta = () => useContext(BoardMetaContext);
