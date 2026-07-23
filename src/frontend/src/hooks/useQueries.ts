import { useActor } from "@caffeineai/core-infrastructure";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { createActor } from "../backend";
import { decryptMessage } from "../lib/crypto";

export function useCreateChat() {
  const { actor } = useActor(createActor);
  return useMutation({
    mutationFn: async (username: string) => {
      if (!actor) throw new Error("Actor not ready");
      return actor.createChat(username);
    },
  });
}

export function useCheckInviteToken(token: string) {
  const { actor, isFetching } = useActor(createActor);
  return useQuery({
    queryKey: ["checkToken", token],
    queryFn: async () => {
      if (!actor) return false;
      return actor.checkInviteToken(token);
    },
    enabled: !!actor && !isFetching && !!token,
    retry: false,
  });
}

export function useJoinChat() {
  const { actor } = useActor(createActor);
  return useMutation({
    mutationFn: async ({
      token,
      username,
    }: { token: string; username: string }) => {
      if (!actor) throw new Error("Actor not ready");
      return actor.joinChat(token, username);
    },
  });
}

export function useGetMessages(
  chatId: string,
  username: string,
  enabled: boolean,
) {
  const { actor, isFetching } = useActor(createActor);
  return useQuery({
    queryKey: ["messages", chatId, username],
    queryFn: async () => {
      if (!actor) return [];
      return actor.getMessages(chatId, username);
    },
    enabled: !!actor && !isFetching && enabled && !!chatId && !!username,
    refetchInterval: 2000,
    staleTime: 0,
  });
}

export function useGetChatInfo(
  chatId: string,
  username: string,
  enabled: boolean,
) {
  const { actor, isFetching } = useActor(createActor);
  return useQuery({
    queryKey: ["chatInfo", chatId],
    queryFn: async () => {
      if (!actor) return null;
      return actor.getChatInfo(chatId, username);
    },
    enabled: !!actor && !isFetching && enabled && !!chatId && !!username,
    refetchInterval: 5000,
  });
}

export function useSendMessage() {
  const { actor } = useActor(createActor);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      chatId,
      username,
      ciphertext,
    }: { chatId: string; username: string; ciphertext: string }) => {
      if (!actor) throw new Error("Actor not ready");
      return actor.sendMessage(chatId, username, ciphertext);
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: ["messages", variables.chatId],
      });
    },
  });
}

// Group hooks

export function useCreateGroup() {
  const { actor } = useActor(createActor);
  return useMutation({
    mutationFn: async ({
      groupName,
      username,
    }: { groupName: string; username: string }) => {
      if (!actor) throw new Error("Actor not ready");
      return actor.createGroup(groupName, username);
    },
  });
}

export function useJoinGroup() {
  const { actor } = useActor(createActor);
  return useMutation({
    mutationFn: async ({
      token,
      username,
    }: { token: string; username: string }) => {
      if (!actor) throw new Error("Actor not ready");
      return actor.joinGroup(token, username);
    },
  });
}

export function useSendGroupMessage() {
  const { actor } = useActor(createActor);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      groupId,
      username,
      content,
    }: { groupId: string; username: string; content: string }) => {
      if (!actor) throw new Error("Actor not ready");
      return actor.sendGroupMessage(groupId, username, content);
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: ["groupMessages", variables.groupId],
      });
    },
  });
}

export function useGetGroupMessages(groupId: string, enabled: boolean) {
  const { actor, isFetching } = useActor(createActor);
  return useQuery({
    queryKey: ["groupMessages", groupId],
    queryFn: async () => {
      if (!actor) return [];
      return actor.getGroupMessages(groupId);
    },
    enabled: !!actor && !isFetching && enabled && !!groupId,
    refetchInterval: 2000,
    staleTime: 0,
  });
}

export function useGetGroupInfo(groupId: string, enabled: boolean) {
  const { actor, isFetching } = useActor(createActor);
  return useQuery({
    queryKey: ["groupInfo", groupId],
    queryFn: async () => {
      if (!actor) return null;
      return actor.getGroupInfo(groupId);
    },
    enabled: !!actor && !isFetching && enabled && !!groupId,
    refetchInterval: 5000,
  });
}

// Leave / destroy hooks

export function useLeaveChat() {
  const { actor } = useActor(createActor);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      chatId,
      username,
    }: { chatId: string; username: string }) => {
      if (!actor) throw new Error("Actor not ready");
      return actor.leaveChat(chatId, username);
    },
    onSuccess: (_data, variables) => {
      queryClient.removeQueries({ queryKey: ["messages", variables.chatId] });
      queryClient.removeQueries({ queryKey: ["chatInfo", variables.chatId] });
    },
  });
}

export function useLeaveGroup() {
  const { actor } = useActor(createActor);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      groupId,
      username,
    }: { groupId: string; username: string }) => {
      if (!actor) throw new Error("Actor not ready");
      return actor.leaveGroup(groupId, username);
    },
    onSuccess: (_data, variables) => {
      queryClient.removeQueries({ queryKey: ["groupMessages", variables.groupId] });
      queryClient.removeQueries({ queryKey: ["groupInfo", variables.groupId] });
    },
  });
}

