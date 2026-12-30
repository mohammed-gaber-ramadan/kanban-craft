// What the relations between cards are called.
import type { TT } from "@/features/v3/text";

/** How the other card relates to this one, as this card sees it. */
export type Relation = "blocked_by" | "blocks" | "related" | "duplicate_of" | "has_duplicate" | "item_of";

export function relationName(r: Relation, tt: TT): string {
  switch (r) {
    case "blocked_by":
      return tt("rel.blockedBy", "Blocked by");
    case "blocks":
      return tt("rel.blocks", "Blocks");
    case "related":
      return tt("rel.related", "Related to");
    case "duplicate_of":
      return tt("rel.duplicateOf", "Duplicate of");
    case "has_duplicate":
      return tt("rel.hasDuplicate", "Has duplicate");
    case "item_of":
      return tt("rel.itemOf", "Was a checklist item of");
  }
}
