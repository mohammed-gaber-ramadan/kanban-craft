// Board-level lookups and view state for card tiles (labels and people by id,
// selection for bulk changes, whether dragging is paused), provided once by the
// board page instead of passed through every lane.
import { createContext, useContext } from "react";
import type { Label, Person } from "@/lib/api";
import type { BoardExtras } from "@/features/v3/tileExtras";

export interface BoardMeta {
  labels: Map<string, Label>;
  people: Map<string, Person>;
  /** Selecting cards for a bulk change: a click toggles instead of opening. */
  selecting?: boolean;
  selected?: Set<string>;
  toggleSelected?: (cardId: string) => void;
  /** A view sort is shown: dragging would not keep the saved order, so it is off. */
  dragLocked?: boolean;
  /** v0.3.0 tile badges and list marks (loaded for boards that use them). */
  extras?: BoardExtras;
  /** Turned-on extensions of the board: id → settings. */
  extensions?: Record<string, Record<string, unknown>>;
}

export const BoardMetaContext = createContext<BoardMeta>({ labels: new Map(), people: new Map() });

export const useBoardMeta = () => useContext(BoardMetaContext);
