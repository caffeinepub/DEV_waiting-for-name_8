import { Input } from "@/components/ui/input";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Clock3,
  Copy,
  Loader2,
  Lock,
  RotateCcw,
  Send,
  Users,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useGetGroupInfo,
  useIncrementalGroupMessages,
  useSendGroupMessage,
} from "../hooks/useQueries";
import { encryptMessage, importEncryptionKey } from "../lib/crypto";

interface SavedGroup {
  groupId: string;
  username: string;
  token: string;
  groupName: string;
  keyBase64: string;
}

type MessageStatus = "sending" | "sent" | "failed" | "received";

interface UIMessage {
  key: string;
  text: string;
  senderId: string;
  timestamp: bigint;
  isOwn: boolean;
  kind: "server" | "pending";
  status: MessageStatus;
  failedDecrypt: boolean;
  tempId?: string;
}

interface PendingMessage {
  tempId: string;
  text: string;
  timestamp: bigint;
  status: "sending" | "sent" | "failed";
}

type RenderItem =
  | { type: "divider"; key: string; label: string }
  | {
      type: "msg";
      key: string;
      msg: UIMessage;
      isFirstOfGroup: boolean;
      isLastOfGroup: boolean;
    };

const PRELOAD_PX = 1200;
const NS_PER_MS = 1_000_000n;
const GROUP_GAP_MIN = 5;

function dayKey(ts: bigint): string {
  return new Date(Number(ts / NS_PER_MS)).toDateString();
}

