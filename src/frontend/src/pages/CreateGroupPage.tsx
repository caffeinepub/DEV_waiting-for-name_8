import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Lock,
  RefreshCw,
  Users,
} from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { useCreateGroup } from "../hooks/useQueries";
import {
  buildProtectedFragment,
  deriveKeyFromPassword,
  exportKeyToBase64,
  generateEncryptionKey,
  generatePassword,
  generateSalt,
  makeVerifier,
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

export default function CreateGroupPage() {
  const navigate = useNavigate();
  const createGroup = useCreateGroup();
  const [groupName, setGroupName] = useState("");
  const [username, setUsername] = useState("");
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState("");
  const [pwCopied, setPwCopied] = useState(false);
  const [result, setResult] = useState<{
    groupId: string;
    token: string;
    groupName: string;
    fragment: string;
    password: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const inviteLink = result
    ? `${window.location.origin}/group-join/${result.token}#${result.fragment}`
    : "";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupName.trim() || !username.trim()) return;
    if (usePassword && !password.trim()) return;
    try {
      const [groupId, token] = await createGroup.mutateAsync({
        groupName: groupName.trim(),
        username: username.trim(),
      });
      let keyBase64: string;
      let fragment: string;
      if (usePassword) {
        const salt = generateSalt();
        const derived = await deriveKeyFromPassword(password.trim(), salt);
        keyBase64 = await exportKeyToBase64(derived);
        const verifier = await makeVerifier(derived);
        fragment = buildProtectedFragment(salt, verifier);
      } else {
        keyBase64 = await generateEncryptionKey();
        fragment = keyBase64;
      }
      saveGroup({
        groupId,
        username: username.trim(),
        token,
        groupName: groupName.trim(),
        keyBase64,
      });
      setResult({
        groupId,
        token,
        groupName: groupName.trim(),
        fragment,
        password: usePassword ? password.trim() : "",
      });
    } catch {
      // error handled by mutation state
    }
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(inviteLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleCopyPassword = async () => {
    if (!result?.password) return;
    await navigator.clipboard.writeText(result.password);
    setPwCopied(true);
    setTimeout(() => setPwCopied(false), 2000);
  };

  const handleOpenGroup = () => {
    if (!result) return;
    navigate({ to: "/group/$groupId", params: { groupId: result.groupId } });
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
              New Group
            </span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-6">
          {!result ? (
            <motion.form
              onSubmit={handleSubmit}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4 }}
              className="flex flex-col gap-6"
            >
              <p className="text-sm text-muted-foreground font-body">
                Create a group chat. Share the invite link — anyone with it can
                join anytime.
              </p>

              <div className="flex flex-col gap-2">
                <Label
                  htmlFor="group-name"
                  className="font-body text-xs uppercase tracking-wider text-muted-foreground"
                >
                  Group Name
                </Label>
                <Input
                  id="group-name"
                  data-ocid="create_group.input"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  placeholder="My Group"
                  className="bg-card border-border font-body text-foreground placeholder:text-muted-foreground/40 rounded-none h-12"
                  maxLength={50}
                  autoFocus
                />
              </div>

              <div className="flex flex-col gap-2">
                <Label
                  htmlFor="username"
                  className="font-body text-xs uppercase tracking-wider text-muted-foreground"
                >
                  Your Name
                </Label>
                <Input
                  id="username"
                  data-ocid="create_group.username_input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Ghost"
                  className="bg-card border-border font-body text-foreground placeholder:text-muted-foreground/40 rounded-none h-12"
                  maxLength={30}
                />
              </div>

              <div className="flex flex-col gap-2">
                <label className="flex items-center gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-ocid="create_group.password_toggle"
                    checked={usePassword}
                    onChange={(e) => setUsePassword(e.target.checked)}
                    className="w-4 h-4 accent-foreground"
                  />
                  <span className="font-body text-xs text-foreground flex items-center gap-1.5">
                    <Lock size={12} className="text-muted-foreground" />
                    Protect with a password
                  </span>
                </label>
                {usePassword && (
                  <div className="flex flex-col gap-2">
                    <div className="flex gap-2">
                      <Input
                        data-ocid="create_group.password_input"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Enter or generate"
                        autoComplete="off"
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        className="flex-1 min-w-0 bg-card border-border font-mono text-xs text-foreground placeholder:text-muted-foreground/40 rounded-none h-11"
                      />
                      <button
                        type="button"
                        onClick={() => setPassword(generatePassword())}
                        aria-label="Generate password"
                        className="shrink-0 flex items-center gap-1.5 border border-border px-3 text-[10px] tracking-widest uppercase text-muted-foreground hover:text-foreground hover:border-foreground/50 transition-colors"
                      >
                        <RefreshCw size={12} /> Generate
                      </button>
                    </div>
                    <p className="font-body text-[10px] text-muted-foreground/60 leading-relaxed">
                      Everyone joining needs this password in addition to the
                      link. Never stored or sent to the server. Share it
                      separately — there is no recovery if it's lost.
                    </p>
                  </div>
                )}
              </div>

              {createGroup.isError && (
                <p className="text-sm text-destructive font-body">
                  Failed to create group. Please try again.
                </p>
              )}

              <Button
                type="submit"
                data-ocid="create_group.submit_button"
                disabled={
                  createGroup.isPending ||
                  !groupName.trim() ||
                  !username.trim() ||
                  (usePassword && !password.trim())
                }
                className="w-full bg-primary text-primary-foreground font-body text-sm font-medium tracking-wide py-4 h-12 rounded-none uppercase transition-all hover:bg-primary/90 active:scale-[0.98]"
              >
                {createGroup.isPending ? "Creating..." : "Create Group"}
              </Button>
            </motion.form>
          ) : (
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4 }}
              className="flex flex-col gap-6"
            >
              <div className="flex flex-col gap-1">
                <h2 className="font-display text-2xl font-semibold text-foreground">
                  {result.groupName}
                </h2>
                <p className="text-sm text-muted-foreground font-body">
                  Group created successfully
                </p>
              </div>

              <div className="flex flex-col gap-3 p-4 bg-card border border-border">
                <p className="font-body text-xs uppercase tracking-wider text-muted-foreground">
                  Permanent Invite Link
                </p>
                <p className="font-body text-sm text-foreground break-all leading-relaxed">
                  {inviteLink}
                </p>
                <button
                  type="button"
                  data-ocid="create_group.copy_button"
                  onClick={handleCopy}
                  className="flex items-center gap-2 text-sm font-body text-muted-foreground hover:text-foreground transition-colors mt-1"
                >
                  {copied ? (
                    <>
                      <Check className="w-4 h-4 text-primary" />
                      <span className="text-primary">Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Copy Link</span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex flex-col gap-2 p-3 bg-muted/30 border border-border">
                <p className="font-body text-xs text-muted-foreground">
                  ⚠️ Save this link — it's the only way back to this group
                </p>
              </div>

              {result.password && (
                <div className="flex flex-col gap-3 p-4 bg-card border border-border">
                  <p className="font-body text-xs uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Lock className="w-3 h-3" /> Password — share separately
                  </p>
                  <p className="font-mono text-sm text-foreground break-all leading-relaxed">
                    {result.password}
                  </p>
                  <button
                    type="button"
                    data-ocid="create_group.copy_password_button"
                    onClick={handleCopyPassword}
                    className="flex items-center gap-2 text-sm font-body text-muted-foreground hover:text-foreground transition-colors mt-1"
                  >
                    {pwCopied ? (
                      <>
                        <Check className="w-4 h-4 text-primary" />
                        <span className="text-primary">Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        <span>Copy Password</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              <Button
                type="button"
                data-ocid="create_group.open_group_button"
                onClick={handleOpenGroup}
                className="w-full bg-primary text-primary-foreground font-body text-sm font-medium tracking-wide h-12 rounded-none uppercase transition-all hover:bg-primary/90 active:scale-[0.98] flex items-center justify-center gap-2"
              >
                <ExternalLink className="w-4 h-4" />
                Open Group
              </Button>
            </motion.div>
          )}
        </div>
      </main>
    </div>
  );
}
