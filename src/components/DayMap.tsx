import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  distanceKm, edgeAnchor, formatDistance, periodTone, routeSegments, splitFarStops, SAME_PLACE_KM, type DayStop,
} from "@/lib/dayRoute";

// The day's route on a map: numbered pins in visit order, coloured by period,
// with the teal route line joining consecutive stops that are both pinned (a
// stop without a pin leaves a gap). Loaded lazily from the itinerary view so
// Leaflet stays out of the main bundle and out of days with nothing to pin.
//
// The map frames the cluster the day happens in. A stop far outside it (the
// airport on a departure day) keeps its pin, but is shown as an arrow on the
// edge of the map pointing its way; the map only pulls back to show it when
// that stop is selected.
//
// Plain Leaflet rather than a React wrapper: the map is created once per
// mount and only its layers change, which is a few imperative calls.

interface Props {
  stops: DayStop[];
  activeKey: string | null;
  onSelect: (key: string) => void;
  /** Accessible name for the map region. */
  label: string;
}

const pinIcon = (stop: DayStop, active: boolean) =>
  L.divIcon({
    className: "",
    html: `<span class="trv-pin trv-pin--${periodTone(stop.periodLabel)}${active ? " trv-pin--active" : ""}">${stop.number}</span>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Far stops at one place (the bus to the airport and the flight from it)
// share an arrow.
const EDGE_PAD = 26;
// How close to the frame's edge the marker itself may sit.
const EDGE_INSET = 6;

export default function DayMap({ stops, activeKey, onSelect, label }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const markers = useRef(new Map<string, { marker: L.Marker; stop: DayStop }>());
  const farKeys = useRef(new Set<string>());
  const nearBounds = useRef<L.LatLngBounds | null>(null);
  const allBounds = useRef<L.LatLngBounds | null>(null);
  // The map has pulled back to show a far stop.
  const framedAll = useRef(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  // Create the map once.
  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, {
      // A page that scrolls past the map must not get stuck zooming it.
      scrollWheelZoom: false,
      // Half steps let a compact city day fill the frame instead of snapping
      // a whole level out.
      zoomSnap: 0.5,
      zoomControl: true,
      attributionControl: true,
    });
    // OSM's standard tiles, on the single host OSM now asks clients to use
    // (the a/b/c subdomains are legacy). Their usage policy is for light use:
    // move to a commercial tile provider before traffic grows.
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(m);
    m.attributionControl.setPrefix(false);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    // The container can be measured before layout settles (tab switch,
    // lazy mount); re-measure once it has.
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => m.invalidateSize()) : null;
    ro?.observe(el.current);
    return () => {
      ro?.disconnect();
      m.remove();
      map.current = null;
      layer.current = null;
    };
  }, []);

  // Redraw pins and route whenever the stops change (another day, a replaced item).
  useEffect(() => {
    const m = map.current;
    const group = layer.current;
    if (!m || !group) return;
    group.clearLayers();
    markers.current.clear();

    const pinned = stops.filter(s => s.coords);
    if (pinned.length === 0) return;
    const toLatLng = (s: DayStop) => L.latLng(s.coords!.lat, s.coords!.lng);

    // Only legs between consecutive pinned stops: an unpinned stop leaves a
    // gap rather than a line drawn straight past it.
    const segments = routeSegments(stops).map(run => run.map(c => L.latLng(c.lat, c.lng)));
    if (segments.length > 0) {
      L.polyline(segments, { className: "trv-route", weight: 3, interactive: false }).addTo(group);
    }
    for (const stop of pinned) {
      const marker = L.marker([stop.coords!.lat, stop.coords!.lng], {
        icon: pinIcon(stop, false),
        title: `${stop.number}. ${stop.name}`,
        alt: `${stop.number}. ${stop.name}`,
        keyboard: true,
        riseOnHover: true,
      })
        .on("click", () => onSelectRef.current(stop.key))
        .addTo(group);
      markers.current.set(stop.key, { marker, stop });
    }

    const { near, far, center } = splitFarStops(pinned);
    farKeys.current = new Set(far.map(s => s.key));
    nearBounds.current = L.latLngBounds(near.map(toLatLng));
    allBounds.current = L.latLngBounds(pinned.map(toLatLng));
    framedAll.current = false;
    if (near.length === 1) m.setView(toLatLng(near[0]), 15);
    else m.fitBounds(nearBounds.current, { padding: [28, 28], maxZoom: 17 });

    // An arrow on the map's edge for each far place, pointing at it.
    const groups: DayStop[][] = [];
    for (const stop of far) {
      const same = groups.find(g => distanceKm(g[0].coords!, stop.coords!) < SAME_PLACE_KM);
      if (same) same.push(stop); else groups.push([stop]);
    }
    const container = m.getContainer();
    const arrows = groups.map(g => {
      const first = g[0];
      const away = center ? formatDistance(distanceKm(center, first.coords!)) : "";
      const numbers = g.map(s => s.number).join(", ");
      const el = L.DomUtil.create("button", "trv-edge", container) as HTMLButtonElement;
      el.type = "button";
      el.setAttribute("aria-label", `${g.length > 1 ? "Stops" : "Stop"} ${numbers}, ${first.name}${away ? `, ${away} away` : ""}: show on map`);
      el.innerHTML =
        `<span class="trv-edge-arrow" aria-hidden="true"></span>` +
        g.map(s => `<span class="trv-pin trv-pin--${periodTone(s.periodLabel)} trv-edge-pin" aria-hidden="true">${s.number}</span>`).join("") +
        `<span class="trv-edge-label" aria-hidden="true">${escapeHtml(first.name)}${away ? ` · ${away}` : ""}</span>`;
      L.DomEvent.disableClickPropagation(el);
      L.DomEvent.on(el, "click", () => onSelectRef.current(first.key));
      return { el, at: toLatLng(first) };
    });
    const place = () => {
      const size = m.getSize();
      for (const { el, at } of arrows) {
        const a = edgeAnchor(size.x, size.y, m.latLngToContainerPoint(at), EDGE_PAD);
        el.hidden = a.inView;
        if (a.inView) continue;
        // Centred on its point, then kept whole inside the frame, so one
        // near a corner slides along the edge rather than off it.
        const clamp = (v: number, max: number) => Math.min(Math.max(v, EDGE_INSET), Math.max(EDGE_INSET, max - EDGE_INSET));
        el.style.left = `${clamp(a.x - el.offsetWidth / 2, size.x - el.offsetWidth)}px`;
        el.style.top = `${clamp(a.y - el.offsetHeight / 2, size.y - el.offsetHeight)}px`;
        el.style.setProperty("--trv-edge-angle", `${a.angle}deg`);
      }
    };
    if (arrows.length) {
      place();
      m.on("move zoom resize viewreset", place);
    }
    return () => {
      m.off("move zoom resize viewreset", place);
      arrows.forEach(({ el }) => el.remove());
    };
  }, [stops]);

  // Highlight the selected stop and bring it into view. Selecting a far stop
  // pulls back to show it with the rest; selecting one in the cluster again
  // goes back to the cluster.
  useEffect(() => {
    const m = map.current;
    let reframed = false;
    if (m && activeKey && farKeys.current.has(activeKey) && allBounds.current) {
      m.fitBounds(allBounds.current, { padding: [28, 28], maxZoom: 17 });
      framedAll.current = reframed = true;
    } else if (m && activeKey && framedAll.current && nearBounds.current && markers.current.has(activeKey)) {
      m.fitBounds(nearBounds.current, { padding: [28, 28], maxZoom: 17 });
      framedAll.current = false;
      reframed = true;
    }
    for (const [key, { marker, stop }] of markers.current) {
      const active = key === activeKey;
      marker.setIcon(pinIcon(stop, active));
      marker.setZIndexOffset(active ? 1000 : 0);
      if (active && m && !reframed && !m.getBounds().pad(-0.1).contains(marker.getLatLng())) {
        m.panTo(marker.getLatLng());
      }
    }
  }, [activeKey, stops]);

  return (
    <div
      ref={el}
      role="region"
      aria-label={label}
      className="trv-map isolate h-64 sm:h-80 w-full rounded-2xl border border-border/60 overflow-hidden bg-muted/30"
    />
  );
}
