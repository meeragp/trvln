import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, Copy, Loader2, Lock, Share } from "lucide-react";
import { toast } from "@/hooks/use-toast";

interface ShareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The theme's feedback link. Null while it's being created. */
  url: string | null;
  /** The theme being shared, as the switcher shows it ("🌿 Slow Lisbon"). */
  themeLabel: string;
  /** The first name friends see: "<name> wants your take." */
  organizerName: string;
  onOrganizerNameChange: (name: string) => Promise<void>;
  /** The theme has locked days/bookings — friends see them locked too. */
  hasLockedContent: boolean;
  onStopSharing: () => Promise<void>;
}

// "Rally the crew": share one theme with the group for their take. Each theme
// gets its own link; friends open it on their phone, give a first name and
// react, and the organizer turns that into the next version.
export function ShareDialog({
  open, onOpenChange, url, themeLabel, organizerName, onOrganizerNameChange, hasLockedContent, onStopSharing,
}: ShareDialogProps) {
  const [copied, setCopied] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [name, setName] = useState(organizerName);
  const canNativeShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  useEffect(() => { setName(organizerName); }, [organizerName, open]);

  const ask = `${organizerName ? `${organizerName} wants` : "I want"} your take on this trip`;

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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-center">
          <DialogTitle className="text-2xl font-display font-normal text-foreground">
            Rally the crew
          </DialogTitle>
          <DialogDescription>
            Send {themeLabel} to your group. They open it on their phone, add a first name and tell you
            what they love and what they'd change. No account needed.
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

          <p className="text-xs text-muted-foreground leading-relaxed">
            Each theme gets its own link. To get the crew's take on another one, switch to it and share again.
          </p>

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
            {stopping ? "Turning off…" : "Stop sharing this theme"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
