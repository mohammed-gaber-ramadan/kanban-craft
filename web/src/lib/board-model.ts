// Pure board state helpers shared by drag-and-drop and optimistic updates.
import type { BoardDetail, Card } from "./api";
import { keyBetween } from "./position";

export type Columns = Record<string, string[]>;

const byPosition = (a: { position: string }, b: { position: string }) =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : 0;

/** Card ids per list, in display order. */
export function toColumns(board: BoardDetail): Columns {
  const columns: Columns = {};
  for (const l of board.lists) columns[l.id] = [];
  for (const c of [...board.cards].sort(byPosition)) columns[c.list_id]?.push(c.id);
  return columns;
}

export function findList(columns: Columns, cardId: string): string | undefined {
  return Object.keys(columns).find((l) => columns[l]!.includes(cardId));
}

/** The neighbours of a card in a list, as the move request expects them. */
export function neighbours(columns: Columns, listId: string, cardId: string) {
  const ids = columns[listId] ?? [];
  const i = ids.indexOf(cardId);
  return {
    prev_card_id: i > 0 ? ids[i - 1]! : null,
    next_card_id: i >= 0 && i < ids.length - 1 ? ids[i + 1]! : null,
  };
}

/** New columns with `cardId` moved to `toList` at `toIndex`. */
export function moveInColumns(columns: Columns, cardId: string, toList: string, toIndex: number): Columns {
  const from = findList(columns, cardId);
  if (!from || !columns[toList]) return columns;
  const next: Columns = { ...columns, [from]: columns[from]!.filter((id) => id !== cardId) };
  const target = [...next[toList]!];
  target.splice(Math.max(0, Math.min(toIndex, target.length)), 0, cardId);
  next[toList] = target;
  return next;
}

/**
 * Optimistically places a card between two neighbours of `toList`, giving it a
 * provisional position key so the board renders in the new order immediately.
 */
export function applyMove(
  board: BoardDetail,
  cardId: string,
  toList: string,
  prevId: string | null,
  nextId: string | null,
): BoardDetail {
  const find = (id: string | null) => (id ? board.cards.find((c) => c.id === id) : undefined);
  const prev = find(prevId);
  const next = find(nextId);
  let position: string;
  if (prev && next && prev.position < next.position) position = keyBetween(prev.position, next.position);
  else if (prev) {
    const after = board.cards
      .filter((c) => c.list_id === toList && c.id !== cardId && c.position > prev.position)
      .sort(byPosition)[0];
    position = keyBetween(prev.position, after?.position ?? null);
  } else if (next) {
    const before = board.cards
      .filter((c) => c.list_id === toList && c.id !== cardId && c.position < next.position)
      .sort(byPosition)
      .at(-1);
    position = keyBetween(before?.position ?? null, next.position);
  } else {
    const last = board.cards
      .filter((c) => c.list_id === toList && c.id !== cardId)
      .sort(byPosition)
      .at(-1);
    position = keyBetween(last?.position ?? null, null);
  }
  return {
    ...board,
    cards: board.cards.map((c) => (c.id === cardId ? { ...c, list_id: toList, position } : c)),
  };
}

/** List ids in display order. */
export function listOrder(board: BoardDetail): string[] {
  return [...board.lists].sort(byPosition).map((l) => l.id);
}

/** Optimistically places a list between two neighbour lists (provisional key). */
export function applyListMove(board: BoardDetail, listId: string, prevId: string | null, nextId: string | null): BoardDetail {
  const others = [...board.lists].filter((l) => l.id !== listId).sort(byPosition);
  const prev = prevId ? others.find((l) => l.id === prevId) : undefined;
  const next = nextId ? others.find((l) => l.id === nextId) : undefined;
  let lower: string | null;
  let upper: string | null = null;
  if (prev) {
    lower = prev.position;
    upper = others.find((l) => l.position > prev.position)?.position ?? null;
  } else if (next) {
    upper = next.position;
    lower = others.filter((l) => l.position < next.position).at(-1)?.position ?? null;
  } else {
    lower = others.at(-1)?.position ?? null;
  }
  const position = keyBetween(lower, upper);
  return { ...board, lists: board.lists.map((l) => (l.id === listId ? { ...l, position } : l)) };
}

/** Appends a card (e.g. an optimistic new card) at the end of a list. */
export function appendCard(board: BoardDetail, card: Omit<Card, "position">): BoardDetail {
  const last = board.cards
    .filter((c) => c.list_id === card.list_id)
    .sort(byPosition)
    .at(-1);
  return { ...board, cards: [...board.cards, { ...card, position: keyBetween(last?.position ?? null, null) }] };
}

/** Cards grouped by list in display order. */
export function cardsByList(board: BoardDetail, columns: Columns): Record<string, Card[]> {
  const byId = new Map(board.cards.map((c) => [c.id, c]));
  const out: Record<string, Card[]> = {};
  for (const [list, ids] of Object.entries(columns)) {
    out[list] = ids.map((id) => byId.get(id)).filter((c): c is Card => Boolean(c));
  }
  return out;
}