// --- Windowed message loading (reverse pagination) ------------------------
// History can be arbitrarily long, so we never load it all at once. We keep a
// contiguous window [low, high) of message indices in local state:
//   - on open we load the newest page (the tail) and jump to the bottom,
//   - forward polling appends brand-new messages at the high end,
//   - loadOlder() prepends the previous page at the low end (scroll-up).
// This keeps every call small (cheap cycles, under the 2MB reply limit) while
// the whole history stays reachable by scrolling.

const POLL_INTERVAL_MS = 2500;
const PAGE_SIZE = 40;
const FORWARD_LIMIT = 200;

export interface DecryptedServerMessage {
  id: string;
  text: string;
  senderId: string;
  timestamp: bigint;
  failed: boolean;
}

interface RawMessage {
  id: string;
  senderId: string;
  timestamp: bigint;
  ciphertext?: string;
  content?: string;
}

export function usePaginatedMessages(
  kind: "chat" | "group",
  id: string,
  username: string,
  cryptoKey: CryptoKey | null,
) {
  const { actor } = useActor(createActor);
  const [messages, setMessages] = useState<DecryptedServerMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [prependCount, setPrependCount] = useState(0);

  const lowRef = useRef(0);
  const highRef = useRef(0);
  const lastKeyRef = useRef<string | null>(null);
  const initializedRef = useRef(false);
  const loadingOlderRef = useRef(false);

  const fetchRange = useCallback(
    async (
      offset: number,
      limit: number,
    ): Promise<{ messages: RawMessage[]; total: number } | null> => {
      if (!actor) return null;
      const res =
        kind === "chat"
          ? await actor.getMessagesRange(id, username, BigInt(offset), BigInt(limit))
          : await actor.getGroupMessagesRange(id, BigInt(offset), BigInt(limit));
      return { messages: res.messages as RawMessage[], total: Number(res.total) };
    },
    [actor, id, username, kind],
  );

  const decryptRaw = useCallback(
    async (m: RawMessage): Promise<DecryptedServerMessage> => {
      const cipher = kind === "chat" ? m.ciphertext : m.content;
      if (!cryptoKey || cipher === undefined) {
        return {
          id: m.id,
          text: "Could not decrypt this message.",
          senderId: m.senderId,
          timestamp: m.timestamp,
          failed: true,
        };
      }
      try {
        const text = await decryptMessage(cipher, cryptoKey);
        return { id: m.id, text, senderId: m.senderId, timestamp: m.timestamp, failed: false };
      } catch {
        return {
          id: m.id,
          text: "Could not decrypt this message.",
          senderId: m.senderId,
          timestamp: m.timestamp,
          failed: true,
        };
      }
    },
    [cryptoKey, kind],
  );

  useEffect(() => {
    // Reset everything only when the conversation actually changes.
    if (lastKeyRef.current !== id) {
      lastKeyRef.current = id;
      lowRef.current = 0;
      highRef.current = 0;
      initializedRef.current = false;
      loadingOlderRef.current = false;
      setMessages([]);
      setHasOlder(false);
      setLoadingOlder(false);
      setLoading(true);
    }
    if (!actor || !cryptoKey || !id || (kind === "chat" && !username)) return;

    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const init = async () => {
      const meta = await fetchRange(0, 0);
      if (!active || !meta) return;
      const total = meta.total;
      const low = Math.max(0, total - PAGE_SIZE);
      const page = await fetchRange(low, total - low);
      if (!active || !page) return;
      const decrypted = await Promise.all(page.messages.map(decryptRaw));
      if (!active) return;
      lowRef.current = low;
      highRef.current = total;
      setMessages(decrypted);
      setHasOlder(low > 0);
      setLoading(false);
      initializedRef.current = true;
    };

    const pollForward = async () => {
      const r = await fetchRange(highRef.current, FORWARD_LIMIT);
      if (!active || !r) return;
      if (r.messages.length > 0) {
        const decrypted = await Promise.all(r.messages.map(decryptRaw));
        if (!active) return;
        highRef.current += r.messages.length;
        setMessages((prev) => [...prev, ...decrypted]);
      }
    };

    const loop = async () => {
      try {
        if (!initializedRef.current) await init();
        else await pollForward();
      } catch {
        // transient error - retry on the next tick
      } finally {
        if (active) timer = setTimeout(loop, POLL_INTERVAL_MS);
      }
    };

    loop();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [actor, cryptoKey, id, username, kind, fetchRange, decryptRaw]);

  const loadOlder = useCallback(async () => {
    if (loadingOlderRef.current) return;
    const low = lowRef.current;
    if (low <= 0) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const newLow = Math.max(0, low - PAGE_SIZE);
      const r = await fetchRange(newLow, low - newLow);
      if (r && r.messages.length > 0) {
        const decrypted = await Promise.all(r.messages.map(decryptRaw));
        lowRef.current = newLow;
        setMessages((prev) => [...decrypted, ...prev]);
        setHasOlder(newLow > 0);
        setPrependCount((c) => c + 1);
      } else {
        setHasOlder(false);
      }
    } catch {
      // ignore - another scroll will retry
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [fetchRange, decryptRaw]);

  return { messages, loading, loadOlder, hasOlder, loadingOlder, prependCount };
}

export function useIncrementalChatMessages(
  chatId: string,
  username: string,
  cryptoKey: CryptoKey | null,
) {
  return usePaginatedMessages("chat", chatId, username, cryptoKey);
}

export function useIncrementalGroupMessages(
  groupId: string,
  cryptoKey: CryptoKey | null,
) {
  return usePaginatedMessages("group", groupId, "", cryptoKey);
}
