// Web addresses to share. Opening one asks people to sign in first when needed,
// then shows the card or board if they may see it.
const webAddress = (path: string) => `${window.location.origin}${window.location.pathname}#${path}`;
export const boardAddress = (workspaceId: string, boardId: string) => webAddress(`/w/${workspaceId}/b/${boardId}`);
export const cardAddress = (workspaceId: string, boardId: string, cardId: string) => webAddress(`/w/${workspaceId}/b/${boardId}/c/${cardId}`);
