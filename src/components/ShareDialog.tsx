import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, Copy, Layers, Loader2, Lock, Share, Star } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

export type ShareScope = "trip" | "theme";

interface ShareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "choose": what to share (from one open theme of several); "link": the link itself. */
  step: "choose" | "link";
  /** What the link shares: every written-out theme, or the one on screen. */
  scope: ShareScope;
  /** Picks what to share; makes (or fetches) that link. */
  onChoose: (scope: ShareScope) => void;
  /** The link. Null while it's being created. */
  url: string | null;
  /** The theme on screen, as the switcher shows it ("🌿 Slow Lisbon"). */
  themeLabel: string;
  /** Whether the theme on screen is written out and can be shared on its own. */
  themeReady: boolean;
  /** How many themes the trip has, and how many are written out (a whole-trip link carries those). */
  themeCount: number;
  readyCount: number;
  /** The first name friends see: "<name> wants your take." */
  organizerName: string;
  onOrganizerNameChange: (name: string) => Promise<void>;
  /** The theme has locked days/bookings — friends see them locked too. */
  hasLockedContent: boolean;
  onStopSharing: () => Promise<void>;
}

// "Rally the crew": share the trip with the group for their take. Either every
// option in one link (friends compare them, pick a favorite and weigh in on
// each) or one theme on its own. Friends open it on their phone, give a first
// name and react, and the organizer turns that into the next version.
export function ShareDialog({
  open, onOpenChange, step, scope, onChoose, url, themeLabel, themeReady, themeCount, readyCount,
  organizerName, onOrganizerNameChange, hasLockedContent, onStopSharing,
}: ShareDialogProps) {
  const [copied, setCopied] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [name, setName] = useState(organizerName);
  const canNativeShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  useEffect(() => { setName(organizerName); }, [organizerName, open]);

  const wholeTrip = scope === "trip";
  const ask = `${organizerName ? `${organizerName} wants` : "I want"} your take on ${wholeTrip ? `${readyCount} ways to do this trip` : "this trip"}`;
  const stillWriting = themeCount - readyCount;

  const handleCopy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: "Couldn't copy", description: "Select the link and copy it instead" });
    }
  };

  const handleNativeShare = async () => {
    if (!url) return;
    try {
      await navigator.share({ title: ask, text: `${ask} 👀`, url });
    } catch { /* dismissed */ }
  };

  const commitName = async () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === organizerName) { setName(organizerName); return; }
    try {
      await onOrganizerNameChange(trimmed);
    } catch {
      setName(organizerName);
      toast({ title: "Couldn't change your name", description: "Please try again", variant: "destructive" });
    }
  };

  const handleStop = async () => {
    setStopping(true);
    try {
      await onStopSharing();
      onOpenChange(false);
      toast({ title: "Link turned off", description: "Anyone with the old link can no longer open it" });
    } catch {
      toast({ title: "Couldn't turn off the link", description: "Please try again", variant: "destructive" });
    } finally {
      setStopping(false);
    }
  };

  if (step === "choose") {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="text-center">
            <DialogTitle className="text-2xl font-display font-normal text-foreground">
              Rally the crew
            </DialogTitle>
            <DialogDescription>What should your group weigh in on?</DialogDescription>
          </DialogHeader>
          <div className="space-y-2.5 pt-1">
            <ScopeOption
              icon={<Layers className="h-5 w-5" />}
              title={`All ${themeCount} options`}
              body="They compare every option side by side, pick a favorite and say what they'd change in each."
              note={stillWriting > 0
                ? `${stillWriting} still being written. ${stillWriting === 1 ? "It joins" : "They join"} the link on ${stillWriting === 1 ? "its" : "their"} own once done.`
                : undefined}
              disabled={readyCount === 0}
              onClick={() => onChoose("trip")}
            />
            <ScopeOption
              icon={<Star className="h-5 w-5" />}
              title={`Just ${themeLabel}`}
              body="They weigh in on this one plan: what they love, and what they'd change."
              note={themeReady ? undefined : "Still being written. Share it once it's done."}
              disabled={!themeReady}
              onClick={() => onChoose("theme")}
            />
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-center">
          <DialogTitle className="text-2xl font-display font-normal text-foreground">
            Rally the crew
          </DialogTitle>
          <DialogDescription>
            {wholeTrip ? (
              <>
                Send all {readyCount} options to your group. They open it on their phone, add a first name,
                compare the options side by side, pick a favorite and tell you what they'd change. No account needed.
              </>
            ) : (
              <>
                Send {themeLabel} to your group. They open it on their phone, add a first name and tell you
                what they love and what they'd change. No account needed.
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-1">
          <div className="flex gap-2">
            <Input
              readOnly
              value={url ?? "Creating link…"}
              onFocus={e => e.currentTarget.select()}
              aria-label="Share link"
              className="font-mono text-xs"
            />
            <Button onClick={handleCopy} disabled={!url} className="shrink-0 gap-1.5">
              {!url
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>

          {canNativeShare && (
            <Button variant="outline" className="w-full gap-2" onClick={handleNativeShare} disabled={!url}>
              <Share className="w-4 h-4" />
              Send to the group chat
            </Button>
          )}

          <div className="space-y-1.5">
            <label htmlFor="organizer-name" className="text-sm font-medium text-foreground">
              Your name on the invite
            </label>
            <Input
              id="organizer-name"
              value={name}
              onChange={e => setName(e.target.value)}
              onBlur={commitName}
              onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
              maxLength={40}
              placeholder="First name"
              disabled={!url}
            />
            <p className="text-xs text-muted-foreground">The link preview says "{name.trim() || "Your crew"} wants your take."</p>
          </div>

          {wholeTrip ? (
            <p className="text-xs text-muted-foreground leading-relaxed">
              Only you see who picked what, in each option's Crew's take.
              {stillWriting > 0 && ` ${stillWriting} more ${stillWriting === 1 ? "option is" : "options are"} still being written, and ${stillWriting === 1 ? "joins" : "join"} this link on ${stillWriting === 1 ? "its" : "their"} own once done.`}
            </p>
          ) : themeCount > 1 && readyCount > 0 ? (
            <p className="text-xs text-muted-foreground leading-relaxed">
              This link is just for this theme.{" "}
              <button
                type="button"
                onClick={() => onChoose("trip")}
                className="font-medium text-primary underline underline-offset-4 hover:text-foreground"
              >
                Share all {themeCount} options in one link instead
              </button>
            </p>
          ) : null}

          {hasLockedContent && (
            <p className="flex items-start gap-2 text-xs text-muted-foreground leading-relaxed">
              <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              Friends see the trip the way you do — days and bookings that are locked for you stay locked for them.
            </p>
          )}

          <button
            type="button"
            onClick={handleStop}
            disabled={!url || stopping}
            className="w-full text-center text-xs text-muted-foreground hover:text-destructive transition-colors disabled:opacity-40"
          >
            {stopping ? "Turning off…" : wholeTrip ? "Stop sharing all options" : "Stop sharing this theme"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ScopeOption({ icon, title, body, note, disabled, onClick }: {
  icon: React.ReactNode;
  title: string;
  body: string;
  note?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex w-full items-start gap-3 rounded-2xl border-2 border-border bg-background p-4 text-left transition-colors",
        "hover:border-foreground disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-border",
      )}
    >
      <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-foreground">{icon}</span>
      <span className="min-w-0">
        <span className="block font-semibold text-foreground">{title}</span>
        <span className="mt-0.5 block text-sm leading-snug text-muted-foreground">{body}</span>
        {note && <span className="mt-1 block text-xs text-muted-foreground">{note}</span>}
      </span>
    </button>
  );
}
