import { DEFAULT_ACTIVITY_LEVEL } from "@/lib/activityLevel";
import { useState, useCallback, useEffect, useMemo, useRef, type CSSProperties } from "react";
import { ChevronLeft, Plus, Bookmark, BookmarkCheck, Loader2 as BookmarkLoader, RefreshCw, Share2, Sheet, Users } from "lucide-react";
import { TripInputForm, TripPreferences } from "@/components/TripInputForm";
import { currentAirportValue, isKnownAirport } from "@/components/AirportSelector";
import type { MediaSource } from "@/components/MediaDropZone";
import { ItineraryOutput } from "@/components/ItineraryOutput";
import {
  applyPlanPatch, buildPlanSync, fetchPlanPatch, planChanges, swapStop,
  type PlanChange, type StopReplacement, type StopSpot,
} from "@/lib/planSync";
import { partySize } from "@/lib/party";
import { TripSummaryCard } from "@/components/TripSummaryCard";
import { ItinerarySwitcher } from "@/components/ItinerarySwitcher";
import { TripCompare } from "@/components/TripCompare";
import { AuthModal } from "@/components/AuthModal";
import { UserMenu } from "@/components/UserMenu";
import { HomeLink } from "@/components/HomeLink";
import { SavedTripsList } from "@/components/SavedTripsList";
import { ShareDialog, type ShareScope } from "@/components/ShareDialog";
import { ExportDialog } from "@/components/ExportDialog";
import { shareableVariants } from "@/lib/share";
import { recordTripRow, saveTripRow, setTripSaved, syncTripRow } from "@/lib/tripRows";
import { crewFeedback, feedbackUrlFor, shareTheme, shareWholeTrip, unshareTheme, unshareWholeTrip } from "@/lib/groupFeedback";
import { CrewFeedbackDialog } from "@/components/CrewFeedback";
import { ensureStopIds } from "@/lib/stopIds";
import { supabase, functionHeaders } from "@/lib/supabase";
import { withAddedDays } from "@/lib/addedDays";
import { forOption, plannerPreferences } from "@/lib/plannerPreferences";
import { startCheckout, savePendingCheckout, consumePendingCheckout, clearPendingCheckout, waitForPurchase, type CreditPack } from "@/lib/checkout";
import { UnlockDialog } from "@/components/UnlockDialog";
import { PaywallModal } from "@/components/PaywallModal";
import { useEntitlements } from "@/components/EntitlementsProvider";
import { sendReadyText } from "@/lib/readyText";
import { interleave } from "@/lib/interleave";
import { toast } from "@/hooks/use-toast";
import type { ItineraryData, PlacePhoto } from "@/types/itinerary";
import { applyStopPhotos, buildStopPhotosRequest, fetchStopPhotos } from "@/lib/stopPhotos";
import { parseStructuredItinerary, stripPlanningSection, buildEditableItinerary, mergeEditedItinerary, withoutIdea } from "@/lib/itineraryEdit";
import { applyStayPages, fetchStayPages, staysToLookUp, type FoundStayPages } from "@/lib/stayPagesLookup";
import { applyTripPictures, buildPicturesRequest, coverKey, coverOption, fetchTripCovers, fetchTripPictures, needsCover, needsPictures, tripMonth } from "@/lib/tripPictures";
import type { Json } from "@/integrations/supabase/types";
import { addPlaces, samePlace, tripPlaceName } from "@/lib/places";
import { tripWish, inspirationItems, withItemPlaces } from "@/lib/tripPrompt";
import { TripWish } from "@/components/TripWish";
import type { PassAction } from "@/components/TripOptionControls";
import { addPassed, currentOptions, MAX_OPTIONS, passedFrom, uniqueOptionId, withoutOption } from "@/lib/tripOptions";
import {
  changedFields, fillFromReading, mergeReadings, readingTargets, syncNotePlaces,
  type DestinationHints, type InferredFields, type TripReading,
} from "@/lib/inspirationInsights";
import { format } from "date-fns";
import type { User } from "@supabase/supabase-js";

type View = 'input' | 'results' | 'saved-list';

const defaultPreferences: TripPreferences = {
  media: [],
  cities: [],
  budgetAccommodation: 50,
  budgetFlight: 50,
  dateFlexibility: 'anytime',
  startDate: undefined,
  endDate: undefined,
  targetMonth: '',
  durationFlexibility: '1-week',
  durationDays: 7,
  noFlight: false,
  departureCity: '',
  extraDepartures: [],
  stayBudgetSet: false,
  flightBudgetSet: false,
  flightDirectness: 'short-layover',
  travelers: '',
  atmosphere: [],
  adventureLevel: 'active',
  activityLevel: DEFAULT_ACTIVITY_LEVEL,
  guidedPreference: 'some-guided',
  foodDrink: [],
  interests: [],
  additionalNotes: '',
  extraNotes: '',
};

export type ItineraryVariant = {
  id: string;
  name: string;
  emoji: string;
  tagline?: string;
  // How this version of the trip is built (areas, pace, where they sleep), as
  // suggest-themes set it apart from the others. For the planner; not shown.
  shape?: string;
  // Where this theme's trip goes, when the traveler named no destination and
  // each theme was set somewhere different, or asked for this one to go
  // somewhere other than the trip's places. Kept with the variant so opening,
  // rebuilding or regenerating it after a reload researches the same place.
  destination?: string[];
  // Set in the place the batch's shared research covers, so it reuses that.
  sharesResearch?: boolean;
  content: string;
  structuredData?: ItineraryData;
  // The generation batch this variant belongs to and the job that produced it.
  // Stamped when generation starts and serialized everywhere the variant goes
  // (session snapshot, saved trips), so an unlock can name the right batch
  // even after a reload or on a reopened saved trip.
  batchId?: string;
  jobId?: string;
  // The photo on this option's card, looked up from its name, tagline and
  // place before its itinerary is written (see lib/tripPictures.ts). Kept
  // once found, so the card does not change photo when the trip is written;
  // a null photo means it was looked up and nothing fit.
  cover?: { for?: string; photo: PlacePhoto | null };
  // What the traveler asked of this option before it was written ("less
  // driving"), from its card. Sent with the theme when it is generated.
  note?: string;
};

type IdentifiedDestination = {
  location: string;
  confidence: 'high' | 'medium' | 'low';
  reasoning: string;
};

// Persist the in-progress session so a backgrounded/reloaded tab (common on
// mobile browsers, which discard inactive tabs) restores instead of clearing.
// Lives in sessionStorage, which is scoped to the tab: reloads, same-tab
// navigation away and back, mobile tab discard/restore, and same-tab auth or
// checkout redirects all restore — but a new tab or a fresh visit starts clean.
const SESSION_STORAGE_KEY = 'trvln:session:v1';

type PersistedSession = {
  preferences: TripPreferences;
  itineraries: ItineraryVariant[];
  activeVariant: number;
  view: View;
  // Options written but not opened yet, by id.
  unopened?: Record<string, boolean>;
};

const loadPersistedSession = (): PersistedSession | null => {
  if (typeof window === 'undefined') return null;
  try {
    // The snapshot used to live in localStorage, which made stale state leak
    // into every new tab and visit. Drop any copy left there by old builds.
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedSession;
    if (!parsed || typeof parsed !== 'object' || !parsed.preferences) return null;
    // Date fields serialize to ISO strings — reconstruct them.
    if (parsed.preferences.startDate) parsed.preferences.startDate = new Date(parsed.preferences.startDate);
    if (parsed.preferences.endDate) parsed.preferences.endDate = new Date(parsed.preferences.endDate);
    return parsed;
  } catch {
    return null;
  }
};

// Build a snapshot safe to JSON-serialize: drop File objects and blob: previews
// (both invalid after a reload) while keeping durable public storage URLs.
const buildSessionSnapshot = (
  preferences: TripPreferences,
  itineraries: ItineraryVariant[],
  activeVariant: number,
  view: View,
  unopened: Record<string, boolean>,
): PersistedSession => {
  const media = preferences.media
    .filter(m => m.url) // only fully-uploaded media survives a reload
    .map(({ file, preview, ...rest }) => ({
      ...rest,
      preview: preview && !preview.startsWith('blob:') ? preview : rest.url,
    }));
  return { preferences: { ...preferences, media }, itineraries, activeVariant, view, unopened };
};

// A generation run in flight. Persisted so a reloaded/backgrounded tab can
// reconnect and fetch the itineraries the server finished on its own. Unlike
// the session snapshot this stays in localStorage — the server keeps working
// after the tab dies, and finished trips should be recoverable from a fresh
// tab — but only within a recovery window, so an abandoned run doesn't greet
// a visit days later.
const PENDING_BATCH_KEY = 'trvln:pendingBatch:v1';
const PENDING_BATCH_TTL_MS = 60 * 60 * 1000;

// What generating a theme needs to know about it.
type ThemeRef = { id: string; name: string; emoji: string; tagline?: string; shape?: string; destination?: string[]; sharesResearch?: boolean; note?: string };

type PendingJob = { jobId: string; themeId: string; name: string; emoji: string; destination?: string[] };
type PendingBatch = { batchId: string; jobs: PendingJob[] };
type PersistedPendingBatch = PendingBatch & { savedAt?: number };

// Everything a single variant needs to generate itself, so a variant opened
// later can run without re-deriving the batch it belongs to.
type GenerationContext = {
  preferences: TripPreferences;
  batchId: string;
  jobIdByTheme: Record<string, string>;
  runId: number;
  // The batch's shared research (research-trip). Null when it never started
  // or failed, or after a reload — each variant then researches for itself.
  researchId: string | null;
};

const loadPendingBatch = (): PendingBatch | null => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PENDING_BATCH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedPendingBatch;
    if (!parsed?.batchId || !Array.isArray(parsed.jobs) || parsed.jobs.length === 0) return null;
    // Expired (or unstamped, from an old build) — the run is long over either
    // way, and polling its jobs would just resurrect a stale trip.
    if (!parsed.savedAt || Date.now() - parsed.savedAt > PENDING_BATCH_TTL_MS) {
      clearPendingBatch();
      return null;
    }
    return { batchId: parsed.batchId, jobs: parsed.jobs };
  } catch {
    return null;
  }
};

const savePendingBatch = (batch: PendingBatch) => {
  const stamped: PersistedPendingBatch = { ...batch, savedAt: Date.now() };
  try { window.localStorage.setItem(PENDING_BATCH_KEY, JSON.stringify(stamped)); }
  catch { /* storage unavailable — reconnect just won't be possible */ }
};

const clearPendingBatch = () => {
  try { window.localStorage.removeItem(PENDING_BATCH_KEY); } catch { /* ignore */ }
};

// Variants are generated one at a time, so the pending batch is
// built up and torn down job by job. Only a variant that actually started has a
// job on the server; recording one that never ran would make the next load poll
// for a row that will never exist.
const addPendingJob = (batchId: string, job: PendingJob) => {
  const current = loadPendingBatch();
  const jobs = current?.batchId === batchId
    ? current.jobs.filter(j => j.themeId !== job.themeId)
    : [];
  savePendingBatch({ batchId, jobs: [...jobs, job] });
};

const removePendingJob = (batchId: string, themeId: string) => {
  const current = loadPendingBatch();
  if (!current || current.batchId !== batchId) return;
  const jobs = current.jobs.filter(j => j.themeId !== themeId);
  if (jobs.length === 0) clearPendingBatch();
  else savePendingBatch({ batchId, jobs });
};

// Poll itinerary_jobs until the server finishes the given job. The edge
// function keeps generating and persists the result even after the client
// disconnects, so this is how a tab recovers a stream it lost — whether it was
// reloaded or just frozen in the background by mobile Safari/Chrome.
// The outcome is reported separately from the content: 'error' means the server
// gave up and there is nothing left to wait for, while 'timeout' means the job
// may still be running and is worth reconnecting to on a later load.
type JobPollResult =
  | { status: 'complete'; content: string }
  | { status: 'error' | 'timeout' | 'stale' };

const pollJobContent = async (
  jobId: string,
  isStale: () => boolean,
  timeoutMs = 5 * 60 * 1000,
): Promise<JobPollResult> => {
  const deadline = Date.now() + timeoutMs;
  while (!isStale() && Date.now() < deadline) {
    const { data } = await supabase
      .from('itinerary_jobs')
      .select('status,content')
      .eq('id', jobId)
      .maybeSingle();
    if (isStale()) return { status: 'stale' };
    if (data?.status === 'complete' && data.content) return { status: 'complete', content: data.content };
    if (data?.status === 'error') return { status: 'error' };
    await new Promise(r => setTimeout(r, 2500));
  }
  return { status: isStale() ? 'stale' : 'timeout' };
};


// A finished variant texts the user's phone. sendReadyText is a no-op unless
// they opted in with a number, so this is safe to call from every completion
// path; the edge function rate-limits repeats per number.
const notifyVariantReady = (
  variant: { id: string; name: string; emoji: string },
  destination?: string,
) => {
  void sendReadyText(variant, destination);
};

// Stores a trip the user tried to save while logged out, so we can finish the
// save once the Google sign-in redirect brings them back.
const PENDING_SAVE_KEY = "trvln_pending_save";

// First name for greetings and share invites (from OAuth metadata, else the
// email's local part).
const firstNameOf = (user: User | null): string => {
  if (!user) return "";
  const meta = user.user_metadata ?? {};
  const fromName = String(meta.full_name || meta.name || meta.given_name || "").trim().split(/\s+/)[0];
  if (fromName) return fromName.charAt(0).toUpperCase() + fromName.slice(1);
  const local = user.email?.split("@")[0] ?? "";
  if (!local) return "";
  return local.charAt(0).toUpperCase() + local.slice(1);
};
// Records where a sign-in should land the user when they reach the auth modal
// from a flow that isn't "save" (e.g. tapping "Saved trips" while logged out).
// Kept separate from — and mutually exclusive with — PENDING_SAVE_KEY so the
// two intents never fire together.
const PENDING_SIGNIN_DEST_KEY = "trvln_pending_signin_dest";

// Forget any queued post-sign-in action (save, redirect, or purchase). Called
// when the user abandons the flow that queued it.
const clearPendingAuthAction = () => {
  try {
    localStorage.removeItem(PENDING_SAVE_KEY);
    localStorage.removeItem(PENDING_SIGNIN_DEST_KEY);
  } catch { /* ignore */ }
  clearPendingCheckout();
};

