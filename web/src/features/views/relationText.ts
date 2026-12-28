// Names of the relationship filters (filter panel and its chips).
import type { useText } from "@/features/v3/text";
import type { RelationFilter } from "@/lib/view-state";

type Tt = ReturnType<typeof useText>["tt"];

export const RELATION_TEXT: Record<RelationFilter, (tt: Tt) => string> = {
  blocked: (tt) => tt("relFilter.blocked", "Blocked"),
  blocking: (tt) => tt("relFilter.blocking", "Blocking others"),
  related: (tt) => tt("relFilter.related", "Related to another card"),
  duplicate: (tt) => tt("relFilter.duplicate", "Marked as a duplicate"),
  any: (tt) => tt("relFilter.any", "Any relationship"),
  none: (tt) => tt("relFilter.none", "No relationships"),
};
