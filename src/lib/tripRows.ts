// Writing a trip's saved_trips row. A row is written two ways: recorded on its
// own as soon as a signed-in user's trip is made (saved: false, so it shows
// under History), and bookmarked by Save (saved: true). Both name the trip's
// generation batch, so one generation is one row whichever write lands first.
import { format } from "date-fns";
import { supabase } from "@/lib/supabase";
import { tripPlaceName } from "@/lib/places";
import type { Json } from "@/integrations/supabase/types";
import type { ItineraryVariant } from "@/pages/Index";
import type { TripPreferences } from "@/components/TripInputForm";

/** "Oaxaca, Mexico · Dec 2026 – Jan 2027", "Uyuni, Bolivia · May", "Lisbon". */
export function tripTitle(itineraries: ItineraryVariant[], prefs: TripPreferences): string {
  const destination =
    itineraries.find(v => v.structuredData?.summary?.destination)?.structuredData?.summary?.destination
    ?? (tripPlaceName(prefs.cities) || undefined)
    ?? "My Trip";

  let dateStr = "";
  if (prefs.startDate) {
    const start = new Date(prefs.startDate);
    dateStr = format(start, "MMM yyyy");
    if (prefs.endDate) {
      const end = new Date(prefs.endDate);
      const sameYear = format(end, "yyyy") === format(start, "yyyy");
      const sameMonth = format(end, "M") === format(start, "M");
      if (!sameYear) dateStr += ` – ${format(end, "MMM yyyy")}`;
      else if (!sameMonth) dateStr += ` – ${format(end, "MMM")}`;
    }
  } else if (prefs.targetMonth) {
    dateStr = prefs.targetMonth;
  }

  return dateStr ? `${destination} · ${dateStr}` : destination;
}

export const batchIdOf = (itineraries: ItineraryVariant[]): string | null =>
  itineraries.find(v => v.batchId)?.batchId ?? null;

const rowFields = (itineraries: ItineraryVariant[], prefs: TripPreferences) => ({
  title: tripTitle(itineraries, prefs),
  // Stored as jsonb — cast our typed objects to the Json column type.
  variants: itineraries as unknown as Json,
  preferences: prefs as unknown as Json,
});

type DbError = { code?: string; message?: string } | null;

// Until the trip-history migration is applied there is no saved or batch_id
// column (and no constraint to upsert on): write the old shape instead, so Save
// keeps working in the meantime.
const isMissingColumn = (error: DbError) =>
  !!error && (error.code === "PGRST204" || error.code === "42703" || error.code === "42P10");

/** Bookmarks the trip: makes its row if there isn't one, and marks it saved. Resolves to the row id. */
export async function saveTripRow(
  userId: string,
  rowId: string | null,
  itineraries: ItineraryVariant[],
  prefs: TripPreferences,
): Promise<string> {
  const fields = rowFields(itineraries, prefs);
  if (rowId) {
    let { error } = await supabase.from("saved_trips").update({ ...fields, saved: true }).eq("id", rowId);
    if (isMissingColumn(error)) ({ error } = await supabase.from("saved_trips").update(fields).eq("id", rowId));
    if (error) throw error;
    return rowId;
  }
  const batchId = batchIdOf(itineraries);
  if (batchId) {
    const { data, error } = await supabase
      .from("saved_trips")
      .upsert({ user_id: userId, ...fields, batch_id: batchId, saved: true }, { onConflict: "user_id,batch_id" })
      .select("id")
      .single();
    if (!error && data) return data.id;
    if (!isMissingColumn(error)) throw error;
  }
  const { data, error } = await supabase
    .from("saved_trips")
    .insert({ user_id: userId, ...fields })
    .select("id")
    .single();
  if (error || !data) throw error ?? new Error("No row");
  return data.id;
}

/**
 * Records a trip as it's made, without saving it. If the batch already has a
 * row (Save got there first, or the tab reloaded) that row is left as it is.
 * Resolves to the row and whether it's saved, or null when nothing could be
 * recorded (signed out, no batch yet, or the history migration not applied).
 */
export async function recordTripRow(
  userId: string,
  itineraries: ItineraryVariant[],
  prefs: TripPreferences,
): Promise<{ id: string; saved: boolean } | null> {
  const batchId = batchIdOf(itineraries);
  if (!batchId) return null;
  const { error } = await supabase
    .from("saved_trips")
    .upsert(
      { user_id: userId, ...rowFields(itineraries, prefs), batch_id: batchId, saved: false },
      { onConflict: "user_id,batch_id", ignoreDuplicates: true },
    );
  if (error) return null;
  const { data } = await supabase
    .from("saved_trips")
    .select("id, saved")
    .eq("user_id", userId)
    .eq("batch_id", batchId)
    .maybeSingle();
  return data ? { id: data.id, saved: data.saved !== false } : null;
}

/** Bookmarks or un-bookmarks an existing row. Unsaving keeps it, under History. */
export async function setTripSaved(rowId: string, saved: boolean): Promise<void> {
  const { error } = await supabase.from("saved_trips").update({ saved }).eq("id", rowId);
  if (error) throw error;
}

/** Keeps the row in step with the trip on screen. */
export async function syncTripRow(rowId: string, itineraries: ItineraryVariant[], prefs: TripPreferences): Promise<void> {
  await supabase.from("saved_trips").update({
    title: tripTitle(itineraries, prefs),
    variants: itineraries as unknown as Json,
  }).eq("id", rowId);
}
