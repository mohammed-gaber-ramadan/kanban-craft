// Web addresses to share. Opening one asks people to sign in first when needed,
// then shows the card or board if they may see it.
import { navigate } from "./router";

const webAddress = (path: string) => `${window.location.origin}${window.location.pathname}#${path}`;
export const boardAddress = (workspaceId: string, boardId: string) => webAddress(`/w/${workspaceId}/b/${boardId}`);
export const cardAddress = (workspaceId: string, boardId: string, cardId: string) => webAddress(`/w/${workspaceId}/b/${boardId}/c/${cardId}`);

/**
 * Opens a card, keeping the filters when it is on the board already on screen.
 * `show` ("item:<id>", "comment:<id>", "attachment:<id>") is what the card
 * scrolls to and points out.
 */
export function goToCard(workspaceId: string, boardId: string, cardId: string, show?: string) {
  const board = `/w/${workspaceId}/b/${boardId}`;
  const { hash } = window.location;
  const filters = hash.startsWith(`#${board}`) && hash.includes("?") ? hash.slice(hash.indexOf("?")) : "";
  navigate(`${board}/c/${cardId}${filters}`, show ? { state: { show, at: Date.now() } } : {});
}