const Index = () => {
  const [view, setView] = useState<View>(() => loadPersistedSession()?.view ?? 'input');
  // The sticky trip header's height, tracked so content inside the itinerary
  // card can stick just below it. A callback ref because the header mounts
  // and unmounts with the results view.
  const [tripHeaderHeight, setTripHeaderHeight] = useState(0);
  const tripHeaderObserver = useRef<ResizeObserver | null>(null);
  const tripHeaderRef = useCallback((el: HTMLDivElement | null) => {
    tripHeaderObserver.current?.disconnect();
    tripHeaderObserver.current = null;
    if (!el) return;
    setTripHeaderHeight(el.offsetHeight);
    if (typeof ResizeObserver === 'undefined') return;
    tripHeaderObserver.current = new ResizeObserver(() => setTripHeaderHeight(el.offsetHeight));
    tripHeaderObserver.current.observe(el);
  }, []);
  const [preferences, setPreferences] = useState<TripPreferences>(
    () => loadPersistedSession()?.preferences ?? defaultPreferences
  );
  const [itineraries, setItineraries] = useState<ItineraryVariant[]>(
    () => loadPersistedSession()?.itineraries ?? []
  );
  const [activeVariant, setActiveVariant] = useState(() => loadPersistedSession()?.activeVariant ?? 0);
  // The trip options side by side (TripCompare) instead of one open trip.
  const [comparing, setComparing] = useState(false);
  // Options that finished while another was open, by id: their card says
  // they're ready until they are opened.
  const [unopened, setUnopened] = useState<Record<string, boolean>>(() => loadPersistedSession()?.unopened ?? {});
  const openId = view === 'results' && !comparing ? itineraries[activeVariant]?.id : undefined;
  useEffect(() => {
    if (openId && unopened[openId]) setUnopened(({ [openId]: _, ...rest }) => rest);
  }, [openId, unopened]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [loadingVariants, setLoadingVariants] = useState<Record<string, boolean>>({});
  // Requested changes still being applied, by option id, so they can be cancelled.
  const [pendingEdits, setPendingEdits] = useState<Record<string, AbortController>>({});
  const [isSuggestingThemes, setIsSuggestingThemes] = useState(false);
  const [isAnalyzingMedia, setIsAnalyzingMedia] = useState(false);
  const [isIdentifyingLocations, setIsIdentifyingLocations] = useState(false);
  // What the app read from the traveler's inspiration, beyond place names:
  // the style of trip and the practical details. Kept out of `preferences`
  // because it describes our guess, not their answer. The media reading adds
  // up as each photo or video is read; the notes reading is redone whenever
  // the text changes, so it always describes the text as it is now.
  const [mediaReading, setMediaReading] = useState<TripReading | null>(null);
  const mediaReadingRef = useRef<TripReading | null>(null);
  mediaReadingRef.current = mediaReading;
  const [notesReading, setNotesReading] = useState<{ key: string; reading: TripReading | null; places: string[]; eventPlace?: string } | null>(null);
  // The notes version whose read failed, so it stops counting as pending
  const [notesFailedKey, setNotesFailedKey] = useState<string | null>(null);
  // True while the best-time and stay hints for the current places load
  const [isLoadingHints, setIsLoadingHints] = useState(false);
  // True while a read of the notes is actually in flight
  const [notesInFlight, setNotesInFlight] = useState(false);
  // The values the app has filled in, for the form to mark
  const [filledFields, setFilledFields] = useState<InferredFields>({});
  // Bookkeeping for filling the form without overriding the traveler: the
  // fields they changed themselves, the values the app put in, and values
  // other automation put in that a reading may replace (see fillFromReading)
  const touchedFieldsRef = useRef<Set<string>>(new Set());
  const autoFilledRef = useRef<InferredFields>({});
  const presetFieldsRef = useRef<InferredFields>({});
  // Places the notes reading added, so a later reading can take them back
  const notePlacesRef = useRef<Set<string>>(new Set());
  // Image URLs already read, so generating doesn't pay to read them again
  const analyzedUrlsRef = useRef<Set<string>>(new Set());
  // When-to-go and budget hints for the places currently on the list
  const [destinationHints, setDestinationHints] = useState<DestinationHints | null>(null);
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  // Places the traveler removed from the list. Media is analyzed again at
  // generate time, which would otherwise put a removed place straight back.
  const dismissedPlacesRef = useRef<Set<string>>(new Set());
  const isDismissed = (place: string) => [...dismissedPlacesRef.current].some(d => samePlace(d, place));
  const handleFormPreferencesChange = useCallback((next: TripPreferences, options?: { auto?: boolean }) => {
    setPreferences(prev => {
      const kept = new Set(next.cities.map(c => c.toLowerCase()));
      for (const c of prev.cities) if (!kept.has(c.toLowerCase())) dismissedPlacesRef.current.add(c.toLowerCase());
      // Adding a place by hand undoes an earlier removal of it
      for (const c of next.cities) dismissedPlacesRef.current.delete(c.toLowerCase());
      for (const field of changedFields(prev, next)) {
        if (options?.auto) presetFieldsRef.current = { ...presetFieldsRef.current, [field]: next[field] };
        else touchedFieldsRef.current.add(field);
      }
      return next;
    });
  }, []);
  // Forget everything read from the last trip's inspiration
  const resetReadings = useCallback(() => {
    setMediaReading(null);
    setNotesReading(null);
    setFilledFields({});
    touchedFieldsRef.current = new Set();
    autoFilledRef.current = {};
    notePlacesRef.current = new Set();
    analyzedUrlsRef.current = new Set();
    notesReadRef.current = null;
  }, []);
  // Which step of the input form is showing (0 = Inspiration)
  const [inputStep, setInputStep] = useState(0);
  // The form always opens on its first step, so leaving the input screen and
  // coming back must not leave the hero hidden
  useEffect(() => { setInputStep(0); }, [view]);
  // True while fetching itineraries the server finished after this tab was
  // backgrounded/reloaded mid-generation.
  const [isReconnecting, setIsReconnecting] = useState(false);
  // Bumped whenever a generation or reconnect takes over. Async work captures
  // the value it started under and bails out once it no longer matches, so a
  // superseded run can't overwrite the current one's results or loading flags.
  const runIdRef = useRef(0);
  // Variants are generated one after another. This holds what the later ones
  // need to run.
  const generationContextRef = useRef<GenerationContext | null>(null);
  // Variants already kicked off, so re-opening a tab mid-generation doesn't
  // start a second run for the same theme.
  const startedVariantsRef = useRef<Set<string>>(new Set());
  // The run whose options are all written without being opened (see the effect
  // after startVariant). Any newer run, a new search or opening a saved trip
  // moves runIdRef on and so switches this off.
  const autoWriteRunRef = useRef<number | null>(null);
  // Options the traveler passed on. One still waiting its turn in the
  // generation queue is skipped, and their ids are never handed out again.
  const discardedRef = useRef<Set<string>>(new Set());
  // Ids handed to new options, claimed as each lands: two suggestions in
  // flight at once can come back with the same id.
  const claimedIdsRef = useRef<Set<string>>(new Set());
  // Options being swapped for new ones (by id), and new ones being found.
  const [replacingOptions, setReplacingOptions] = useState<Record<string, boolean>>({});
  const [addingOptions, setAddingOptions] = useState(0);
  const [planSyncs, setPlanSyncs] = useState<Record<string, PlanChange[]>>({});
  const planSyncRunningRef = useRef(new Set<string>());
  // Swaps made while a whole-itinerary edit runs, by option.
  const swapsDuringEditRef = useRef(new Map<string, ((plan: ItineraryData) => ItineraryData)[]>());
  // A different trip on screen: nothing in flight belongs to it.
  const resetOptionShaping = useCallback(() => {
    discardedRef.current = new Set();
    claimedIdsRef.current = new Set();
    setReplacingOptions({});
    setAddingOptions(0);
    setUnopened({});
    setPlanSyncs({});
    planSyncRunningRef.current = new Set();
  }, []);
  // Completion handlers outlive the render that started them — the reconnect
  // poll runs from a mount effect — so the notification reads its label here.
  const destinationRef = useRef<string>('');

  // Auth + save state
  const [user, setUser] = useState<User | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  // True once the user actually kicks off a sign-in from the auth modal (Google
  // redirect begun). Lets us tell "dismissed without signing in"
  // (cancel the queued action) from "left to complete sign-in" (keep it).
  const authInitiatedRef = useRef(false);

  // The saved_trips row backing the trip on screen, when there is one — set on
  // save and on opening a saved trip, so re-saves update in place.
  const savedTripIdRef = useRef<string | null>(null);
  // The same id as state, for effects that follow the row (keeping it in step
  // with the screen, the crew's take). Set both through setTripRow.
  const [tripRowId, setTripRowId] = useState<string | null>(null);
  const setTripRow = useCallback((id: string | null) => {
    savedTripIdRef.current = id;
    setTripRowId(id);
  }, []);
  // The feedback link (/t/<token>) Share made or fetched: the theme on
  // screen's own (switching themes drops it until the next Share), or the
  // whole trip's, which carries every written-out theme.
  const [share, setShare] = useState<{ scope: ShareScope; variantId: string | null; token: string; organizerName: string | null } | null>(null);
  // What the dialog shares, and whether it's still asking.
  const [shareScope, setShareScope] = useState<ShareScope>("theme");
  const [shareStep, setShareStep] = useState<"choose" | "link">("link");
  // A link made by the old Share (/trip/<token>: every theme, live). It still
  // works for whoever has it, so the sync below keeps its saved row current.
  const [shareToken, setShareToken] = useState<string | null>(null);
  // What the old link currently serves, so the sync below only writes when
  // that changes. Null means "not known yet": the sync takes the screen as its
  // baseline. Reset wherever the trip on screen or its link changes.
  const lastSharedRef = useRef<{ json: string; variants: ItineraryVariant[] } | null>(null);
  const [showShareDialog, setShowShareDialog] = useState(false);
  const [authPurpose, setAuthPurpose] = useState<'save' | 'share'>('save');

  const entitlements = useEntitlements();

  useEffect(() => {
    destinationRef.current = tripPlaceName(preferences.cities);
  }, [preferences.cities]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      if (session?.user) setShowAuthModal(false);
    });
    return () => subscription.unsubscribe();
  }, []);

  // Persist the session (preferences + itineraries + current screen) so a
  // reloaded/backgrounded tab restores instead of clearing. Debounced because
  // itineraries update rapidly while streaming. Transient loading flags are not
  // persisted: the in-flight request dies on reload, so a partial itinerary is
  // restored as-is rather than left spinning.
  useEffect(() => {
    const handle = window.setTimeout(() => {
      try {
        const snapshot = buildSessionSnapshot(preferences, itineraries, activeVariant, view, unopened);
        window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(snapshot));
      } catch (error) {
        console.warn('Failed to persist session:', error);
      }
    }, 400);
    return () => window.clearTimeout(handle);
  }, [preferences, itineraries, activeVariant, view, unopened]);

  // On mount, if a generation was in flight when the tab was closed/reloaded,
  // reconnect: the server kept generating (and saving) each itinerary, so poll
  // itinerary_jobs until every variant is complete and fill them in.
  useEffect(() => {
    const pending = loadPendingBatch();
    if (!pending || pending.jobs.length === 0) return;

    const runId = ++runIdRef.current;
    let unmounted = false;
    const isStale = () => unmounted || runIdRef.current !== runId;
    // Ensure switcher entries exist (restored session usually has them; if the
    // tab died before that persisted, rebuild from the batch metadata).
    setItineraries(prev => prev.length > 0
      ? prev
      : pending.jobs.map(j => ({ id: j.themeId, name: j.name, emoji: j.emoji, destination: j.destination, content: "" })));
    setLoadingVariants(prev => {
      const next = { ...prev };
      for (const j of pending.jobs) next[j.themeId] = true;
      return next;
    });
    setIsGenerating(true);
    setIsReconnecting(true);
    setView('results');

    // These variants already have a job running on the server. Mark them started
    // so opening one while we reconnect doesn't kick off a duplicate generation.
    pending.jobs.forEach(job => startedVariantsRef.current.add(job.themeId));

    const pollJob = async (job: PendingJob) => {
      const result = await pollJobContent(job.jobId, isStale);
      if (isStale()) return;
      if (result.status === 'complete') {
        const displayContent = stripPlanningSection(result.content);
        const structuredData = parseStructuredItinerary(displayContent);
        setItineraries(prev => prev.map(it =>
          it.id === job.themeId ? { ...it, content: displayContent, structuredData } : it));
        setUnopened(prev => ({ ...prev, [job.themeId]: true }));
        notifyVariantReady(
          { id: job.themeId, name: job.name, emoji: job.emoji },
          job.destination?.[0] ?? destinationRef.current,
        );
      }
      setLoadingVariants(prev => ({ ...prev, [job.themeId]: false }));
    };

    (async () => {
      await Promise.all(pending.jobs.map(pollJob));
      if (isStale()) return; // a new generation took over
      // Carry on with the rest of the options, as long as the trip on screen
      // is the one that was being written. Not before the running ones land:
      // two at once starve each other (see enqueueVariant).
      if (itineraries.some(it => it.batchId === pending.batchId)) autoWriteRunRef.current = runId;
      setIsGenerating(false);
      setIsReconnecting(false);
      clearPendingBatch();
    })();

    return () => { unmounted = true; };
    // Runs once, on the trip restored with the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getHeaders = useCallback(() => functionHeaders(), []);

  // `error` is set when detection itself failed (as opposed to finding no
  // locations), so callers don't blame the user's photos for it.
  // `source` only labels the cost row the edge function writes — image uploads
  // and video frames cost the same per image, but the spend is worth telling
  // apart because one imported video is several frames.
  const analyzeInspiration = useCallback(async (
    mediaUrls: string[],
    source: MediaSource,
    captions: string[] = [],
  ): Promise<{ destinations: IdentifiedDestination[]; reading?: TripReading | null; error?: string }> => {
    if (mediaUrls.length === 0) return { destinations: [] };
    const fallbackError = "Location detection is unavailable right now. Add your destinations manually.";
    // The edge function accepts at most 20 images per call
    const sent = mediaUrls.slice(0, 20);
    try {
      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/analyze-inspiration`, {
        method: "POST", headers: await getHeaders(),
        body: JSON.stringify({ mediaUrls: sent, source, captions: captions.slice(0, 10), today: format(new Date(), 'yyyy-MM-dd') }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return { destinations: [], error: typeof data.error === "string" ? data.error : fallbackError };
      for (const url of sent) analyzedUrlsRef.current.add(url);
      const reading = data.vibe || data.logistics ? { vibe: data.vibe ?? null, logistics: data.logistics ?? null } : null;
      return { destinations: data.destinations || [], reading };
    } catch {
      return { destinations: [], error: fallbackError };
    }
  }, [getHeaders]);

  // Destination hints for the Logistics step. Purely decorative: any failure
  // (including the function not being deployed yet) just leaves the step
  // without hints, so nothing here reports an error.
  const citiesKey = preferences.cities.join('|');
  // Hints already fetched, by place list, so going back and forth between
  // steps or undoing an edit to the places costs nothing
  const hintsCacheRef = useRef<Map<string, DestinationHints | null>>(new Map());
  useEffect(() => {
    const cities = citiesKey ? citiesKey.split('|').slice(0, 8) : [];
    if (hintsCacheRef.current.has(citiesKey)) {
      setDestinationHints(hintsCacheRef.current.get(citiesKey) ?? null);
      setIsLoadingHints(false);
      return;
    }
    setDestinationHints(null);
    setIsLoadingHints(cities.length > 0);
    if (cities.length === 0) return;
    let cancelled = false;
    // A short wait lets a burst of places (one analysis pass adds several)
    // settle into one request
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/destination-hints`, {
          method: "POST", headers: await getHeaders(), body: JSON.stringify({ cities }),
        });
        if (!response.ok) return;
        const data = await response.json();
        if (cancelled) return;
        const hints: DestinationHints = {
          bestTime: data.bestTime ?? null,
          valueTime: data.valueTime ?? null,
          stay: data.stay ?? null,
        };
        const found = hints.bestTime || hints.valueTime || hints.stay ? hints : null;
        hintsCacheRef.current.set(citiesKey, found);
        setDestinationHints(found);
      } catch { /* no hints */ } finally {
        if (!cancelled) setIsLoadingHints(false);
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [citiesKey, getHeaders]);
  const hintsRef = useRef(destinationHints);
  hintsRef.current = destinationHints;

  // ── Reading the notes ──────────────────────────────────────────────────────
  // What the traveler typed (and their imported videos' captions) is read for
  // places, dates, budget, company and vibe. Keyed on the exact text, so each
  // version is read once whether the pause in typing or "Plan my trip" asks.
  const notesText = preferences.additionalNotes.trim();
  const captions = useMemo(
    () => preferences.media.map(m => m.caption?.trim() ?? '').filter(Boolean),
    [preferences.media],
  );
  const notesKey = JSON.stringify([notesText, captions]);
  const notesReadRef = useRef<{ key: string; promise: Promise<{ reading: TripReading | null; places: string[]; eventPlace?: string } | null> } | null>(null);
  const readNotes = useCallback((key: string, text: string, caps: string[]) => {
    if (notesReadRef.current?.key === key) return notesReadRef.current.promise;
    const promise = (async () => {
      try {
        const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/read-trip-notes`, {
          method: "POST", headers: await getHeaders(),
          body: JSON.stringify({ notes: text, captions: caps, today: format(new Date(), 'yyyy-MM-dd') }),
        });
        // Not deployed yet, or failed: the form simply isn't pre-filled
        if (!response.ok) return null;
        const data = await response.json();
        const reading: TripReading | null = data.vibe || data.logistics ? { vibe: data.vibe ?? null, logistics: data.logistics ?? null } : null;
        const places: string[] = Array.isArray(data.places) ? data.places.filter((p: unknown) => typeof p === 'string') : [];
        const eventPlace = typeof data.eventPlace === 'string' && data.eventPlace.trim() ? data.eventPlace.trim() : undefined;
        return { reading, places, eventPlace };
      } catch {
        return null;
      }
    })();
    notesReadRef.current = { key, promise };
    // A failed read may be retried by the next pause or by generating
    promise.then(result => { if (!result && notesReadRef.current?.promise === promise) notesReadRef.current = null; });
    return promise;
  }, [getHeaders]);

  // Put the notes' places on the list, and take back ones an earlier version
  // of the notes added
  const applyNotePlaces = useCallback((prefs: TripPreferences, places: string[], eventPlace?: string): TripPreferences => {
    const { cities, fromNotes } = syncNotePlaces(prefs.cities, places, notePlacesRef.current, isDismissed);
    notePlacesRef.current = fromNotes;
    return cities.length === prefs.cities.length && cities.every((c, i) => c === prefs.cities[i]) && prefs.eventPlace === eventPlace
      ? prefs : { ...prefs, cities, eventPlace };
  }, []);

  // Read the notes as they are now. Results land only while the notes still
  // say the same thing, so a slow read of older text never overwrites a newer one.
  const latestNotesRef = useRef({ key: notesKey, text: notesText, captions });
  latestNotesRef.current = { key: notesKey, text: notesText, captions };
  const readNotesNow = useCallback(() => {
    const { key, text, captions: caps } = latestNotesRef.current;
    if (!text && caps.length === 0) return;
    setNotesInFlight(true);
    readNotes(key, text, caps).then(result => {
      if (latestNotesRef.current.key !== key) return;
      setNotesInFlight(false);
      if (!result) { setNotesFailedKey(key); return; }
      setNotesReading(prev => prev?.key === key ? prev : { key, ...result });
      setPreferences(prev => applyNotePlaces(prev, result.places, result.eventPlace));
    });
  }, [readNotes, applyNotePlaces]);

  useEffect(() => {
    if (view !== 'input') return;
    if (!notesText && captions.length === 0) {
      if (notesReadRef.current) {
        notesReadRef.current = null;
        setNotesReading(null);
        setPreferences(prev => applyNotePlaces(prev, []));
      }
      return;
    }
    if (notesReadRef.current?.key === notesKey) return;
    // A short pause in typing is enough: leaving the box or pressing
    // Continue reads straight away (readNotesNow), so this only has to catch
    // someone who stops typing and looks at the page
    const timer = setTimeout(readNotesNow, 600);
    return () => clearTimeout(timer);
    // notesKey covers notesText and captions
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notesKey, view, readNotesNow, applyNotePlaces]);

  // Something the next steps will be filled from is still on its way: the
  // notes as they now read, media being looked at, or the best-time hints
  const notesPending = view === 'input' && (!!notesText || captions.length > 0)
    && notesReading?.key !== notesKey && notesFailedKey !== notesKey;
  // The best-time hint only fills When, and only while nothing the traveler
  // wrote or shared says when; the rest of the step needn't wait for it
  const isFillingForm = notesPending || isIdentifyingLocations;
  const isWaitingForBestTime = isLoadingHints && !touchedFieldsRef.current.has('dateFlexibility')
    && !mergeReadings(mediaReading, notesReading?.reading)?.logistics?.when;

  // ── Filling the form from what was read ────────────────────────────────────
  // What the traveler wrote outranks what their media shows. A code the
  // airport picker can't show is dropped rather than leaving the field blank.
  const targetsFor = useCallback((media: TripReading | null, notes: TripReading | null | undefined, hints: DestinationHints | null) => {
    const targets = readingTargets(mergeReadings(media, notes), hints?.bestTime);
    if (targets.departureCity && !isKnownAirport(targets.departureCity)) delete targets.departureCity;
    return targets;
  }, []);
  const fillUpdates = useCallback((prefs: TripPreferences, targets: InferredFields): Partial<TripPreferences> => {
    const { updates, auto } = fillFromReading(prefs, targets, defaultPreferences, {
      touched: touchedFieldsRef.current, auto: autoFilledRef.current, presets: presetFieldsRef.current,
    });
    autoFilledRef.current = auto;
    setFilledFields(auto);
    // A budget read from what they wrote counts as one they set; one the
    // reading stops mentioning goes back to unset with its slider
    const flags: Partial<TripPreferences> = {};
    if ('budgetAccommodation' in updates) flags.stayBudgetSet = 'budgetAccommodation' in auto;
    if ('budgetFlight' in updates) flags.flightBudgetSet = 'budgetFlight' in auto;
    return { ...updates, ...flags };
  }, []);
  const fillForm = useCallback((prefs: TripPreferences, targets: InferredFields): TripPreferences => {
    const updates = fillUpdates(prefs, targets);
    return Object.keys(updates).length > 0 ? { ...prefs, ...updates } : prefs;
  }, [fillUpdates]);
  const readingTargetsNow = useMemo(
    () => targetsFor(mediaReading, notesReading?.reading, destinationHints),
    [targetsFor, mediaReading, notesReading, destinationHints],
  );
  useEffect(() => {
    if (view !== 'input') return;
    const updates = fillUpdates(preferencesRef.current, readingTargetsNow);
    if (Object.keys(updates).length > 0) setPreferences(prev => ({ ...prev, ...updates }));
  }, [readingTargetsNow, view, fillUpdates]);

  // Where the filled-in values came from, in words for the form
  const inferredFrom = mediaReading && notesReading?.reading
    ? 'your inspiration'
    : mediaReading
      ? preferences.media.some(m => m.type === 'image') && preferences.media.some(m => m.type === 'video') ? 'your photos and videos'
        : preferences.media.some(m => m.type === 'video') ? 'your videos' : 'your photos'
      : notesReading?.reading
        ? notesText ? 'what you wrote' : 'your video captions'
        : preferences.cities[0] ? `what we know about ${tripPlaceName(preferences.cities)}` : 'your inspiration';

  // With no destination in the preferences, each theme comes back set in its
  // own destination; the first is where the batch's research pass resolved,
  // which the server waits for so that variant can reuse the research.
  const suggestThemes = useCallback(async (prefs: TripPreferences, researchId: string) => {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/suggest-themes`, {
      method: "POST", headers: await getHeaders(), body: JSON.stringify({ preferences: plannerPreferences(prefs), researchId }),
    });
    if (!response.ok) { const e = await response.json().catch(() => ({})); throw new Error(e.error || "Failed to suggest themes"); }
    const data = await response.json();
    return data.themes as ThemeRef[];
  }, [getHeaders]);

  // Runs the research every variant shares — reading the request, resolving
  // the destination, and every search but the theme's own — once per batch.
  // The id is minted here so generate calls can carry it before this answers;
  // the server waits for the stored research and falls back to researching
  // the variant itself if it never arrives. Resolves false on failure.
  const researchTrip = useCallback(async (
    prefs: TripPreferences,
    batchId: string,
    researchId: string,
  ): Promise<boolean> => {
    try {
      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/research-trip`, {
        method: "POST", headers: await getHeaders(), body: JSON.stringify({ preferences: plannerPreferences(prefs), batchId, researchId }),
      });
      return response.ok;
    } catch {
      return false;
    }
  }, [getHeaders]);

  const generateSingleItinerary = useCallback(async (
    prefs: TripPreferences,
    themeVariant: ThemeRef,
    onUpdate: (content: string) => void,
    jobIds?: { jobId: string; batchId: string; researchId?: string },
    // Resume-on-unlock sends a different request body but reads the same
    // stream; everything below the fetch is shared.
    bodyOverride?: Record<string, unknown>,
  ) => {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/generate-itinerary`, {
      method: "POST", headers: await getHeaders(),
      // Only the theme's own fields: callers often hold the whole variant,
      // content and all.
      body: JSON.stringify(bodyOverride ?? {
        preferences: plannerPreferences(prefs),
        themeVariant: {
          id: themeVariant.id,
          name: themeVariant.name,
          emoji: themeVariant.emoji,
          ...(themeVariant.tagline ? { tagline: themeVariant.tagline.slice(0, 500) } : {}),
          ...(themeVariant.shape ? { shape: themeVariant.shape } : {}),
          ...(themeVariant.destination?.length ? { destination: themeVariant.destination } : {}),
          ...(themeVariant.note?.trim() ? { note: themeVariant.note.trim() } : {}),
        },
        // The options still beside it, so it doesn't repeat what defines them.
        otherThemes: currentOptions(itinerariesRef.current.filter(o =>
          o.id !== themeVariant.id && !discardedRef.current.has(o.id))),
        ...jobIds,
      }),
    });
    if (!response.ok) {
      const e = await response.json().catch(() => ({}));
      // The server actively refused this request (bad input, rate limit, upstream
      // failure). Nothing is generating in the background, so there is nothing for
      // the recovery poll to wait for — flag it so the caller doesn't sit on it.
      throw Object.assign(new Error(e.error || "Failed to generate"), { serverRejected: true });
    }
    if (!response.body) throw new Error("No response body");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let textBuffer = "", fullContent = "";
    // Only a [DONE] sentinel proves we received the whole itinerary. A stream
    // that just stops — the usual outcome when a mobile browser freezes a
    // backgrounded tab and drops its connection — leaves partial or empty
    // content, so the caller has to recover it from the server instead.
    let complete = false;

    while (!complete) {
      const { done, value } = await reader.read();
      if (done) break;
      textBuffer += decoder.decode(value, { stream: true });
      let newlineIndex: number;
      while ((newlineIndex = textBuffer.indexOf("\n")) !== -1) {
        let line = textBuffer.slice(0, newlineIndex);
        textBuffer = textBuffer.slice(newlineIndex + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line.startsWith(":") || line.trim() === "") continue;
        if (!line.startsWith("data: ")) continue;
        const jsonStr = line.slice(6).trim();
        if (jsonStr === "[DONE]") { complete = true; break; }
        try {
          const parsed = JSON.parse(jsonStr);
          const content = parsed.choices?.[0]?.delta?.content;
          if (content) { fullContent += content; onUpdate(fullContent); }
        } catch { /* skip */ }
      }
    }
    // We stopped reading at [DONE]; release the connection rather than leaving
    // it open for the rest of the tab's life.
    reader.cancel().catch(() => { /* already closed */ });

    return { content: fullContent, complete };
  }, [getHeaders]);

  // ── Save trip ──────────────────────────────────────────────────────────────
  // Save bookmarks the trip. A signed-in user's trip already has a row by then
  // (recorded as it was made, under History), so this usually just marks it
  // saved; see lib/tripRows.ts. Resolves to the row id, or null when it failed.
  const performSave = useCallback(async (
    currentUser: User,
    currentItineraries: ItineraryVariant[],
    currentPrefs: TripPreferences,
    opts?: { quiet?: boolean },
  ): Promise<string | null> => {
    setIsSaving(true);
    try {
      const id = await saveTripRow(currentUser.id, savedTripIdRef.current, currentItineraries, currentPrefs);
      setTripRow(id);
      setIsSaved(true);
      if (!opts?.quiet) toast({ title: "Trip saved!", description: "Find it in Your trips" });
      return id;
    } catch {
      toast({ title: "Couldn't save", description: "Please try again", variant: "destructive" });
      return null;
    } finally {
      setIsSaving(false);
    }
  }, [setTripRow]);

  // ── Share trip ─────────────────────────────────────────────────────────────
  // Share gets the crew's take on the theme on screen, or on every written-out
  // theme at once (scope "trip"): share-trip snapshots each as v1 (first time
  // only) and returns the link. The snapshot is taken from the saved row, so
  // sharing saves first — always, so the row holds what's on screen now. Every
  // stop gets a stable id before that save, since friends' reactions and later
  // revisions point at them.
  const startShare = useCallback(async (
    currentUser: User,
    currentItineraries: ItineraryVariant[],
    currentPrefs: TripPreferences,
    loading: Record<string, boolean> = {},
    variantId?: string,
    scope: ShareScope = "theme",
  ) => {
    const ready = (v: ItineraryVariant | undefined): v is ItineraryVariant & { structuredData: ItineraryData } =>
      !!v?.structuredData && !loading[v.id];
    const targets = scope === "trip"
      ? currentItineraries.filter(ready)
      : [currentItineraries.find(v => v.id === variantId) ?? currentItineraries[0]].filter(ready);
    if (!targets.length) {
      toast({ title: "Not ready to share yet", description: scope === "trip" ? "No trip option is written yet" : "This theme is still being written" });
      return;
    }
    setShare(null);
    setShareScope(scope);
    setShareStep("link");
    setShowShareDialog(true);

    // Adopt ids into the screen's copy, only where the theme hasn't moved on.
    const adopt = (id: string, from: ItineraryData, to: ItineraryData) => setItineraries(prev =>
      prev.map(v => (v.id === id && v.structuredData === from ? { ...v, structuredData: to } : v)));
    const withIds = new Map(targets.map(t => [t.id, { from: t.structuredData, ...ensureStopIds(t.structuredData) }]));
    const itins = currentItineraries.map(v => {
      const w = withIds.get(v.id);
      return w?.minted ? { ...v, structuredData: w.data } : v;
    });
    for (const [id, w] of withIds) if (w.minted) adopt(id, w.from, w.data);

    const variants = shareableVariants(itins, loading, lastSharedRef.current?.variants);
    const tripId = await performSave(currentUser, variants, currentPrefs, { quiet: true });
    if (!tripId) { setShowShareDialog(false); return; }
    const sent = (id: string) => withIds.get(id)?.data;
    try {
      if (scope === "trip") {
        const result = await shareWholeTrip(tripId, firstNameOf(currentUser) || null);
        for (const [id, data] of Object.entries(result.itineraries ?? {})) {
          const before = sent(id);
          if (before) adopt(id, before, data);
        }
        setShare({ scope, variantId: null, token: result.token, organizerName: result.organizerName });
      } else {
        const target = targets[0];
        const result = await shareTheme(tripId, target.id, firstNameOf(currentUser) || null);
        const before = sent(target.id);
        if (result.itinerary && before) adopt(target.id, before, result.itinerary);
        setShare({ scope, variantId: target.id, token: result.token, organizerName: result.organizerName });
      }
    } catch {
      setShowShareDialog(false);
      toast({ title: "Couldn't create a link", description: "Please try again", variant: "destructive" });
    }
  }, [performSave]);

  const handleOrganizerNameChange = useCallback(async (name: string) => {
    const tripId = savedTripIdRef.current;
    if (!tripId || !share) return;
    const result = share.variantId === null
      ? await shareWholeTrip(tripId, name)
      : await shareTheme(tripId, share.variantId, name);
    setShare({ ...share, token: result.token, organizerName: result.organizerName });
  }, [share]);

  const handleStopSharing = useCallback(async () => {
    const tripId = savedTripIdRef.current;
    if (!tripId || !share) return;
    // Also turns off the old all-themes link, if the trip had one. A theme's
    // link and the whole trip's are separate: stopping one leaves the other.
    if (share.variantId === null) await unshareWholeTrip(tripId);
    else await unshareTheme(tripId, share.variantId);
    setShare(null);
    lastSharedRef.current = null;
    setShareToken(null);
  }, [share]);

  // Resume whatever the user set out to do before the Google sign-in redirect
  // sent them away. Exactly one action is queued at a time: either a
  // pending save (from the "Save trip" flow) or a redirect (from "Saved trips").
  // Consuming a save must NOT also honor a redirect, and vice versa — signing in
  // from "Saved trips" should never resurrect a save the user abandoned earlier.
  // Declared after performSave so its dependency array doesn't hit the TDZ.
  useEffect(() => {
    if (!user) return;
    // A queued purchase goes straight to Stripe — it was the last thing the
    // user asked for before signing in. Consuming removes the key, so a later
    // auth event (token refresh, tab focus) can't replay it.
    const checkout = consumePendingCheckout();
    if (checkout) {
      clearPendingAuthAction();
      void startCheckout(checkout.pack, checkout.unlockBatchId).catch(err => {
        toast({
          title: "Couldn't start checkout",
          description: err instanceof Error ? err.message : "Please try again",
          variant: "destructive",
        });
      });
      return;
    }
    let raw: string | null = null;
    let dest: string | null = null;
    try {
      raw = localStorage.getItem(PENDING_SAVE_KEY);
      dest = localStorage.getItem(PENDING_SIGNIN_DEST_KEY);
    } catch { return; }
    // Clear both up front so a later auth event (token refresh, tab focus) can't
    // replay the action.
    clearPendingAuthAction();

    if (raw) {
      try {
        const { itineraries: savedItins, preferences: savedPrefs, share, shareVariantId, shareScope: queuedScope } = JSON.parse(raw);
        if (Array.isArray(savedItins) && savedItins.length > 0) {
          setItineraries(savedItins);
          if (savedPrefs) setPreferences(savedPrefs);
          // A queued share comes back to the theme it was sharing: the link is
          // that theme's, and the dialog describes the one on screen.
          const sharedIdx = share ? savedItins.findIndex((v: ItineraryVariant) => v.id === shareVariantId) : -1;
          setActiveVariant(Math.max(sharedIdx, 0));
          setView('results');
          // A queued share saves on its own way through.
          if (share) {
            void startShare(user, savedItins, savedPrefs, {}, typeof shareVariantId === "string" ? shareVariantId : undefined,
              queuedScope === "trip" ? "trip" : "theme");
          }
          else performSave(user, savedItins, savedPrefs);
          return;
        }
      } catch { /* malformed — fall through to any redirect intent */ }
    }

    if (dest === 'saved-list') setView('saved-list');
  }, [user, performSave, startShare]);

  const handleSaveTrip = useCallback(() => {
    if (isSaving) return;
    // Saved already: tapping again takes it out of Saved. The trip stays in
    // the user's history, so nothing is lost.
    if (isSaved) {
      const rowId = savedTripIdRef.current;
      if (!rowId) return;
      setIsSaving(true);
      setTripSaved(rowId, false)
        .then(() => {
          setIsSaved(false);
          toast({ title: "Removed from saved", description: "It's still in Your trips, under History" });
        })
        .catch(() => toast({ title: "Couldn't update", description: "Please try again", variant: "destructive" }))
        .finally(() => setIsSaving(false));
      return;
    }
    if (!user) {
      // Stash the trip so we can finish the save after the auth redirect returns,
      // and drop any competing redirect intent so this is the only queued action.
      try {
        localStorage.setItem(PENDING_SAVE_KEY, JSON.stringify({ itineraries, preferences }));
        localStorage.removeItem(PENDING_SIGNIN_DEST_KEY);
        clearPendingCheckout();
      } catch { /* quota — fall back to manual re-tap */ }
      authInitiatedRef.current = false;
      setAuthPurpose('save');
      setShowAuthModal(true);
      return;
    }
    performSave(user, itineraries, preferences);
  }, [user, itineraries, preferences, isSaved, isSaving, performSave]);

  const beginShare = useCallback((scope: ShareScope) => {
    if (isSaving) return;
    if (!user) {
      setShowShareDialog(false);
      // Sharing needs a saved trip, and saving needs an account: queue the
      // share like a save, flagged so the link opens once sign-in returns.
      try {
        // A style mid-stream won't survive the sign-in redirect; queue only finished ones.
        const finished = shareableVariants(itineraries, loadingVariants, null);
        localStorage.setItem(PENDING_SAVE_KEY, JSON.stringify({
          itineraries: finished, preferences, share: true, shareVariantId: itineraries[activeVariant]?.id, shareScope: scope,
        }));
        localStorage.removeItem(PENDING_SIGNIN_DEST_KEY);
        clearPendingCheckout();
      } catch { /* quota — fall back to manual re-tap */ }
      authInitiatedRef.current = false;
      setAuthPurpose('share');
      setShowAuthModal(true);
      return;
    }
    void startShare(user, itineraries, preferences, loadingVariants, itineraries[activeVariant]?.id, scope);
  }, [user, itineraries, preferences, loadingVariants, isSaving, startShare, activeVariant]);

  // Share from the options side by side shares them all. From one open theme
  // of several it asks first: all of them, or just this one.
  const handleShareTrip = useCallback(() => {
    if (isSaving) return;
    if (comparing && itineraries.length > 1) { beginShare("trip"); return; }
    if (itineraries.length > 1) {
      setShare(null);
      setShareStep("choose");
      setShowShareDialog(true);
      return;
    }
    beginShare("theme");
  }, [isSaving, comparing, itineraries.length, beginShare]);

  // Open the saved-trips list, prompting sign-in first when logged out. Signing
  // in from here should land on the list — never trigger a save the user may
  // have started and walked away from earlier.
  const handleViewSavedTrips = useCallback(() => {
    if (user) { setView('saved-list'); return; }
    clearPendingAuthAction();
    try { localStorage.setItem(PENDING_SIGNIN_DEST_KEY, 'saved-list'); } catch { /* ignore */ }
    authInitiatedRef.current = false;
    setAuthPurpose('save');
    setShowAuthModal(true);
  }, [user]);

  // Dismissing the auth modal without starting a sign-in cancels whatever action
  // (save / view saved / purchase) prompted it. A started sign-in (Google
  // redirect begun) leaves it queued so it can complete after the round-trip.
  const handleAuthModalOpenChange = useCallback((open: boolean) => {
    if (!open && !authInitiatedRef.current) clearPendingAuthAction();
    setShowAuthModal(open);
  }, []);

  // ── Open a saved trip ──────────────────────────────────────────────────────
  const handleOpenSavedTrip = useCallback((variants: ItineraryVariant[], savedPrefs: TripPreferences | null, tripId?: string, savedShareToken?: string | null, saved = true) => {
    // This trip replaces whatever was on screen: supersede any in-flight
    // generation and drop the old trip's context so a later rebuild (retry,
    // variant click, unlock resume) derives from THESE variants — reusing the
    // previous trip's batch here would regenerate the wrong trip.
    runIdRef.current += 1;
    generationContextRef.current = null;
    startedVariantsRef.current = new Set();
    resetOptionShaping();
    setLoadingVariants({});
    setIsGenerating(false);
    setIsReconnecting(false);
    setTripRow(tripId ?? null);
    lastSharedRef.current = null;
    setShareToken(savedShareToken ?? null);
    setShare(null);
    setItineraries(variants);
    setActiveVariant(0);
    if (savedPrefs) { setPreferences(savedPrefs); resetReadings(); }
    setIsSaved(saved);
    setView('results');
  }, [resetReadings, setTripRow, resetOptionShaping]);

  // Start the next trip from a blank form. Supersede any generation still in
  // flight first: it would otherwise finish by writing the previous trip's
  // answers (and its itineraries) back over the reset.
  const handleNewSearch = useCallback(() => {
    runIdRef.current += 1;
    generationContextRef.current = null;
    startedVariantsRef.current = new Set();
    resetOptionShaping();
    setIsGenerating(false);
    setIsReconnecting(false);
    setIsSuggestingThemes(false);
    setIsAnalyzingMedia(false);
    setComparing(false);
    setPreferences(defaultPreferences);
    resetReadings();
    presetFieldsRef.current = {};
    dismissedPlacesRef.current = new Set();
    setDestinationHints(null);
    setItineraries([]);
    setActiveVariant(0);
    setLoadingVariants({});
    setIsSaved(false);
    setTripRow(null);
    lastSharedRef.current = null;
    setShareToken(null);
    setShare(null);
    setView('input');
    // The itinerary that a pending save referred to is gone — drop the queued save.
    clearPendingAuthAction();
  }, [resetReadings, setTripRow, resetOptionShaping]);

  // Generate one variant end to end: stream it, and if the stream dies while the
  // server is still working, poll the job it left behind. Used both for the
  // first variant and for the ones after it.
  const runVariant = useCallback(async (
    theme: ThemeRef,
    ctx: GenerationContext,
    // When set, this run resumes an unlocked preview (writes only the locked
    // days server-side) instead of generating from scratch.
    resumeBatchId?: string,
  ): Promise<{ ok: boolean; stillPending: boolean; error?: unknown }> => {
    const isStale = () => runIdRef.current !== ctx.runId;

    const jobId = ctx.jobIdByTheme[theme.id] ?? crypto.randomUUID();
    ctx.jobIdByTheme[theme.id] = jobId;
    addPendingJob(ctx.batchId, { jobId, themeId: theme.id, name: theme.name, emoji: theme.emoji, destination: theme.destination });

    // Stamp the batch/job identity onto the variant up front — the unlock flow
    // needs it even if this run later fails or the tab reloads.
    setItineraries(prev => prev.map(it =>
      it.id === theme.id ? { ...it, batchId: ctx.batchId, jobId } : it));

    const applyFinalContent = (rawContent: string) => {
      const displayContent = stripPlanningSection(rawContent);
      const structuredData = parseStructuredItinerary(displayContent);
      setItineraries(prev => prev.map(it =>
        it.id === theme.id ? { ...it, content: displayContent, structuredData } : it));
      // An unlock fills in a trip they already know.
      if (!resumeBatchId) setUnopened(prev => ({ ...prev, [theme.id]: true }));
    };

    setLoadingVariants(prev => ({ ...prev, [theme.id]: true }));

    let recoverable = false;
    let error: unknown;

    try {
      const { content, complete } = await generateSingleItinerary(ctx.preferences, theme, (updatedContent) => {
        const displayContent = stripPlanningSection(updatedContent);
        setItineraries(prev => prev.map(it =>
          it.id === theme.id ? { ...it, content: displayContent } : it));
      // A theme set somewhere the batch's research didn't cover researches
      // its own destination.
      }, { jobId, batchId: ctx.batchId, ...(ctx.researchId && (!theme.destination || theme.sharesResearch) ? { researchId: ctx.researchId } : {}) },
      resumeBatchId ? { completeBatchId: resumeBatchId, jobId } : undefined);

      // A stream cut short leaves nothing to show — often literally nothing.
      // Don't call that a success; the server finished and saved the result
      // regardless, so recover it below.
      if (complete && stripPlanningSection(content).trim()) {
        if (isStale()) return { ok: false, stillPending: false };
        applyFinalContent(content);
        setLoadingVariants(prev => ({ ...prev, [theme.id]: false }));
        removePendingJob(ctx.batchId, theme.id);
        return { ok: true, stillPending: false };
      }
      recoverable = true;
    } catch (err) {
      console.error(`Error generating ${theme.id}:`, err);
      error = err;
      // A refused request never produces a job to poll, so there is nothing to
      // recover and no reason to keep the spinner or the batch entry alive.
      recoverable = !(err as { serverRejected?: boolean })?.serverRejected;
    }

    if (isStale()) return { ok: false, stillPending: false, error };

    if (!recoverable) {
      setLoadingVariants(prev => ({ ...prev, [theme.id]: false }));
      removePendingJob(ctx.batchId, theme.id);
      return { ok: false, stillPending: false, error };
    }

    setIsReconnecting(true);
    const result = await pollJobContent(jobId, isStale);
    if (isStale()) return { ok: false, stillPending: false, error };
    setIsReconnecting(false);

    if (result.status === 'complete') applyFinalContent(result.content);
    setLoadingVariants(prev => ({ ...prev, [theme.id]: false }));

    // Only a genuine timeout leaves work the server may still finish; keep that
    // job so a later load can reconnect to it, and drop everything else.
    const stillPending = result.status === 'timeout';
    if (!stillPending) removePendingJob(ctx.batchId, theme.id);

    return { ok: result.status === 'complete', stillPending, error };
  }, [generateSingleItinerary]);

  // One generation at a time. Three variants running concurrently share the
  // same Perplexity and Anthropic rate limits, and in production they starved
  // each other past the edge function's 150s wall clock: 21 simultaneous
  // search calls pushed one variant's research from ~30s to ~114s, another's
  // plan pass from ~79s to ~96s, and both were killed mid-generation while the
  // third — the one that won the race for throughput — finished first. The
  // traveler can only watch one variant anyway, so the others wait their turn.
  // One they open while it waits has its loading flag set immediately, so the
  // loading scene shows while queued.
  const generationChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const enqueueVariant = useCallback((
    theme: ThemeRef,
    ctx: GenerationContext,
    resumeBatchId?: string,
  ): Promise<{ ok: boolean; stillPending: boolean; error?: unknown }> => {
    // Started from the moment it is queued: opening it again while it waits
    // must not queue it twice.
    startedVariantsRef.current.add(theme.id);
    setLoadingVariants(prev => ({ ...prev, [theme.id]: true }));
    const run = generationChainRef.current.then(() => {
      // The queue outlives any single trip: a variant enqueued before a
      // regenerate or reset should not run against the old context.
      if (runIdRef.current !== ctx.runId || discardedRef.current.has(theme.id)) {
        setLoadingVariants(prev => ({ ...prev, [theme.id]: false }));
        // Never ran: if it ends up kept after all, it can still be written.
        if (runIdRef.current === ctx.runId) startedVariantsRef.current.delete(theme.id);
        return { ok: false, stillPending: false };
      }
      return runVariant(theme, ctx, resumeBatchId);
    });
    // Failures propagate to the caller, not down the chain to the next variant.
    generationChainRef.current = run.then(() => undefined, () => undefined);
    return run;
  }, [runVariant]);

  // A rebuilt context (the ref died with a reload) keeps the trip's original
  // batch when the variants carry one — minting a fresh batch here would
  // orphan the batch an unlock has to name, and would make the server treat a
  // retried variant as a new trip.
  const rebuildContextFromVariants = useCallback((): GenerationContext => {
    const batchId = itineraries.find(it => it.batchId)?.batchId ?? crypto.randomUUID();
    const jobIdByTheme: Record<string, string> = {};
    for (const it of itineraries) {
      if (it.jobId) jobIdByTheme[it.id] = it.jobId;
    }
    // The shared research id lived only in the lost context; the server
    // researches a rebuilt variant itself.
    return { preferences, batchId, jobIdByTheme, runId: runIdRef.current, researchId: null };
  }, [itineraries, preferences]);

  // ── Unlock (preview → paid trip) ───────────────────────────────────────────
  const [showUnlockDialog, setShowUnlockDialog] = useState(false);
  const [unlockLoading, setUnlockLoading] = useState(false);

  // ── Paywall (purchaser out of credits) ─────────────────────────────────────
  const [showPaywall, setShowPaywall] = useState(false);
  const [paywallLoadingPack, setPaywallLoadingPack] = useState<CreditPack | null>(null);

  const handlePaywallPurchase = useCallback(async (pack: CreditPack) => {
    setPaywallLoadingPack(pack);
    try {
      await startCheckout(pack);
      // Navigating to Stripe — leave the spinner up.
    } catch (err) {
      setPaywallLoadingPack(null);
      toast({
        title: "Couldn't start checkout",
        description: err instanceof Error ? err.message : "Please try again",
        variant: "destructive",
      });
    }
  }, []);

  // Finish generating every opened variant that still has locked content —
  // the server writes only the missing days per variant. Runs through the
  // same serialized queue as normal generations. A variant whose banked state
  // is gone (409) falls back to a full regeneration, free under the now-
  // entitled batch.
  //
  // Each job gets ONE automatic attempt (the ref below) so a failing resume
  // can't loop; an explicit tap on a locked panel passes force to try again.
  const autoResumeAttemptedRef = useRef<Set<string>>(new Set());
  const resumeLockedVariants = useCallback((opts?: { force?: boolean }) => {
    const ctx = generationContextRef.current ?? rebuildContextFromVariants();
    generationContextRef.current = ctx;
    for (const variant of itineraries) {
      if (!variant.structuredData?.access || !variant.batchId || !variant.jobId) continue;
      if (loadingVariants[variant.id]) continue;
      if (!opts?.force && autoResumeAttemptedRef.current.has(variant.jobId)) continue;
      autoResumeAttemptedRef.current.add(variant.jobId);
      const theme: ThemeRef = {
        id: variant.id, name: variant.name, emoji: variant.emoji,
        tagline: variant.tagline, shape: variant.shape,
        destination: variant.destination, sharesResearch: variant.sharesResearch, note: variant.note,
      };
      void enqueueVariant(theme, ctx, variant.batchId).then(result => {
        if (result.ok || runIdRef.current !== ctx.runId) return;
        const message = result.error instanceof Error ? result.error.message : "";
        if (message === "resume_unavailable") {
          startedVariantsRef.current.delete(variant.id);
          setItineraries(prev => prev.map(it =>
            it.id === variant.id ? { ...it, content: "", structuredData: undefined } : it));
          delete ctx.jobIdByTheme[variant.id];
          void enqueueVariant(theme, ctx);
          return;
        }
        toast({
          title: `Couldn't finish ${variant.name}`,
          description: "Your trip is unlocked — tap the locked section to try again.",
          variant: "destructive",
        });
      });
    }
  }, [itineraries, loadingVariants, enqueueVariant, rebuildContextFromVariants]);

  // Self-heal: a variant can surface locked content for a batch that is
  // already unlocked — e.g. it was still generating when checkout began, so
  // the post-payment resume pass ran before its redacted content arrived via
  // the reconnect poll. Whenever that state appears, finish the variant
  // automatically (the once-per-job guard above keeps failures from looping).
  useEffect(() => {
    const needsResume = itineraries.some(it =>
      it.structuredData?.access && it.batchId && it.jobId &&
      entitlements.entitledBatches.has(it.batchId) &&
      !loadingVariants[it.id] &&
      !autoResumeAttemptedRef.current.has(it.jobId));
    if (needsResume) resumeLockedVariants();
  }, [itineraries, loadingVariants, entitlements.entitledBatches, resumeLockedVariants]);

  // A signed-in user's trip gets a row as soon as its first style is written,
  // saved or not, so every trip they make stays in Your trips (unsaved ones
  // under History). Recorded once per generation batch; a reload finds the
  // row it already has instead of making another.
  const recordedBatchRef = useRef<string | null>(null);
  useEffect(() => {
    if (!user || view !== 'results' || tripRowId) return;
    const batchId = itineraries.find(it => it.batchId)?.batchId;
    if (!batchId || recordedBatchRef.current === batchId) return;
    const variants = shareableVariants(itineraries, loadingVariants, null);
    if (!variants.some(v => v.structuredData)) return;
    recordedBatchRef.current = batchId;
    const runId = runIdRef.current;
    void recordTripRow(user.id, variants, preferences).then(row => {
      // Superseded by another trip, or Save made the row first.
      if (!row || runIdRef.current !== runId || savedTripIdRef.current) return;
      lastSharedRef.current = row.saved ? null : { json: JSON.stringify(variants), variants };
      setTripRow(row.id);
      setIsSaved(row.saved);
    });
  }, [user, view, tripRowId, itineraries, loadingVariants, preferences, setTripRow]);

  // Keep the trip's row in step with the screen: a style finishing, a day
  // edited, hotel pages found, or locked days filled in by an unlock all reach
  // Your trips (and anyone with a share link) without another Save. Each style
  // goes up as soon as it settles; one still streaming stays as the row last
  // had it.
  useEffect(() => {
    if (!user || !tripRowId) return;
    const tripId = tripRowId;
    // Every finished style gets its stop ids before it goes up: a whole-trip
    // link takes in a style written after it was shared, straight from the
    // row, and friends' reactions point at those ids. Adopted here first, so
    // the screen, the row and the link's snapshot all agree; the effect then
    // runs again with them.
    const withIds = new Map<string, { from: ItineraryData; to: ItineraryData }>();
    for (const v of itineraries) {
      const from = v.structuredData;
      if (loadingVariants[v.id] || !from || !Array.isArray(from.days)) continue;
      const { data, minted } = ensureStopIds(from);
      if (minted) withIds.set(v.id, { from, to: data });
    }
    if (withIds.size) {
      setItineraries(prev => prev.map(v => {
        const w = withIds.get(v.id);
        return w && v.structuredData === w.from ? { ...v, structuredData: w.to } : v;
      }));
      return;
    }
    const variants = shareableVariants(itineraries, loadingVariants, lastSharedRef.current?.variants);
    if (variants.every(v => !v.content)) return;
    const json = JSON.stringify(variants);
    if (!lastSharedRef.current) { lastSharedRef.current = { json, variants }; return; }
    if (json === lastSharedRef.current.json) return;
    const timer = setTimeout(() => {
      lastSharedRef.current = { json, variants };
      void syncTripRow(tripId, variants, preferences);
    }, 1500);
    return () => clearTimeout(timer);
  }, [tripRowId, user, itineraries, loadingVariants, preferences]);

  // Each hotel's own Booking.com, Expedia and website pages, looked up once the
  // trip option on screen has finished, so the plan never waits for them (see
  // lib/stayPagesLookup.ts). Only the option being looked at is looked up; the
  // others are when they are opened. Each hotel is asked about once per
  // session, and the answer is kept with the trip so it is not asked again.
  const [stayPagesLoading, setStayPagesLoading] = useState<Record<string, boolean>>({});
  const stayPagesAskedRef = useRef(new Set<string>());
  const lookupItinerary = itineraries[activeVariant];
  useEffect(() => {
    const variant = lookupItinerary;
    if (!variant?.structuredData || loadingVariants[variant.id]) return;
    const asked = stayPagesAskedRef.current;
    const keyFor = (st: { location: string; name: string }) => `${variant.id}\u0000${st.location}\u0000${st.name}`;
    const stays = staysToLookUp(variant.structuredData).filter(st => !asked.has(keyFor(st)));
    if (stays.length === 0) return;
    stays.forEach(st => asked.add(keyFor(st)));
    setStayPagesLoading(prev => ({ ...prev, [variant.id]: true }));
    const apply = (found: FoundStayPages[]) => {
      if (found.length === 0) return;
      setItineraries(prev => prev.map(it => {
        if (it.id !== variant.id || !it.structuredData) return it;
        const next = applyStayPages(it.structuredData, found);
        if (next === it.structuredData) return it;
        return { ...it, content: JSON.stringify(next), structuredData: next };
      }));
    };
    void (async () => {
      const headers = await getHeaders();
      // One request per hotel, so each one's links appear as soon as it is
      // found rather than when the slowest is.
      await Promise.all(stays.map(st => fetchStayPages([st], headers).then(apply)));
      setStayPagesLoading(prev => ({ ...prev, [variant.id]: false }));
    })();
  }, [lookupItinerary, loadingVariants, getHeaders]);

  // Stops changed on the trip whose surrounding text (day titles, highlights,
  // notes, bookings) still has to follow, by option. One pass at a time per
  // option, over the plan as it then is; a pass that fails is let go, since
  // what can be worked out exactly was already corrected with the swap.
  useEffect(() => {
    for (const variant of itineraries) {
      const changes = planSyncs[variant.id];
      if (!changes?.length || !variant.structuredData || loadingVariants[variant.id] || planSyncRunningRef.current.has(variant.id)) continue;
      const runId = runIdRef.current;
      const running = planSyncRunningRef.current;
      running.add(variant.id);
      void (async () => {
        const request = buildPlanSync(variant.structuredData, changes);
        const patch = await fetchPlanPatch(request, await getHeaders());
        // Another trip on screen: ids repeat across trips.
        if (runIdRef.current !== runId) return;
        running.delete(variant.id);
        if (patch) {
          setItineraries(prev => prev.map(it => {
            if (it.id !== variant.id || !it.structuredData) return it;
            const next = applyPlanPatch(it.structuredData, request, patch);
            return { ...it, content: JSON.stringify(next), structuredData: next };
          }));
        }
        setPlanSyncs(prev => ({ ...prev, [variant.id]: (prev[variant.id] ?? []).slice(changes.length) }));
      })();
    }
  }, [itineraries, planSyncs, loadingVariants, getHeaders]);

  // Each trip option's photos and effort lines for the trip chooser, looked
  // up once it has finished (see lib/tripPictures.ts). Every finished option
  // is looked up, not only the one on screen: the switcher's cards and the
  // side-by-side view show all of them. A trip is asked about once per session
  // for the same days and highlights; a failure is retried on the next visit.
  const picturesAskedRef = useRef(new Set<string>());
  useEffect(() => {
    for (const variant of itineraries) {
      const data = variant.structuredData;
      // Not while its highlights and day titles are still being corrected.
      if (!data || loadingVariants[variant.id] || planSyncs[variant.id]?.length || !needsPictures(data)) continue;
      const request = buildPicturesRequest(data);
      const asked = `${variant.id}\u0000${JSON.stringify([request.highlights, request.days.map(d => d.title)])}`;
      if (picturesAskedRef.current.has(asked)) continue;
      picturesAskedRef.current.add(asked);
      void (async () => {
        const found = await fetchTripPictures(request, await getHeaders());
        if (!found) return;
        setItineraries(prev => prev.map(it => {
          if (it.id !== variant.id || !it.structuredData) return it;
          // Only onto the trip it was asked for: an edit may have landed while
          // the lookup ran, and that version gets its own.
          if (JSON.stringify(buildPicturesRequest(it.structuredData)) !== JSON.stringify(request)) return it;
          const next = applyTripPictures(it.structuredData, request, found);
            return { ...it, content: JSON.stringify(next), structuredData: next };
        }));
      })();
    }
  }, [itineraries, loadingVariants, planSyncs, getHeaders]);

  // Photos for the stops of the day on screen (lib/stopPhotos.ts), each place
  // asked about once a visit until it has an answer, which is saved.
  const [shownDay, setShownDay] = useState<{ variantId: string; dayIdx: number } | null>(null);
  const shownVariantId = itineraries[activeVariant]?.id;
  const handleDayShown = useCallback((dayIdx: number) => {
    if (shownVariantId) setShownDay({ variantId: shownVariantId, dayIdx });
  }, [shownVariantId]);
  const stopPhotosAskedRef = useRef(new Set<string>());
  useEffect(() => {
    const variant = itineraries.find(v => v.id === shownDay?.variantId);
    if (!shownDay || !variant?.structuredData || loadingVariants[variant.id]) return;
    const request = buildStopPhotosRequest(variant.structuredData, shownDay.dayIdx);
    const stops = request?.stops.filter(s => !stopPhotosAskedRef.current.has(s.placeId)) ?? [];
    if (!request || stops.length === 0) return;
    for (const s of stops) stopPhotosAskedRef.current.add(s.placeId);
    void (async () => {
      const found = await fetchStopPhotos({ ...request, stops }, await getHeaders());
      if (!found) return;
      setItineraries(prev => prev.map(it => {
        if (it.id !== variant.id || !it.structuredData) return it;
        // Only for places this trip has: ids repeat across trips.
        const own = JSON.stringify(it.structuredData.days);
        const next = applyStopPhotos(it.structuredData, Object.fromEntries(Object.entries(found).filter(([id]) => own.includes(id))));
        return next === it.structuredData ? it : { ...it, content: JSON.stringify(next), structuredData: next };
      }));
    })();
  }, [itineraries, shownDay, loadingVariants, getHeaders]);

  // A photo for each option's card as soon as the option exists, without
  // waiting for its itinerary: one lookup for every option still without one.
  // An option is asked about once per visit; a failed lookup, or one that
  // found no photo, is tried again on the next visit.
  // Asked-about options are remembered by id and what the cover is found
  // from, since ids repeat across trips, and an answer lands only on the
  // option it was asked for: another trip opened meanwhile keeps its own.
  const coversAskedRef = useRef(new Set<string>());
  useEffect(() => {
    const asked = (v: ItineraryVariant) => `${v.id}\u0000${coverKey(v)}`;
    const pending = itineraries.filter(v => needsCover(v) && !coversAskedRef.current.has(asked(v)));
    const options = pending
      .map(v => coverOption(v, preferences.cities[0] ?? '', tripMonth(preferences.startDate, preferences.endDate, preferences.targetMonth)))
      .filter((o): o is NonNullable<typeof o> => !!o);
    if (options.length === 0) return;
    const keyById = new Map(pending.map(v => [v.id, coverKey(v)]));
    for (const v of pending) coversAskedRef.current.add(asked(v));
    void (async () => {
      const found = await fetchTripCovers(options, await getHeaders());
      if (!found) return;
      setItineraries(prev => prev.map(it => {
        const key = keyById.get(it.id);
        if (!found.has(it.id) || key !== coverKey(it) || !needsCover(it)) return it;
        // A miss is not saved: the next visit asks again.
        if (!found.get(it.id)) return it;
        return { ...it, cover: { for: key, photo: found.get(it.id) ?? null } };
      }));
    })();
  }, [itineraries, preferences.cities, preferences.startDate, preferences.endDate, preferences.targetMonth, getHeaders]);

  // What can be shared: the theme on screen once it's written out and not
  // still going, and the whole trip once any theme is.
  const shareCandidate = itineraries[activeVariant];
  const isReady = (v: ItineraryVariant | undefined) => !!v?.structuredData && !loadingVariants[v.id];
  const themeReady = isReady(shareCandidate);
  const readyCount = itineraries.filter(isReady).length;
  const canShare = comparing && itineraries.length > 1 ? readyCount > 0
    : itineraries.length > 1 ? themeReady || readyCount > 0
    : themeReady;

  // A theme's link belongs to that theme: on switching themes, the next Share
  // fetches (or makes) that theme's link instead.
  useEffect(() => {
    if (share?.scope === "theme" && itineraries[activeVariant]?.id !== share.variantId) setShare(null);
  }, [share, itineraries, activeVariant]);

  // Whether the theme on screen has been shared, and how many have weighed
  // in: drives the "Crew's take" button. A theme that was never shared is a
  // 404, which just means no button.
  const [crew, setCrew] = useState<{ tripId: string; variantId: string; weighedIn: number; joined: number } | null>(null);
  const [showCrew, setShowCrew] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const crewVariantId = shareCandidate?.id;
  useEffect(() => {
    const tripId = tripRowId;
    if (!user || !tripId || !crewVariantId) { setCrew(null); return; }
    let cancelled = false;
    crewFeedback(tripId, crewVariantId)
      .then(d => { if (!cancelled) setCrew({ tripId, variantId: crewVariantId, weighedIn: d.counts.weighedIn, joined: d.counts.joined }); })
      .catch(() => { if (!cancelled) setCrew(null); });
    return () => { cancelled = true; };
  }, [user, tripRowId, crewVariantId, share?.token, showCrew]);

  // A locked-content tap on an already-unlocked trip (e.g. the resume failed
  // or the purchase landed on another tab) re-runs the resume instead of
  // asking for money again.
  const handleUnlockRequest = useCallback(() => {
    const batchId = itineraries.find(it => it.batchId)?.batchId;
    if (batchId && entitlements.entitledBatches.has(batchId)) {
      toast({ title: "Finishing your trip...", description: "Filling in the locked days now." });
      resumeLockedVariants({ force: true });
      return;
    }
    setShowUnlockDialog(true);
  }, [itineraries, entitlements.entitledBatches, resumeLockedVariants]);

  // The $5 starter pack unlocks the batch the current trip was generated
  // under. Signed out: queue the purchase and sign in first — the resume
  // effect above sends the user straight to Stripe afterwards.
  const handleUnlockPurchase = useCallback(async () => {
    const unlockBatchId = itineraries.find(it => it.batchId)?.batchId;
    if (!user) {
      clearPendingAuthAction();
      savePendingCheckout({ pack: 'pack_2', unlockBatchId });
      setShowUnlockDialog(false);
      authInitiatedRef.current = false;
      setAuthPurpose('save');
      setShowAuthModal(true);
      return;
    }
    setUnlockLoading(true);
    try {
      await startCheckout('pack_2', unlockBatchId);
      // The browser is navigating to Stripe — leave the spinner up.
    } catch (err) {
      setUnlockLoading(false);
      toast({
        title: "Couldn't start checkout",
        description: err instanceof Error ? err.message : "Please try again",
        variant: "destructive",
      });
    }
  }, [user, itineraries]);

  // ── Checkout return ────────────────────────────────────────────────────────
  // Capture ?checkout=…&session_id=… once and strip it from the URL so a
  // reload can't replay the confirmation.
  const checkoutReturnRef = useRef<{ status: string; sessionId: string | null } | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const status = params.get('checkout');
    if (!status) return;
    checkoutReturnRef.current = { status, sessionId: params.get('session_id') };
    params.delete('checkout');
    params.delete('session_id');
    const rest = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (rest ? `?${rest}` : ''));
    if (status === 'cancelled') {
      checkoutReturnRef.current = null;
      toast({ title: "No charge", description: "Your trip is right where you left it." });
    }
  }, []);

  // Confirm the purchase once the auth session has restored (the redirect
  // lands before Supabase has rehydrated the user). waitForPurchase polls for
  // the webhook and falls back to confirming with Stripe directly.
  useEffect(() => {
    const pending = checkoutReturnRef.current;
    if (!pending || pending.status !== 'success' || !pending.sessionId || !user) return;
    checkoutReturnRef.current = null;
    const sessionId = pending.sessionId;
    (async () => {
      setShowUnlockDialog(false);
      toast({ title: "Confirming your purchase..." });
      const applied = await waitForPurchase(sessionId);
      if (!applied) {
        toast({
          title: "Payment is still processing",
          description: "Your card was charged only if Stripe shows the payment as complete. Reload in a moment — your credits will be here.",
          variant: "destructive",
        });
        return;
      }
      await entitlements.refresh();
      const hasLocked = itineraries.some(it => it.structuredData?.access);
      toast({
        title: hasLocked ? "Trip unlocked!" : "Purchase complete!",
        description: hasLocked
          ? "Filling in the rest of your trip now — plus 1 more full trip on your account."
          : "Your trip credits are ready.",
      });
      if (hasLocked) resumeLockedVariants();
    })();
  }, [user, entitlements, itineraries, resumeLockedVariants]);

  // A variant whose stream was cut off is otherwise stuck: its partial content
  // passes the "already has content" guard and its id is in startedVariants, so
  // re-clicking the tab does nothing and the error card's advice to regenerate
  // had no button. This clears both gates and queues a fresh run.
  const handleRetryVariant = useCallback(() => {
    const theme = itineraries[activeVariant];
    if (!theme || loadingVariants[theme.id]) return;
    startedVariantsRef.current.delete(theme.id);
    setItineraries(prev => prev.map(it =>
      it.id === theme.id ? { ...it, content: "", structuredData: undefined } : it));

    const ctx: GenerationContext = generationContextRef.current ?? rebuildContextFromVariants();
    generationContextRef.current = ctx;
    // A fresh job id: the old one belongs to the run that died.
    delete ctx.jobIdByTheme[theme.id];

    void enqueueVariant(theme, ctx).then(result => {
      if (result.ok) {
        notifyVariantReady(theme, theme.destination?.[0] ?? destinationRef.current);
      } else if (runIdRef.current === ctx.runId) {
        toast({
          title: `Couldn't rebuild ${theme.name}`,
          description: "Please try again in a moment.",
          variant: "destructive",
        });
      }
    });
  }, [itineraries, activeVariant, loadingVariants, enqueueVariant, rebuildContextFromVariants]);

  const itinerariesRef = useRef(itineraries);
  itinerariesRef.current = itineraries;
  const activeVariantRef = useRef(activeVariant);
  activeVariantRef.current = activeVariant;

  // Starts writing an option not written yet (no-op for one already started).
  // `auto`: nobody opened it, so its phone text is sent only if they are on it
  // by the time it's done.
  const startVariant = useCallback((theme: ItineraryVariant, auto = false) => {
    if (theme.content || startedVariantsRef.current.has(theme.id)) return;

    // After a reload the original context is gone, but a variant only needs the
    // preferences and a fresh job id — so rebuild rather than refusing to run.
    const ctx: GenerationContext = generationContextRef.current ?? rebuildContextFromVariants();
    generationContextRef.current = ctx;

    void enqueueVariant(theme, ctx).then(result => {
      // Passed on while it was being written: nothing to tell them.
      if (discardedRef.current.has(theme.id)) return;
      if (result.ok) {
        const onScreen = itinerariesRef.current[activeVariantRef.current]?.id === theme.id;
        if (!auto || onScreen) notifyVariantReady(theme, theme.destination?.[0] ?? destinationRef.current);
        return;
      }
      if (runIdRef.current !== ctx.runId) return;
      toast({
        title: `Couldn't load ${theme.name}`,
        description: result.error instanceof Error
          ? result.error.message
          : result.stillPending
            ? "It didn't come through — reload to pick it up, or try again"
            : "Please try again",
        variant: "destructive",
      });
    });
  }, [enqueueVariant, rebuildContextFromVariants]);

  // Write every option of a new trip, first to last, without waiting for each
  // to be opened. The next one is picked only once nothing is being written, so
  // one the traveler opens meanwhile (already queued by then) goes first.
  useEffect(() => {
    if (isGenerating || autoWriteRunRef.current !== runIdRef.current) return;
    if (Object.values(loadingVariants).some(Boolean)) return;
    const next = itineraries.find(it =>
      !it.content && !startedVariantsRef.current.has(it.id) &&
      !replacingOptions[it.id] && !discardedRef.current.has(it.id));
    if (next) startVariant(next, true);
  }, [isGenerating, itineraries, loadingVariants, replacingOptions, startVariant]);

  const handleSelectVariant = useCallback((index: number) => {
    setActiveVariant(index);
    const theme = itineraries[index];
    if (theme && !replacingOptions[theme.id]) startVariant(theme);
  }, [itineraries, replacingOptions, startVariant]);

  // ── Shaping the options ────────────────────────────────────────────────────
  // The traveler can pass on an option before (or after) it is written: swap
  // it for a new one, remove it, or keep it with a note for when it is
  // written. And they can ask for another. What they passed on, and why, goes
  // into their preferences, so every later suggestion steers away from it.
  // New options are only suggested here, not written: on a new trip each is
  // written in its turn like the others, on a saved one when it is opened (or
  // straight away when it takes the open slot).
  const comparingRef = useRef(comparing);
  comparingRef.current = comparing;

  // Every id this trip has used, passed-on ones too: a reused id would be
  // taken for an option already started.
  const usedOptionIds = useCallback(() => new Set([
    ...itinerariesRef.current.map(o => o.id),
    ...discardedRef.current,
    ...claimedIdsRef.current,
    ...(preferencesRef.current.passedOptions ?? []).flatMap(p => (p.id ? [p.id] : [])),
  ]), []);

  const suggestMoreOptions = useCallback(async (prefs: TripPreferences, ask: string, swap = false): Promise<ItineraryVariant> => {
    // The options they are keeping: not the ones they passed on, including
    // any other swap still in flight.
    const keep = itinerariesRef.current.filter(o => !discardedRef.current.has(o.id));
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/suggest-themes`, {
      method: "POST", headers: await getHeaders(),
      body: JSON.stringify({
        preferences: plannerPreferences(prefs),
        more: { count: 1, current: currentOptions(keep), taken: [...usedOptionIds()].slice(-40), ask, swap },
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Couldn't find another option");
    const theme = (data.themes as ThemeRef[] | undefined)?.[0];
    if (!theme?.id || !theme.name) throw new Error("Couldn't find another option");
    return { ...theme, content: "" };
  }, [getHeaders, usedOptionIds]);

  // Gives a new option an id no option of this trip has had, as it lands.
  const claimOptionId = useCallback((fresh: ItineraryVariant): ItineraryVariant => {
    const id = uniqueOptionId(fresh.id, usedOptionIds());
    claimedIdsRef.current.add(id);
    return { ...fresh, id };
  }, [usedOptionIds]);

  const handlePassOption = useCallback(async (index: number, action: PassAction, reason: string) => {
    const option = itineraries[index];
    if (!option) return;

    if (action === 'note') {
      if (option.content || loadingVariants[option.id]) return;
      setItineraries(prev => prev.map(it => (it.id === option.id ? { ...it, note: reason } : it)));
      toast({ title: "Got it", description: `We'll plan ${option.name} with that in mind.` });
      return;
    }
    if (action === 'remove' && itineraries.length < 2) return;

    discardedRef.current.add(option.id);
    const prefs: TripPreferences = {
      ...preferencesRef.current,
      passedOptions: addPassed(preferencesRef.current.passedOptions, passedFrom(option, reason)),
    };
    setPreferences(prefs);
    // A run already under way finishes on the server; there's just no point
    // reconnecting to it after a reload.
    const batchId = option.batchId ?? generationContextRef.current?.batchId;
    if (batchId) removePendingJob(batchId, option.id);

    const dropOption = () => {
      const at = itinerariesRef.current.findIndex(it => it.id === option.id);
      if (at < 0) return;
      const wasOpen = at === activeVariantRef.current;
      const next = withoutOption(itinerariesRef.current, at, activeVariantRef.current);
      setItineraries(next.options);
      setActiveVariant(next.activeIndex);
      // None of the rest written yet: write the one that opens, as opening it would.
      const opened = next.options[next.activeIndex];
      if (wasOpen && opened && !comparingRef.current) startVariant(opened);
    };

    if (action === 'remove') {
      dropOption();
      return;
    }

    // Swap: the card holds its place while the new option is found.
    const runId = runIdRef.current;
    setReplacingOptions(prev => ({ ...prev, [option.id]: true }));
    try {
      const suggested = await suggestMoreOptions(prefs, "", true);
      if (runIdRef.current !== runId) return;
      const at = itinerariesRef.current.findIndex(it => it.id === option.id);
      if (at < 0) return;
      const fresh = claimOptionId(suggested);
      setItineraries(prev => prev.map(it => (it.id === option.id ? fresh : it)));
      // In the open slot it is what they're looking at, so write it now.
      if (at === activeVariantRef.current && !comparingRef.current) startVariant(fresh);
    } catch (error) {
      if (runIdRef.current !== runId) return;
      if (itinerariesRef.current.length > 1) {
        dropOption();
        toast({
          title: `Removed ${option.name}`,
          description: "We couldn't find a new option just now. Try Add an option in a moment.",
        });
      } else {
        // The only option stays: a trip with none would have nothing to show.
        // It is no longer passed on, so later suggestions may sit beside it.
        discardedRef.current.delete(option.id);
        setPreferences(prev => ({
          ...prev,
          passedOptions: (prev.passedOptions ?? []).filter(p => p.id !== option.id),
        }));
        toast({
          title: "Couldn't find a new option",
          description: error instanceof Error ? error.message : "Please try again",
          variant: "destructive",
        });
      }
    } finally {
      if (runIdRef.current === runId) {
        setReplacingOptions(prev => { const { [option.id]: _, ...rest } = prev; return rest; });
      }
    }
  }, [itineraries, loadingVariants, suggestMoreOptions, claimOptionId, startVariant]);

  const handleAddOption = useCallback(async (ask: string) => {
    if (itinerariesRef.current.length + addingOptions >= MAX_OPTIONS) return;
    const runId = runIdRef.current;
    setAddingOptions(n => n + 1);
    try {
      const suggested = await suggestMoreOptions(preferencesRef.current, ask);
      if (runIdRef.current !== runId) return;
      const fresh = claimOptionId(suggested);
      setItineraries(prev => [...prev, fresh]);
    } catch (error) {
      if (runIdRef.current !== runId) return;
      toast({
        title: "Couldn't add an option",
        description: error instanceof Error ? error.message : "Please try again",
        variant: "destructive",
      });
    } finally {
      if (runIdRef.current === runId) setAddingOptions(n => Math.max(0, n - 1));
    }
  }, [addingOptions, suggestMoreOptions, claimOptionId]);

  // ── Generate ───────────────────────────────────────────────────────────────
  const handleGenerate = useCallback(async (pendingCity?: string) => {
    setComparing(false);
    const effectiveCities = pendingCity && !preferences.cities.includes(pendingCity)
      ? [...preferences.cities, pendingCity] : preferences.cities;
    let effectivePreferences: TripPreferences = { ...preferences, cities: effectiveCities };
    if (pendingCity && !preferences.cities.includes(pendingCity)) setPreferences(effectivePreferences);

    const hasInspiration = effectivePreferences.media.length > 0 || effectiveCities.length > 0 || effectivePreferences.additionalNotes.trim();
    if (!hasInspiration) {
      toast({ title: "Add some inspiration", description: "Drop some travel photos, add links, or list cities you want to visit", variant: "destructive" });
      return;
    }

    // No client-side paywall pre-check here on purpose: only the server knows
    // whether the paywall is switched on, and a purchaser must generate
    // normally with PAYWALL=off. An out-of-credits purchaser costs one cheap
    // themes call before the server's 402 routes them to the paywall below.

    // Supersede any in-flight reconnect from a previous session.
    const runId = ++runIdRef.current;
    const isStale = () => runIdRef.current !== runId;
    setIsReconnecting(false);
    resetOptionShaping();

    setIsGenerating(true);
    setItineraries([]);
    setActiveVariant(0);
    setIsSaved(false);
    setTripRow(null); // a fresh trip gets a fresh saved_trips row
    lastSharedRef.current = null;
    setShareToken(null);
    setShare(null);
    setView('results');

    try {
      // Read the notes in parallel with the media, unless the pause in typing
      // already did. Capped so a slow read never holds up the trip: the planner
      // reads the notes itself either way, this only lines the form up with them.
      const notesKeyNow = JSON.stringify([
        effectivePreferences.additionalNotes.trim(),
        effectivePreferences.media.map(m => m.caption?.trim() ?? '').filter(Boolean),
      ]);
      const notesDone: Promise<{ reading: TripReading | null; places: string[]; eventPlace?: string } | null> =
        notesReading?.key === notesKeyNow ? Promise.resolve(notesReading)
        : !effectivePreferences.additionalNotes.trim() && !effectivePreferences.media.some(m => m.caption?.trim()) ? Promise.resolve(null)
        : Promise.race([
            readNotes(notesKeyNow, effectivePreferences.additionalNotes.trim(), effectivePreferences.media.map(m => m.caption?.trim() ?? '').filter(Boolean)),
            new Promise<null>(resolve => setTimeout(() => resolve(null), 6000)),
          ]);

      let mediaNow = mediaReadingRef.current;
      const mediaWithUrls = effectivePreferences.media.filter(m => m.url);
      if (mediaWithUrls.length > 0) {
        setIsAnalyzingMedia(true);
        // Interleave so the analyzer's 20-image cap keeps some of every photo
        // and video (a video sends up to 10 frames, a photo post up to 20). Media read when it was
        // added isn't paid for twice.
        const allImageUrls = interleave(mediaWithUrls.map(item =>
          item.type === 'image' && item.url ? [item.url]
          : item.type === 'video' && item.frameUrls?.length ? item.frameUrls
          : []
        )).filter(url => !analyzedUrlsRef.current.has(url));
        const hasPhotos = mediaWithUrls.some(item => item.type === 'image' && item.url);
        const hasVideoFrames = mediaWithUrls.some(item => item.type === 'video' && item.frameUrls?.length);
        if (allImageUrls.length > 0) {
          const source = hasPhotos && hasVideoFrames ? 'mixed' : hasVideoFrames ? 'video' : 'image';
          const { destinations: identified, reading, error: detectError } = await analyzeInspiration(
            allImageUrls, source, mediaWithUrls.map(m => m.caption?.trim() ?? '').filter(Boolean));
          if (isStale()) return;
          if (detectError) toast({ title: "Couldn't identify locations from your media", description: detectError });
          if (reading) {
            mediaNow = mergeReadings(mediaNow, reading);
            setMediaReading(mediaNow);
          }
          const spotted = identified
            .filter(d => d.confidence === 'high' || d.confidence === 'medium')
            .map(d => d.location)
            .filter(loc => !isDismissed(loc));
          // Kept on the item too, when it was read on its own, so the trip
          // can say where each piece of inspiration is
          effectivePreferences = { ...effectivePreferences, media: withItemPlaces(effectivePreferences.media, allImageUrls, spotted) };
          const cities = addPlaces(effectivePreferences.cities, spotted);
          const newLocations = cities.slice(effectivePreferences.cities.length);
          if (newLocations.length > 0) {
            effectivePreferences = { ...effectivePreferences, cities };
            setPreferences(effectivePreferences);
            toast({ title: `📍 Found ${newLocations.length} destination${newLocations.length > 1 ? 's' : ''} in your photos!`, description: newLocations.join(', ') });
          }
        }
        setIsAnalyzingMedia(false);
      }

      // Whatever was read reaches the plan through the same form fields the
      // traveler would have set
      const notesNow = await notesDone;
      if (isStale()) return;
      if (notesNow) {
        effectivePreferences = applyNotePlaces(effectivePreferences, notesNow.places, notesNow.eventPlace);
        if (notesNow !== notesReading) setNotesReading({ key: notesKeyNow, ...notesNow });
      }
      effectivePreferences = fillForm(effectivePreferences, targetsFor(mediaNow, notesNow?.reading, hintsRef.current));
      setPreferences(effectivePreferences);

      // Themes and the shared research start together: the searches are the
      // slow half and would otherwise wait on the theme call for nothing. When
      // no destination was given, the theme call waits only for the research
      // pass to pick one, and sets the first theme there.
      const batchId = crypto.randomUUID();
      const researchId = crypto.randomUUID();
      const researchDone = researchTrip(effectivePreferences, batchId, researchId);

      setIsSuggestingThemes(true);
      const themes = await suggestThemes(effectivePreferences, researchId);
      if (themes.length === 0) throw new Error("No themes came back for this trip — try adding more detail");
      setIsSuggestingThemes(false);
      const options = themes.map(t => ({ ...t, content: "" }));
      setItineraries(options);
      // The first is written before the next render, and is told of the others.
      itinerariesRef.current = options;
      setLoadingVariants({});

      // Generate the first variant now; the rest follow one at a time once it
      // is done (see the effect after startVariant), so the first is on screen
      // as soon as it can be.
      const ctx: GenerationContext = {
        preferences: effectivePreferences,
        batchId,
        jobIdByTheme: {},
        runId,
        // Every variant of this trip reuses the one research pass, including
        // the ones generated after the first.
        researchId,
      };
      generationContextRef.current = ctx;
      // A failed pass is already marked failed server-side, so waiting
      // variants fall back on their own; this just spares later variants the
      // lookup.
      void researchDone.then(ok => { if (!ok) ctx.researchId = null; });
      startedVariantsRef.current = new Set();
      autoWriteRunRef.current = runId;

      const result = await enqueueVariant(themes[0], ctx);
      if (isStale()) return; // a newer generation took over while we streamed

      if (discardedRef.current.has(themes[0].id)) {
        // Passed on while it was being written: nothing to announce.
      } else if (result.ok) {
        notifyVariantReady(themes[0], themes[0].destination?.[0] ?? destinationRef.current);
        toast({
          title: `${themes[0].emoji} ${themes[0].name} is ready!`,
          description: themes.length > 1
            ? "Have a look while we plan the other options"
            : "Explore your trip below",
        });
      } else if (result.error instanceof Error && result.error.message === 'payment_required') {
        // Stale client state slipped past the pre-check — the server said pay.
        autoWriteRunRef.current = null;
        setView('input');
        setShowPaywall(true);
      } else {
        toast({
          title: "Couldn't load your itinerary",
          description: result.error instanceof Error
            ? result.error.message
            : result.stillPending
              ? "The connection dropped before it arrived. Please try again."
              : "Please try again.",
          variant: "destructive",
        });
      }
    } catch (error) {
      if (isStale()) return;
      console.error("Error in generation flow:", error);
      toast({ title: "Something went wrong", description: error instanceof Error ? error.message : "Please try again later", variant: "destructive" });
    } finally {
      // A newer run owns these flags now — leave them alone.
      if (!isStale()) {
        setIsGenerating(false);
        setIsReconnecting(false);
        setIsSuggestingThemes(false);
        setIsAnalyzingMedia(false);
      }
    }
  }, [preferences, suggestThemes, researchTrip, enqueueVariant, analyzeInspiration, notesReading, readNotes, applyNotePlaces, fillForm, targetsFor, setTripRow, resetOptionShaping]);

  // What the open option's page and its edits take the trip's places to be.
  const currentPreferences = useMemo(() => forOption(preferences, itineraries[activeVariant]), [preferences, itineraries, activeVariant]);

  // A swapped stop goes into the trip itself, so the overview, map, bookings,
  // saved trip and later edits all have it; the text around it follows (see
  // the plan sync effect above).
  const handleSwapStop = useCallback((variantId: string, spot: StopSpot, replacement: StopReplacement) => {
    const variant = itinerariesRef.current.find(v => v.id === variantId);
    if (!variant?.structuredData) return;
    const swap = (plan: ItineraryData) =>
      swapStop(plan, spot, replacement, partySize(preferences.travelers, preferences.groupSize));
    const next = swap(variant.structuredData);
    const changes = planChanges(variant.structuredData, next);
    if (!changes.length) return;
    swapsDuringEditRef.current.get(variant.id)?.push(swap);
    setItineraries(prev => prev.map(it => {
      if (it.id !== variant.id || !it.structuredData) return it;
      const plan = swap(it.structuredData);
      return { ...it, content: JSON.stringify(plan), structuredData: plan };
    }));
    setPlanSyncs(prev => ({ ...prev, [variant.id]: [...(prev[variant.id] ?? []), ...changes] }));
  }, [preferences.travelers, preferences.groupSize]);

  const handleEdit = useCallback(async (editRequest: string, appliedIdea?: string) => {
    const current = itineraries[activeVariant];
    if (!current) return;
    const controller = new AbortController();
    setPendingEdits(prev => ({ ...prev, [current.id]: controller }));
    swapsDuringEditRef.current.set(current.id, []);
    toast({ title: "Processing your changes...", description: "Updating the itinerary based on your request" });
    setLoadingVariants(prev => ({ ...prev, [current.id]: true }));
    try {
      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/edit-itinerary`, {
        method: "POST", headers: await getHeaders(), signal: controller.signal,
        body: JSON.stringify({ editRequest, currentItinerary: buildEditableItinerary(current), themeTitle: `${current.emoji} ${current.name}`, tripPreferences: plannerPreferences(withAddedDays(forOption(preferences, current), current.structuredData)) }),
      });
      if (!response.ok) { const e = await response.json().catch(() => ({})); throw new Error(e.error || "Failed to edit itinerary"); }
      const data = await response.json();
      controller.signal.throwIfAborted();
      const displayContent = stripPlanningSection(data.updatedItinerary);
      if (current.structuredData) {
        // A structured trip must stay structured — dropping structuredData here
        // would silently fall back to the legacy markdown renderer, and
        // committing malformed structured data would crash the renderer.
        const edited = mergeEditedItinerary(displayContent, current.structuredData);
        if (!edited) {
          throw new Error("The updated itinerary came back in an unexpected format. Please try again.");
        }
        const merged = appliedIdea ? withoutIdea(edited, appliedIdea) : edited;
        // A stop swapped while the edit ran is not in what came back: put it in again.
        const next = (swapsDuringEditRef.current.get(current.id) ?? []).reduce((plan, swap) => swap(plan), merged);
        setItineraries(prev => prev.map(it =>
          it.id === current.id ? { ...it, content: JSON.stringify(next), structuredData: next } : it
        ));
      } else {
        setItineraries(prev => prev.map(it =>
          it.id === current.id ? { ...it, content: displayContent, structuredData: undefined } : it
        ));
      }
      toast({ title: "Changes applied!", description: "Your itinerary has been updated" });
    } catch (error) {
      if (controller.signal.aborted) {
        toast({ title: "Changes cancelled", description: "Your itinerary is as it was" });
        return;
      }
      toast({ title: "Edit failed", description: error instanceof Error ? error.message : "Something went wrong", variant: "destructive" });
    } finally {
      swapsDuringEditRef.current.delete(current.id);
      setPendingEdits(({ [current.id]: _done, ...rest }) => rest);
      setLoadingVariants(prev => ({ ...prev, [current.id]: false }));
    }
  }, [itineraries, activeVariant, getHeaders, preferences]);

  const currentItinerary = itineraries[activeVariant];
  const pendingEdit = currentItinerary && pendingEdits[currentItinerary.id];

  // Asking for another option, from the sentence above the options.
  const canAddOption = itineraries.length + addingOptions < MAX_OPTIONS;
  const inlineLink = "font-medium text-primary underline underline-offset-4 hover:text-foreground transition-colors";

  // First name for the personalized greeting
  const firstName = firstNameOf(user);

  // Save, the crew's take and share act on the whole trip: beside the open
  // trip's title, or beside the options while they are compared.
  const tripActions = (
    <div className="flex shrink-0 items-center gap-1">
      {crew && crew.variantId === crewVariantId && (
        <button
          onClick={() => setShowCrew(true)}
          className="flex h-11 items-center gap-2 rounded-full px-2.5 text-sm font-medium text-foreground hover:text-primary transition-colors"
        >
          <Users className="w-4 h-4" />
          <span className="hidden sm:inline">Crew's take</span>
          <span className="sr-only sm:hidden">Crew's take</span>
          {crew.weighedIn > 0 && (
            <span className="rounded-full bg-marigold px-1.5 text-xs font-bold text-foreground">{crew.weighedIn}</span>
          )}
        </button>
      )}
      <button
        onClick={handleSaveTrip}
        disabled={isSaving}
        aria-pressed={isSaved}
        aria-label={isSaved ? "Remove from saved" : "Save trip"}
        title={isSaved ? "Saved · tap to remove" : "Save trip"}
        className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
      >
        {isSaving ? (
          <BookmarkLoader className="w-4 h-4 animate-spin" />
        ) : isSaved ? (
          <BookmarkCheck className="w-4 h-4 text-foreground" />
        ) : (
          <Bookmark className="w-4 h-4" />
        )}
      </button>
      {/* A sheet holds one plan, so it waits until one is open. */}
      {!(comparing && itineraries.length > 1) && (
        <button
          onClick={() => setShowExport(true)}
          disabled={!themeReady}
          aria-label="Export to a spreadsheet"
          title="Export to a spreadsheet"
          className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
        >
          <Sheet className="w-4 h-4" />
        </button>
      )}
      <button
        onClick={handleShareTrip}
        disabled={isSaving || !canShare}
        aria-label="Share"
        title="Share"
        className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
      >
        <Share2 className="w-4 h-4" />
      </button>
    </div>
  );

  // ── Shared top nav ─────────────────────────────────────────────────────────
  const ResultsNav = () => (
    <div className="sticky top-0 z-30 bg-background border-b border-border">
      <div className="container max-w-4xl mx-auto flex items-center justify-between px-4 py-3">
        <button
          onClick={() => setView('input')}
          className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
        >
          <ChevronLeft className="w-4 h-4" />
          Back
        </button>
        <HomeLink onNavigate={handleNewSearch} aria-label="Travellin' home" className="flex items-center gap-2">
          <img src="/favicon.svg" alt="" className="w-5 h-5" />
          <span className="font-display text-lg leading-none">Travellin'</span>
        </HomeLink>
        <div className="flex items-center gap-2">
          <HomeLink
            onNavigate={handleNewSearch}
            className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span className="hidden sm:inline">New Search</span>
          </HomeLink>
          <UserMenu />
        </div>
      </div>
    </div>
  );

  // ── Saved trips list ───────────────────────────────────────────────────────
  if (view === 'saved-list') {
    return (
      <>
        <SavedTripsList onBack={() => setView('input')} onHome={handleNewSearch} onOpen={handleOpenSavedTrip} />
        <AuthModal
          open={showAuthModal}
          onOpenChange={handleAuthModalOpenChange}
          onSignInStart={() => { authInitiatedRef.current = true; }}
          purpose={authPurpose}
        />
      </>
    );
  }

  // ── Results screen ─────────────────────────────────────────────────────────
  if (view === 'results') {
    return (
      <div className="min-h-screen bg-background">
        <ResultsNav />
        <main className="container pb-20">
          <div className="max-w-4xl mx-auto pt-6 space-y-6">
            {/* Reconnect indicator — server kept generating while the tab was away */}
            {isReconnecting && (
              <div className="bg-card rounded-2xl shadow-medium p-6 flex items-center gap-4 animate-slide-up">
                <div className="w-10 h-10 rounded-full bg-accent text-foreground flex items-center justify-center">
                  <RefreshCw className="w-5 h-5 animate-spin" />
                </div>
                <div>
                  <p className="font-medium text-foreground">Finishing your itineraries...</p>
                  <p className="text-sm text-muted-foreground">
                    Generation kept running while you were away — picking up the results now
                  </p>
                </div>
              </div>
            )}

            {/* The trip options: say plainly that these are alternatives to pick between */}
            {itineraries.length > 0 && (
              <div className="space-y-3">
                {/* What they asked for, in their words and pictures, so the
                    options read as answers to it and one trip looks unlike
                    another */}
                <TripWish wish={tripWish(preferences)} inspiration={inspirationItems(preferences)} />
                {itineraries.length > 1 && (
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h1 className="font-display text-2xl text-foreground leading-tight">
                        {itineraries.length} ways to do this trip
                      </h1>
                      <p className="mt-0.5 text-sm text-muted-foreground">
                        Pick one to see its plan, or{" "}
                        <button
                          onClick={() => setComparing(c => !c)}
                          aria-pressed={comparing}
                          className={inlineLink}
                        >
                          {comparing ? "go back to one trip" : "compare them side by side"}
                        </button>
                      </p>
                    </div>
                    {comparing && tripActions}
                  </div>
                )}
                <ItinerarySwitcher
                  variants={itineraries}
                  activeIndex={activeVariant}
                  onSelect={(i) => { setComparing(false); handleSelectVariant(i); }}
                  loadingVariants={loadingVariants}
                  unopened={unopened}
                  noneActive={comparing && itineraries.length > 1}
                  onPass={(i, action, reason) => { void handlePassOption(i, action, reason); }}
                  replacing={replacingOptions}
                  adding={addingOptions}
                  onAdd={canAddOption ? ask => { void handleAddOption(ask); } : undefined}
                />
              </div>
            )}

            {comparing && itineraries.length > 1 && (
              <TripCompare
                variants={itineraries}
                loadingVariants={loadingVariants}
                onOpen={(i) => { setComparing(false); handleSelectVariant(i); }}
              />
            )}

            {/* Summary card — markdown fallback only */}
            {currentItinerary?.content && !loadingVariants[currentItinerary.id] && !currentItinerary.structuredData && (
              <TripSummaryCard data={currentItinerary.structuredData} departureCity={[preferences.departureCity, ...(preferences.extraDepartures ?? [])].filter(Boolean).map(currentAirportValue).join(' · ')} startDate={preferences.startDate} {...withAddedDays({ endDate: preferences.endDate, durationDays: preferences.durationDays }, currentItinerary.structuredData)} />
            )}

            {/* Itinerary card */}
            {(itineraries.length > 0 || isGenerating) && !(comparing && itineraries.length > 1) && (
              <div
                className="bg-card rounded-2xl shadow-medium"
                // Where the two sticky bars above end, for anything inside the
                // card that sticks too (the tabs, the day view's jump bar). 57px is the
                // app bar; the title's height varies with how it wraps.
                style={{ '--itinerary-sticky-top': `${57 + tripHeaderHeight}px` } as CSSProperties}
              >
                {/* Only the title stays while reading; the line above it and
                    the tagline scroll away, and the tabs stick below it. */}
                <div className="px-6 pt-4 md:px-8">
                  {itineraries.length > 1 && currentItinerary && (
                    <p className="text-xs text-muted-foreground">Option {activeVariant + 1} of {itineraries.length}</p>
                  )}
                </div>
                <div ref={tripHeaderRef} className="sticky top-[57px] z-[25] bg-card px-6 py-1 md:px-8 flex items-center justify-between gap-4">
                  <h2 className="min-w-0 font-display text-xl text-foreground leading-tight sm:text-2xl">
                    {currentItinerary
                      ? `${currentItinerary.emoji} ${currentItinerary.name}`
                      : preferences.cities[0] ? `Your ${tripPlaceName(preferences.cities).split(/[,(]/)[0].trim()} trip` : "Your trip"}
                  </h2>
                  {currentItinerary && tripActions}
                </div>
                {/* Before themes exist there is nothing true to say here yet */}
                {(currentItinerary?.structuredData?.summary?.vibeSummary || currentItinerary?.tagline) && (
                  <p className="px-6 pb-2 text-sm text-muted-foreground leading-snug md:px-8">
                    {currentItinerary?.structuredData?.summary?.vibeSummary || currentItinerary?.tagline}
                  </p>
                )}
                {/* The header above already pads this edge: no full top padding here */}
                <div className="px-6 pb-6 pt-1 md:px-8 md:pb-8 md:pt-2">
                  <ItineraryOutput
                    itinerary={currentItinerary?.content || ""}
                    structuredData={currentItinerary?.structuredData}
                    isLoading={(isGenerating || !!(currentItinerary && loadingVariants[currentItinerary.id])) && !currentItinerary?.content}
                    loadingHeadline={
                      isAnalyzingMedia
                        ? "Reading your inspiration photos…"
                        : isSuggestingThemes
                          ? "Dreaming up trip themes…"
                          : undefined
                    }
                    isStreaming={!!(currentItinerary?.content && loadingVariants[currentItinerary?.id])}
                    isEditing={currentItinerary ? loadingVariants[currentItinerary.id] && !isGenerating : false}
                    onRetry={handleRetryVariant}
                    onEdit={handleEdit}
                    onCancelEdit={pendingEdit ? () => pendingEdit.abort() : undefined}
                    themeTitle={currentItinerary ? `${currentItinerary.emoji} ${currentItinerary.name}` : undefined}
                    tripPreferences={currentPreferences}
                    onUnlockRequest={handleUnlockRequest}
                    stayPagesLoading={!!(currentItinerary && stayPagesLoading[currentItinerary.id])}
                    onDayShown={handleDayShown}
                    // Named here, not looked up on arrival: another option may be open by then.
                    onSwapStop={currentItinerary ? (spot, to) => handleSwapStop(currentItinerary.id, spot, to) : undefined}
                    tripKey={currentItinerary?.id}
                  />
                </div>
              </div>
            )}
          </div>
        </main>
        <AuthModal
          open={showAuthModal}
          onOpenChange={handleAuthModalOpenChange}
          onSignInStart={() => { authInitiatedRef.current = true; }}
          purpose={authPurpose}
        />
        {crew && (
          <CrewFeedbackDialog
            open={showCrew}
            onOpenChange={setShowCrew}
            tripId={crew.tripId}
            variantId={crew.variantId}
            themeLabel={(() => { const v = itineraries.find(it => it.id === crew.variantId); return v ? `${v.emoji} ${v.name}` : ""; })()}
            themeLabels={Object.fromEntries(itineraries.map(it => [it.id, `${it.emoji} ${it.name}`.trim()]))}
            // The server already saved the new version as this theme's plan;
            // show it here too, so a later save doesn't put the old one back.
            onPublished={p => setItineraries(prev => prev.map(it =>
              it.id === crew.variantId ? { ...it, content: JSON.stringify(p.itinerary), structuredData: p.itinerary } : it))}
          />
        )}
        <ShareDialog
          open={showShareDialog}
          onOpenChange={setShowShareDialog}
          step={shareStep}
          scope={shareScope}
          onChoose={beginShare}
          url={share ? feedbackUrlFor(share.token) : null}
          themeLabel={shareCandidate ? `${shareCandidate.emoji} ${shareCandidate.name}`.trim() : "this trip"}
          themeReady={themeReady}
          themeCount={itineraries.length}
          readyCount={readyCount}
          organizerName={share?.organizerName ?? firstName}
          onOrganizerNameChange={handleOrganizerNameChange}
          hasLockedContent={shareScope === "trip"
            ? itineraries.some(v => isReady(v) && !!v.structuredData?.access)
            : !!shareCandidate?.structuredData?.access}
          onStopSharing={handleStopSharing}
        />
        {shareCandidate?.structuredData && (
          <ExportDialog
            open={showExport}
            onOpenChange={setShowExport}
            data={shareCandidate.structuredData}
            preferences={preferences}
            themeName={shareCandidate.name}
            hasLockedContent={!!shareCandidate.structuredData.access}
          />
        )}
        <UnlockDialog
          open={showUnlockDialog}
          onOpenChange={setShowUnlockDialog}
          onUnlock={handleUnlockPurchase}
          loading={unlockLoading}
        />
        <PaywallModal
          open={showPaywall}
          onOpenChange={setShowPaywall}
          onPurchase={handlePaywallPurchase}
          loadingPack={paywallLoadingPack}
        />
      </div>
    );
  }

  // ── Input screen ───────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-background">
      <header className="container max-w-6xl">
        <div className="flex items-center justify-between gap-4 border-b border-foreground py-4">
          <HomeLink
            onNavigate={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            aria-label="Travellin' home"
            className="flex items-center gap-2.5"
          >
            <img src="/favicon.svg" alt="" className="h-7 w-7" />
            <span className="font-display text-2xl leading-none">Travellin'</span>
          </HomeLink>
          <div className="flex items-center gap-5">
            <button
              onClick={handleViewSavedTrips}
              className="min-h-11 text-[15px] underline-offset-4 hover:underline"
            >
              Your trips
            </button>
            <UserMenu />
          </div>
        </div>

        {/* The hero belongs to the first step; after that the form needs the room */}
        {inputStep === 0 && (
          <>
            <h1 className="mt-10 font-display text-6xl leading-[0.95] text-balance md:mt-14 md:text-8xl lg:text-9xl">
              {firstName ? `Where to next, ${firstName}?` : "Where to next?"}
            </h1>
            <p className="mt-6 max-w-2xl text-lg text-muted-foreground">
              Drop your saved TikToks, tell us your vibe, and get an itinerary built around them, with flights, hidden gems and local favorites.
            </p>
          </>
        )}
      </header>

      <main className="container max-w-6xl pb-20 pt-10">
        <div>
          <TripInputForm
            preferences={preferences}
            onPreferencesChange={handleFormPreferencesChange}
            onGenerate={handleGenerate}
            isGenerating={isGenerating}
            isIdentifyingLocations={isIdentifyingLocations}
            isReadingNotes={notesInFlight && notesPending}
            isFillingForm={isFillingForm}
            isWaitingForBestTime={isWaitingForBestTime}
            onInspirationSettled={readNotesNow}
            inferred={filledFields}
            inferredFrom={inferredFrom}
            destinationHints={destinationHints}
            onStepChange={setInputStep}
            onFramesReady={async (frameUrls, source, captions) => {
              setIsIdentifyingLocations(true);
              try {
                const { destinations: identified, reading, error: detectError } = await analyzeInspiration(frameUrls, source, captions);
                if (detectError) {
                  toast({ title: "Couldn't identify locations", description: detectError });
                  return;
                }
                // The form fills from this as it lands (see the effect above)
                if (reading) setMediaReading(prev => mergeReadings(prev, reading));
                const spotted = identified
                  .filter(d => d.confidence === 'high' || d.confidence === 'medium')
                  .map(d => d.location)
                  .filter(loc => !isDismissed(loc));
                if (spotted.length > 0) {
                  setPreferences(prev => {
                    const media = withItemPlaces(prev.media, frameUrls, spotted);
                    return media === prev.media ? prev : { ...prev, media };
                  });
                }
                if (spotted.length > 0) {
                  // No toast: the places appear in the list right under the input
                  setPreferences(prev => ({ ...prev, cities: addPlaces(prev.cities, spotted) }));
                } else if (preferencesRef.current.cities.length === 0) {
                  toast({ title: "No places spotted", description: "Try a clearer shot of a landmark, or add places yourself" });
                }
              } finally {
                setIsIdentifyingLocations(false);
              }
            }}
          />
        </div>
      </main>

      <footer className="border-t border-border py-8">
        <div className="container max-w-6xl text-sm text-muted-foreground">
          <p>Powered by AI. Made personally for you. For travelers everywhere.</p>
        </div>
      </footer>

      <AuthModal
        open={showAuthModal}
        onOpenChange={handleAuthModalOpenChange}
        onSignInStart={() => { authInitiatedRef.current = true; }}
      />
      <PaywallModal
        open={showPaywall}
        onOpenChange={setShowPaywall}
        onPurchase={handlePaywallPurchase}
        loadingPack={paywallLoadingPack}
      />
    </div>
  );
};

export default Index;
