import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useNavigate, useParams } from "@tanstack/react-router";
import { ArrowLeft, Loader2, Lock, Users } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { useJoinGroup } from "../hooks/useQueries";
import {
  checkPassword,
  exportKeyToBase64,
  isProtectedFragment,
  parseProtectedFragment,
} from "../lib/crypto";

interface SavedGroup {
  groupId: string;
  username: string;
  token: string;
  groupName: string;
  keyBase64: string;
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

export default function GroupJoinPage() {
  const navigate = useNavigate();
  const { token } = useParams({ from: "/group-join/$token" });
  const joinGroup = useJoinGroup();
  const [username, setUsername] = useState("");
  const [isReturning, setIsReturning] = useState(false);
  const [keyBase64, setKeyBase64] = useState<string | null>(null);
  const [keyMissing, setKeyMissing] = useState(false);
  const [isProtected, setIsProtected] = useState(false);
  const [salt, setSalt] = useState("");
  const [verifier, setVerifier] = useState("");
  const [password, setPassword] = useState("");
  const [pwError, setPwError] = useState(false);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    const saved = getSavedGroups().find((g) => g.token === token);
    if (saved) {
      setUsername(saved.username);
      setIsReturning(true);
    }
    // The key (or, in password mode, the salt) travels in the URL fragment and
    // is never sent to the server. Returning members already hold the derived
    // key locally, so they can skip the password prompt.
    const fragment = window.location.hash.slice(1);
    if (fragment && isProtectedFragment(fragment)) {
      const parsed = parseProtectedFragment(fragment);
      if (parsed) {
        setIsProtected(true);
        setSalt(parsed.salt);
        setVerifier(parsed.verifier);
        if (saved?.keyBase64) setKeyBase64(saved.keyBase64);
      } else {
        setKeyMissing(true);
      }
      return;
    }
    const effectiveKey = fragment || saved?.keyBase64 || "";
    if (effectiveKey) {
      setKeyBase64(effectiveKey);
    } else {
      setKeyMissing(true);
    }
  }, [token]);

  const needsPassword = isProtected && !keyBase64;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim()) return;
    let effectiveKey = keyBase64;
    if (needsPassword) {
      if (!password.trim()) {
        setPwError(true);
        return;
      }
      setVerifying(true);
      const derived = await checkPassword(password.trim(), salt, verifier);
      setVerifying(false);
      if (!derived) {
        setPwError(true);
        return;
      }
      effectiveKey = await exportKeyToBase64(derived);
    }
    if (!effectiveKey) return;
    try {
      const groupId = await joinGroup.mutateAsync({
        token,
        username: username.trim(),
      });
      const saved = getSavedGroups().find((g) => g.groupId === groupId);
      saveGroup({
        groupId,
        username: username.trim(),
        token,
        groupName: saved?.groupName ?? "",
        keyBase64: effectiveKey,
      });
      navigate({ to: "/group/$groupId", params: { groupId } });
    } catch {
      // error shown via mutation state
    }
  };

  return (
    <div className="phone-frame grain-overlay">
      <main className="flex flex-col min-h-dvh bg-background">
        {/* Header */}
        <div className="flex items-center gap-3 px-5 pt-12 pb-4 border-b border-border">
          <button
            type="button"
            onClick={() => navigate({ to: "/" })}
            className="text-muted-foreground hover:text-foreground transition-colors p-1 -ml-1"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-muted-foreground" />
            <span className="font-display text-lg font-semibold text-foreground">
              Join Group
            </span>
          </div>
        </div>

        <div className="flex-1 flex flex-col px-5 py-8">
          <motion.form
            onSubmit={handleSubmit}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
            className="flex flex-col gap-6"
          >
            {isReturning && (
              <div className="p-3 bg-card border border-border">
                <p className="font-body text-sm text-foreground">
                  👋 Welcome back!
                </p>
                <p className="font-body text-xs text-muted-foreground mt-1">
                  You've been here before. Confirm your name to re-enter.
                </p>
              </div>
            )}

            {keyMissing && (
              <div className="p-3 bg-card border border-destructive/50">
                <p className="font-body text-sm text-destructive">
                  Encryption key missing
                </p>
                <p className="font-body text-xs text-muted-foreground mt-1">
                  Open the full invite link you were sent — it carries the key
                  needed to read this group.
                </p>
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Label
                htmlFor="username"
                className="font-body text-xs uppercase tracking-wider text-muted-foreground"
              >
                Your Name
              </Label>
              <Input
                id="username"
                data-ocid="group_join.input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Ghost"
                className="bg-card border-border font-body text-foreground placeholder:text-muted-foreground/40 rounded-none h-12"
                maxLength={30}
                autoFocus
              />
            </div>

            {needsPassword && (
              <div className="flex flex-col gap-2">
                <Label
                  htmlFor="group-join-password"
                  className="font-body text-xs uppercase tracking-wider text-muted-foreground flex items-center gap-1.5"
                >
                  <Lock className="w-3 h-3" /> Password
                </Label>
                <Input
                  id="group-join-password"
                  data-ocid="group_join.password_input"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setPwError(false);
                  }}
                  placeholder="Password from the sender"
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  className="bg-card border-border font-mono text-sm text-foreground placeholder:text-muted-foreground/40 rounded-none h-12"
                />
                <p className="font-body text-[10px] text-muted-foreground/60 leading-relaxed">
                  {pwError
                    ? "That password doesn't match this link."
                    : "This group is password-protected. Ask whoever invited you — it was shared separately from the link."}
                </p>
              </div>
            )}

            {joinGroup.isError && (
              <p
                data-ocid="group_join.error_state"
                className="text-sm text-destructive font-body"
              >
                Invalid link or group not found. The link may have changed.
              </p>
            )}

            <button
              type="submit"
              data-ocid="group_join.submit_button"
              disabled={
                joinGroup.isPending ||
                verifying ||
                !username.trim() ||
                (needsPassword ? !password.trim() : !keyBase64)
              }
              className="w-full bg-primary text-primary-foreground font-body text-sm font-medium tracking-wide py-4 h-12 uppercase transition-all hover:bg-primary/90 active:scale-[0.98] disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {verifying ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Checking...
                </>
              ) : joinGroup.isPending ? (
                <>
                  <Loader2
                    data-ocid="group_join.loading_state"
                    className="w-4 h-4 animate-spin"
                  />
                  Joining...
                </>
              ) : isReturning ? (
                "Enter Group"
              ) : (
                "Join Group"
              )}
            </button>
          </motion.form>
        </div>
      </main>
    </div>
  );
}
