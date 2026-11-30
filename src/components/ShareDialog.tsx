import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, Copy, Loader2, Lock, Share } from "lucide-react";
import { toast } from "@/hooks/use-toast";

interface ShareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The trip's link. Null while it's being created. */
  url: string | null;
  /** The trip on screen has locked days/bookings — viewers will see them locked too. */
  hasLockedContent: boolean;
  /** A trip style is still being written — it joins the link when it's done. */
  stillGenerating?: boolean;
  onStopSharing: () => Promise<void>;
}

export function ShareDialog({ open, onOpenChange, url, hasLockedContent, stillGenerating, onStopSharing }: ShareDialogProps) {
  const [copied, setCopied] = useState(false);
  const [stopping, setStopping] = useState(false);
  const canNativeShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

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
      await navigator.share({ title: "My Travellin' trip", url });
    } catch { /* dismissed */ }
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
          <DialogTitle className="text-xl font-display font-normal text-foreground">
            Share this trip
          </DialogTitle>
          <DialogDescription>
            Anyone with the link can view it — no account needed.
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
              Send via…
            </Button>
          )}

          {stillGenerating && (
            <p className="flex items-start gap-2 text-xs text-muted-foreground leading-relaxed">
              <Loader2 className="w-3.5 h-3.5 shrink-0 mt-0.5 animate-spin" />
              A trip style is still being written. It joins this link as soon as it's ready — no need to share again.
            </p>
          )}

          {hasLockedContent && (
            <p className="flex items-start gap-2 text-xs text-muted-foreground leading-relaxed">
              <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              Viewers see the trip the way you do — days and bookings that are locked for you stay locked for them.
              Unlock it and the link shows the full trip.
            </p>
          )}

          <button
            type="button"
            onClick={handleStop}
            disabled={!url || stopping}
            className="w-full text-center text-xs text-muted-foreground hover:text-destructive transition-colors disabled:opacity-40"
          >
            {stopping ? "Turning off…" : "Stop sharing"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