function dayLabel(ts: bigint): string {
  const d = new Date(Number(ts / NS_PER_MS));
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

function gapMinutes(a: bigint, b: bigint): number {
  return Number((b - a) / NS_PER_MS) / 60000;
}

function formatTime(ts: bigint): string {
  return new Date(Number(ts / NS_PER_MS)).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getSavedGroups(): SavedGroup[] {
  try {
    return JSON.parse(localStorage.getItem("ghostchat_groups") || "[]");
  } catch {
    return [];
  }
}

function saveGroup(group: SavedGroup) {
  const groups = getSavedGroups();
  const existing = groups.findIndex((g) => g.groupId === group.groupId);
  if (existing >= 0) {
    groups[existing] = group;
  } else {
    groups.push(group);
  }
  localStorage.setItem("ghostchat_groups", JSON.stringify(groups));
}

export default function GroupChatPage() {
  const navigate = useNavigate();
  const { groupId } = useParams({ from: "/group/$groupId" });

  const [username, setUsername] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [messageText, setMessageText] = useState("");
  const [linkCopied, setLinkCopied] = useState(false);
  const [cryptoKey, setCryptoKey] = useState<CryptoKey | null>(null);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [showNewBadge, setShowNewBadge] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const prevCount = useRef(0);
  const prevLastKeyRef = useRef<string | null>(null);
  const anchorHeightRef = useRef<number | null>(null);
  const anchorTopRef = useRef(0);
  const didInitialScrollRef = useRef(false);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setShowNewBadge(false);
  }, []);

  // Resolve username + encryption key from localStorage
  useEffect(() => {
    const saved = getSavedGroups().find((g) => g.groupId === groupId);
    if (saved) {
      setUsername(saved.username);
      if (saved.keyBase64) {
        importEncryptionKey(saved.keyBase64)
          .then(setCryptoKey)
          .catch(() => setCryptoKey(null));
      }
    }
  }, [groupId]);

  const isActive = !!username;
  const me = username ?? "";

  // Windowed history: newest page on open, older pages on scroll-up.
  const {
    messages: decrypted,
    loading: messagesLoading,
    loadOlder,
    hasOlder,
    loadingOlder,
    prependCount,
  } = useIncrementalGroupMessages(groupId, cryptoKey);
  const { data: groupInfo } = useGetGroupInfo(groupId, isActive);
  const sendMessage = useSendGroupMessage();

  // Server messages arrive already decrypted + accumulated from the hook.
  const serverMessages = useMemo<UIMessage[]>(
    () =>
      decrypted.map((m) => {
        const isOwn = m.senderId === me;
        return {
          key: `s-${m.id}`,
          text: m.text,
          senderId: m.senderId,
          timestamp: m.timestamp,
          isOwn,
          kind: "server" as const,
          status: (isOwn ? "sent" : "received") as MessageStatus,
          failedDecrypt: m.failed,
        };
      }),
    [decrypted, me],
  );

  // Drop optimistic messages once the canister echoes them back.
  useEffect(() => {
    const ownTexts = serverMessages
      .filter((r) => r.isOwn && !r.failedDecrypt)
      .map((r) => r.text);
    setPending((prev) => {
      if (prev.length === 0) return prev;
      const pool = [...ownTexts];
      const next = prev.filter((m) => {
        const idx = pool.indexOf(m.text);
        if (idx >= 0) {
          pool.splice(idx, 1);
          return false;
        }
        return true;
      });
      return next.length === prev.length ? prev : next;
    });
  }, [serverMessages]);

  const combined = useMemo<UIMessage[]>(() => {
    const optimistic: UIMessage[] = pending.map((m) => ({
      key: `p-${m.tempId}`,
      text: m.text,
      senderId: me,
      timestamp: m.timestamp,
      isOwn: true,
      kind: "pending",
      status: m.status,
      failedDecrypt: false,
      tempId: m.tempId,
    }));
    return [...serverMessages, ...optimistic].sort((a, b) =>
      a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0,
    );
  }, [serverMessages, pending, me]);

  const items = useMemo<RenderItem[]>(() => {
    const out: RenderItem[] = [];
    let lastDay: string | null = null;
    for (let i = 0; i < combined.length; i++) {
      const msg = combined[i];
      const prev = combined[i - 1];
      const next = combined[i + 1];
      const day = dayKey(msg.timestamp);
      if (day !== lastDay) {
        out.push({
          type: "divider",
          key: `div-${day}-${i}`,
          label: dayLabel(msg.timestamp),
        });
        lastDay = day;
      }
      const sameAsPrev =
        !!prev &&
        prev.senderId === msg.senderId &&
        dayKey(prev.timestamp) === day &&
        gapMinutes(prev.timestamp, msg.timestamp) < GROUP_GAP_MIN;
      const sameAsNext =
        !!next &&
        next.senderId === msg.senderId &&
        dayKey(next.timestamp) === day &&
        gapMinutes(msg.timestamp, next.timestamp) < GROUP_GAP_MIN;
      out.push({
        type: "msg",
        key: msg.key,
        msg,
        isFirstOfGroup: !sameAsPrev,
        isLastOfGroup: !sameAsNext,
      });
    }
    return out;
  }, [combined]);

  // Preserve scroll position when older messages are prepended.
  useLayoutEffect(() => {
    if (prependCount === 0) return;
    const el = scrollRef.current;
    if (el && anchorHeightRef.current != null) {
      const delta = el.scrollHeight - anchorHeightRef.current;
      if (delta > 0) el.scrollTop = anchorTopRef.current + delta;
      anchorHeightRef.current = null;
    }
  }, [prependCount]);

  // Jump to newest on first load; surface a pill if a new message arrives
  // while the user is reading older history instead of yanking the view.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const last = combined[combined.length - 1];
    const lastKey = last ? last.key : null;
    const grew = combined.length > prevCount.current;
    const bottomChanged = lastKey !== prevLastKeyRef.current;
    prevCount.current = combined.length;
    prevLastKeyRef.current = lastKey;
    if (!el || combined.length === 0) return;
    if (!didInitialScrollRef.current) {
      el.scrollTop = el.scrollHeight;
      didInitialScrollRef.current = true;
      return;
    }
    if (grew && bottomChanged) {
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
      if (nearBottom) el.scrollTop = el.scrollHeight;
      else if (last && !last.isOwn) setShowNewBadge(true);
    }
  }, [combined]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 160) {
      setShowNewBadge(false);
    }
    if (hasOlder && !loadingOlder && el.scrollTop < PRELOAD_PX) {
      anchorHeightRef.current = el.scrollHeight;
      anchorTopRef.current = el.scrollTop;
      loadOlder();
    }
  }, [hasOlder, loadingOlder, loadOlder]);

  const deliver = useCallback(
    async (tempId: string, text: string) => {
      if (!cryptoKey || !username) return;
      setPending((p) =>
        p.map((m) => (m.tempId === tempId ? { ...m, status: "sending" } : m)),
      );
      try {
        const ciphertext = await encryptMessage(text, cryptoKey);
        await sendMessage.mutateAsync({ groupId, username, content: ciphertext });
        setPending((p) =>
          p.map((m) => (m.tempId === tempId ? { ...m, status: "sent" } : m)),
        );
      } catch {
        setPending((p) =>
          p.map((m) => (m.tempId === tempId ? { ...m, status: "failed" } : m)),
        );
      }
    },
    [cryptoKey, username, groupId, sendMessage],
  );

  const resetComposer = useCallback(() => {
    setMessageText("");
    if (inputRef.current) inputRef.current.style.height = "auto";
  }, []);

  const handleSend = useCallback(async () => {
    const text = messageText.trim();
    if (!text || !cryptoKey || !username || sending) return;
    setSending(true);
    const tempId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setPending((p) => [
      ...p,
      {
        tempId,
        text,
        timestamp: BigInt(Date.now()) * NS_PER_MS,
        status: "sending",
      },
    ]);
    resetComposer();
    setSending(false);
    inputRef.current?.focus();
    await deliver(tempId, text);
  }, [messageText, cryptoKey, username, sending, deliver, resetComposer]);

  const autoGrow = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, []);

  const handleNameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!nameInput.trim()) return;
    const saved = getSavedGroups().find((g) => g.groupId === groupId);
    saveGroup({
      groupId,
      username: nameInput.trim(),
      token: saved?.token ?? "",
      groupName: saved?.groupName ?? groupInfo?.name ?? "",
      keyBase64: saved?.keyBase64 ?? "",
    });
    setUsername(nameInput.trim());
  };

  const handleCopyLink = async () => {
    const saved = getSavedGroups().find((g) => g.groupId === groupId);
    const token = saved?.token;
    if (!token) return;
    const link = `${window.location.origin}/group-join/${token}#${
      saved?.keyBase64 ?? ""
    }`;
    await navigator.clipboard.writeText(link);
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2000);
  };

  // Name entry overlay
  if (!username) {
    return (
      <div className="phone-frame grain-overlay">
        <main className="flex flex-col min-h-dvh bg-background">
          <div className="flex items-center gap-3 px-5 pt-12 pb-4 border-b border-border">
            <button
              type="button"
              onClick={() => navigate({ to: "/" })}
              className="text-muted-foreground hover:text-foreground transition-colors p-1 -ml-1"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <span className="font-display text-lg font-semibold text-foreground">
              Group Chat
            </span>
          </div>
          <div className="flex-1 flex flex-col justify-center px-5 py-8">
            <motion.form
              onSubmit={handleNameSubmit}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4 }}
              className="flex flex-col gap-5"
            >
              <p className="font-body text-sm text-muted-foreground">
                Enter your name to participate in this group.
              </p>
              <Input
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="Your name"
                className="bg-card border-border font-body text-foreground placeholder:text-muted-foreground/40 rounded-none h-12"
                autoFocus
              />
              <button
                type="submit"
                disabled={!nameInput.trim()}
                className="w-full bg-primary text-primary-foreground font-body text-sm font-medium tracking-wide h-12 uppercase transition-all hover:bg-primary/90 active:scale-[0.98] disabled:opacity-50"
              >
                Enter
              </button>
            </motion.form>
          </div>
        </main>
      </div>
    );
  }

  const isEmpty = !messagesLoading && !!cryptoKey && combined.length === 0;

  return (
    <div className="phone-frame grain-overlay">
      <main className="flex flex-col h-dvh bg-background">
        {/* Header */}
        <header className="flex items-center gap-3 px-4 py-3 border-b border-border bg-background/80 backdrop-blur-md shrink-0">
          <button
            type="button"
            onClick={() => navigate({ to: "/" })}
            className="flex items-center justify-center h-10 w-10 -ml-2 text-muted-foreground hover:text-foreground transition-colors"
            aria-label="Back"
          >
            <ArrowLeft size={20} strokeWidth={1.5} />
          </button>

          <div className="w-9 h-9 bg-card border border-border flex items-center justify-center shrink-0">
            <Users size={16} strokeWidth={1.5} className="text-foreground" />
          </div>

          <div className="flex-1 min-w-0">
            <h1 className="font-display text-[15px] font-semibold tracking-tight truncate leading-none">
              {groupInfo?.name ?? "Group"}
            </h1>
            <div className="flex items-center gap-1.5 mt-1">
              <Users size={10} className="text-muted-foreground shrink-0" />
              <span className="text-[10px] text-muted-foreground tracking-widest uppercase">
                {groupInfo?.participants?.length ?? 0} members
              </span>
              <Lock
                size={10}
                className="text-muted-foreground/70 shrink-0 ml-1"
              />
            </div>
          </div>

          <button
            type="button"
            data-ocid="group_chat.share_button"
            onClick={handleCopyLink}
            className="flex items-center gap-1.5 text-[10px] text-muted-foreground hover:text-foreground transition-colors px-2.5 py-2 border border-border tracking-widest uppercase"
          >
            <Copy size={12} />
            {linkCopied ? "Copied" : "Share"}
          </button>
        </header>

        {/* Messages */}
        <div className="relative flex-1 min-h-0 flex flex-col">
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            data-ocid="group_chat.list"
            className="flex-1 overflow-y-auto overscroll-contain"
            style={{ scrollbarWidth: "thin" }}
          >
            <div className="px-4 py-4 min-h-full flex flex-col justify-end">
              {hasOlder && (
                <div className="flex justify-center py-2 h-8 shrink-0">
                  {loadingOlder && (
                    <Loader2
                      size={14}
                      className="animate-spin text-muted-foreground/50"
                    />
                  )}
                </div>
              )}

              {(messagesLoading || !cryptoKey) && combined.length === 0 && (
                <div
                  data-ocid="group_chat.loading_state"
                  className="flex justify-center items-center py-16"
                >
                  {!cryptoKey && !messagesLoading ? (
                    <div className="flex flex-col items-center gap-2 text-center px-8">
                      <Users className="w-8 h-8 text-muted-foreground/30" />
                      <p className="font-body text-sm text-muted-foreground">
                        Encryption key missing
                      </p>
                      <p className="font-body text-xs text-muted-foreground/60">
                        Re-open this group from its invite link to read messages.
                      </p>
                    </div>
                  ) : (
                    <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
                  )}
                </div>
              )}

              {isEmpty && (
                <div
                  data-ocid="group_chat.empty_state"
                  className="flex flex-col items-center justify-center py-16 gap-2 text-center px-8"
                >
                  <Users className="w-8 h-8 text-muted-foreground/30" />
                  <p className="font-body text-sm text-muted-foreground">
                    No messages yet
                  </p>
                  <p className="font-body text-xs text-muted-foreground/60">
                    Be the first to say hello
                  </p>
                </div>
              )}

              <AnimatePresence initial={false}>
                {items.map((item, idx) =>
                  item.type === "divider" ? (
                    <div
                      key={item.key}
                      className="flex items-center gap-3 my-5 select-none"
                    >
                      <span className="h-px flex-1 bg-border" />
                      <span className="text-[9px] text-muted-foreground/70 tracking-widest uppercase">
                        {item.label}
                      </span>
                      <span className="h-px flex-1 bg-border" />
                    </div>
                  ) : (
                    <motion.div
                      key={item.key}
                      data-ocid={`group_chat.item.${idx + 1}`}
                      layout="position"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.16, ease: "easeOut" }}
                      className={`flex flex-col ${
                        item.msg.isOwn ? "items-end" : "items-start"
                      } ${item.isFirstOfGroup ? "mt-3" : "mt-0.5"}`}
                    >
                      {!item.msg.isOwn && item.isFirstOfGroup && (
                        <span className="text-[9px] text-muted-foreground/60 mb-1 ml-0.5 tracking-widest uppercase">
                          {item.msg.senderId}
                        </span>
                      )}

                      <div
                        className={`max-w-[82%] px-3.5 py-2 shadow-xs ${
                          item.msg.isOwn
                            ? "bg-foreground text-background"
                            : "bg-card text-foreground border border-border"
                        } ${item.msg.failedDecrypt ? "opacity-60 italic" : ""} ${
                          item.msg.status === "failed"
                            ? "ring-1 ring-destructive/60"
                            : ""
                        }`}
                      >
                        <p className="text-[15px] leading-snug break-words whitespace-pre-wrap">
                          {item.msg.text}
                        </p>
                      </div>

                      {item.isLastOfGroup && (
                        <div
                          className={`flex items-center gap-1 mt-1 px-0.5 ${
                            item.msg.isOwn ? "flex-row-reverse" : ""
                          }`}
                        >
                          <span className="text-[9px] text-muted-foreground/45 tabular-nums">
                            {formatTime(item.msg.timestamp)}
                          </span>
                          {item.msg.isOwn && item.msg.status === "sending" && (
                            <Clock3 size={10} className="text-muted-foreground/45" />
                          )}
                          {item.msg.isOwn && item.msg.status === "sent" && (
                            <Check size={11} className="text-muted-foreground/60" />
                          )}
                          {item.msg.isOwn && item.msg.status === "failed" && (
                            <button
                              type="button"
                              onClick={() =>
                                item.msg.tempId &&
                                deliver(item.msg.tempId, item.msg.text)
                              }
                              className="flex items-center gap-1 text-[9px] text-destructive tracking-wide uppercase hover:opacity-80"
                            >
                              <RotateCcw size={10} /> Retry
                            </button>
                          )}
                        </div>
                      )}
                    </motion.div>
                  ),
                )}
              </AnimatePresence>

              <div ref={messagesEndRef} className="h-1" />
            </div>
          </div>

          {showNewBadge && (
            <button
              type="button"
              data-ocid="group_chat.new_message_pill"
              onClick={scrollToBottom}
              className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 bg-foreground text-background px-3 py-1.5 shadow-md text-[10px] tracking-widest uppercase hover:opacity-90 active:scale-95 transition-all"
            >
              <ChevronDown size={12} /> New message
            </button>
          )}
        </div>

        {/* Composer */}
        <div className="shrink-0 border-t border-border bg-background/80 backdrop-blur-md chat-input-bar pt-3">
          <div className="flex items-end gap-2">
            <div className="flex-1 flex items-center bg-card border border-border focus-within:border-foreground/40 transition-colors">
              <textarea
                ref={inputRef}
                data-ocid="group_chat.input"
                rows={1}
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                onInput={autoGrow}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder="Message"
                autoComplete="off"
                disabled={!cryptoKey}
                className="flex-1 resize-none bg-transparent text-foreground px-4 py-3 text-[15px] font-body placeholder:text-muted-foreground/30 focus:outline-none disabled:opacity-50 max-h-[132px] leading-snug"
              />
            </div>
            <button
              type="button"
              data-ocid="group_chat.submit_button"
              onClick={handleSend}
              disabled={!messageText.trim() || !cryptoKey}
              aria-label="Send message"
              className="w-12 h-12 flex items-center justify-center bg-primary text-primary-foreground hover:bg-primary/90 active:scale-95 transition-all disabled:opacity-25 disabled:cursor-not-allowed shrink-0"
            >
              <Send size={16} strokeWidth={1.5} />
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
