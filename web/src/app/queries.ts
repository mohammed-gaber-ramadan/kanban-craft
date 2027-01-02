import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";

export const keys = {
  instance: ["instance"] as const,
  me: ["me"] as const,
  workspaces: ["workspaces"] as const,
  boardsAll: (ws: string) => ["boards", ws] as const,
  boards: (ws: string, archived: boolean, q: string) => ["boards", ws, archived, q] as const,
  board: (ws: string, board: string) => ["board", ws, board] as const,
  card: (ws: string, board: string, card: string) => ["card", ws, board, card] as const,
  archived: (ws: string, board: string) => ["archived", ws, board] as const,
  members: (ws: string) => ["members", ws] as const,
  boardMembers: (ws: string, board: string) => ["boardMembers", ws, board] as const,
  invitation: (token: string) => ["invitation", token] as const,
  notifications: ["notifications"] as const,
  myWork: ["myWork"] as const,
  dashboard: ["dashboard"] as const,
  boardSearch: (ws: string, board: string, q: string) => ["boardSearch", ws, board, q] as const,
  boardActivity: (ws: string, board: string, filter: string) => ["boardActivity", ws, board, filter] as const,
  savedFilters: (ws: string, board: string) => ["savedFilters", ws, board] as const,
};

/** Back to the sign-in screen, forgetting everything loaded for the person who was signed in. */
export function forget(qc: QueryClient) {
  qc.setQueryData(keys.me, null);
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" && q.queryKey[0] !== "instance" });
}

export function useNotifications(enabled = true) {
  return useQuery({ queryKey: keys.notifications, queryFn: api.notifications, staleTime: 30_000, refetchInterval: 60_000, enabled });
}

export function useMembers(ws: string) {
  return useQuery({ queryKey: keys.members(ws), queryFn: () => api.members(ws), staleTime: 15_000 });
}

export function useBoardMembers(ws: string, board: string) {
  return useQuery({ queryKey: keys.boardMembers(ws, board), queryFn: () => api.boardMembers(ws, board), staleTime: 0 });
}

export function useInvitationPreview(token: string) {
  return useQuery({ queryKey: keys.invitation(token), queryFn: () => api.invitationPreview(token), staleTime: 0, retry: false });
}

export function useInstance() {
  return useQuery({ queryKey: keys.instance, queryFn: api.instance, staleTime: 30_000 });
}

/** The signed-in user, or `null` when there is no valid session. */
export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => {
      try {
        return await api.me();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 5 * 60_000,
    // On the sign-in screen: somebody may have signed in from another tab since.
    refetchOnWindowFocus: (q) => (q.state.data === null ? "always" : false),
  });
}

export function useWorkspaces() {
  return useQuery({ queryKey: keys.workspaces, queryFn: api.workspaces, staleTime: 60_000 });
}

export function useBoards(ws: string, archived = false, q = "") {
  return useQuery({
    queryKey: keys.boards(ws, archived, q),
    queryFn: () => api.boards(ws, { archived, q }),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
}

export function useBoard(ws: string, board: string) {
  return useQuery({ queryKey: keys.board(ws, board), queryFn: () => api.board(ws, board), staleTime: 15_000 });
}

export function useCard(ws: string, board: string, card: string) {
  return useQuery({ queryKey: keys.card(ws, board, card), queryFn: () => api.card(ws, board, card), staleTime: 10_000 });
}
