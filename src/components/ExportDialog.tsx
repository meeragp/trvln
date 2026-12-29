import { useEffect, useRef, useState } from "react";
import { Download, ExternalLink, Loader2, Sheet } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { createGoogleSheet, googleClientId, loadGoogleSignIn, requestDriveToken, SignInCancelled } from "@/lib/googleSheets";
import type { TripSheetPreferences } from "@/lib/tripSheet";
import type { ItineraryData } from "@/types/itinerary";

interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: ItineraryData;
  preferences: TripSheetPreferences;
  /** The open theme's name, which titles the sheet. */
  themeName: string;
  /** Some days are still behind the unlock, so the sheet can't have them. */
  hasLockedContent: boolean;
}

/** The trip as a spreadsheet: a Google Sheet in the traveler's Drive, or the
 *  same thing as an Excel file. */
export function ExportDialog({ open, onOpenChange, data, preferences, themeName, hasLockedContent }: ExportDialogProps) {
  const clientId = googleClientId();
  const [busy, setBusy] = useState<"google" | "excel" | null>(null);
  const [signInReady, setSignInReady] = useState(false);
  const [sheetUrl, setSheetUrl] = useState<string | null>(null);
  // Counts openings, so an export that finishes after its dialog was closed
  // doesn't show its link in the next one.
  const opening = useRef(0);

  useEffect(() => {
    opening.current++;
    if (!open) return;
    setSheetUrl(null);
    setBusy(null);
    if (!clientId) return;
    loadGoogleSignIn().then(() => setSignInReady(true), () => setSignInReady(false));
  }, [open, clientId]);

  const makeFile = async () => {
    const [{ buildTripWorkbook }, { workbookFile }] = await Promise.all([
      import("@/lib/tripSheet"), import("@/lib/tripSheetFile"),
    ]);
    const workbook = buildTripWorkbook(data, preferences, themeName);
    return { title: workbook.title, file: await workbookFile(workbook) };
  };

  const run = async (kind: "google" | "excel", work: () => Promise<void>) => {
    const mine = opening.current;
    setBusy(kind);
    try {
      await work();
    } catch (error) {
      if (!(error instanceof SignInCancelled)) {
        console.error("Trip export failed", error);
        toast({
          title: kind === "google" ? "Couldn't make the Google Sheet" : "Couldn't make the file",
          description: kind === "google" ? "Try again, or download it for Excel" : "Please try again",
          variant: "destructive",
        });
      }
    } finally {
      if (opening.current === mine) setBusy(null);
    }
  };

  const toGoogle = () => run("google", async () => {
    const mine = opening.current;
    // First, with nothing awaited before it, so the browser lets it open.
    const token = await requestDriveToken(clientId!);
    const { title, file } = await makeFile();
    const url = await createGoogleSheet(token, title, file);
    if (opening.current === mine) setSheetUrl(url);
    else toast({ title: "Your Google Sheet is ready", description: `Find "${title}" in your Google Drive` });
  });

  const toExcel = () => run("excel", async () => {
    const { title, file } = await makeFile();
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Trip"}.xlsx`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });

  const spinner = <Loader2 className="w-4 h-4 animate-spin" />;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-center">
          <DialogTitle className="text-2xl font-display font-normal text-foreground">
            {sheetUrl ? "Your sheet is ready" : "Take it to a spreadsheet"}
          </DialogTitle>
          <DialogDescription>
            {sheetUrl
              ? "It's in your Google Drive, and it's yours to edit and share. Later changes here won't reach it."
              : "Your schedule day by day, with tabs for flights and stays, bookings, budget and ideas."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 pt-1">
          {hasLockedContent && !sheetUrl && (
            <p className="text-sm text-muted-foreground">Locked days stay blank. Unlock the trip first to include them.</p>
          )}
          {sheetUrl ? (
            <Button asChild size="lg" className="w-full">
              <a href={sheetUrl} target="_blank" rel="noopener noreferrer"><ExternalLink />Open your sheet</a>
            </Button>
          ) : clientId ? (
            <>
              <Button size="lg" className="w-full" onClick={toGoogle} disabled={!!busy || !signInReady}>
                {busy === "google" ? spinner : <Sheet />}
                {busy === "google" ? "Making your sheet…" : "Make a Google Sheet"}
              </Button>
              <button
                onClick={toExcel}
                disabled={!!busy}
                className="flex min-h-11 w-full items-center justify-center gap-2 text-sm font-medium text-primary underline underline-offset-4 transition-colors hover:text-foreground disabled:opacity-50"
              >
                {busy === "excel" && spinner}
                Download for Excel
              </button>
            </>
          ) : (
            <>
              <Button size="lg" className="w-full" onClick={toExcel} disabled={!!busy}>
                {busy === "excel" ? spinner : <Download />}
                Download spreadsheet
              </Button>
              <p className="text-center text-sm text-muted-foreground">
                Opens in Excel. For Google Sheets, upload it to Google Drive and open it there.
              </p>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
