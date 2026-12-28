// Cards with a location on a map (v0.3.0). Pins open their card; the side list
// shows the same cards (keyboard and screen readers) and the cards not placed
// yet, which people who may edit can place by clicking the map.
//
// Privacy: by default the map is a coordinate grid drawn here and nothing is
// requested from anywhere. Map pictures load only when an administrator set a
// tile provider (TC_MAP_TILES) and the person turns pictures on in this
// browser; even then only tile images of the visible area are requested and no
// card information is ever sent.
import "@/lib/i18n-extra";
import { useEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { LocateIcon, MapPinIcon, MinusIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { BoardDetail, Card } from "@/lib/api";
import { v3 } from "@/lib/api-v3";
import { errorMessage } from "@/app/errors";
import { keys, useInstance } from "@/app/queries";
import { cn } from "@/lib/utils";
import { useText } from "@/features/v3/text";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  canEdit: boolean;
  onOpenCard: (cardId: string) => void;
  onRefresh: () => void;
}

const TILE = 256;
const IMAGES_KEY = "tc-map-images";
const clampLat = (lat: number) => Math.max(-85.0511, Math.min(85.0511, lat));

export function project(lat: number, lng: number, zoom: number) {
  const size = TILE * 2 ** zoom;
  const r = (clampLat(lat) * Math.PI) / 180;
  return { x: ((lng + 180) / 360) * size, y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * size };
}

export function unproject(x: number, y: number, zoom: number) {
  const size = TILE * 2 ** zoom;
  const lng = (x / size) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / size;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat, lng: ((((lng + 180) % 360) + 360) % 360) - 180 };
}

const located = (c: Card) => typeof c.location_lat === "number" && typeof c.location_lng === "number";

export default function MapView({ workspaceId, board, canEdit, onOpenCard, onRefresh }: Props) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const tiles = useInstance().data?.map_tiles ?? null;
  const [images, setImages] = useState(() => localStorage.getItem(IMAGES_KEY) === "1");
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const pins = useMemo(() => board.cards.filter(located), [board.cards]);
  const unplaced = useMemo(() => board.cards.filter((c) => !located(c)), [board.cards]);
  const [view, setView] = useState(() => fit(pins, 800, 500));
  const [placing, setPlacing] = useState<Card | null>(null);
  const [q, setQ] = useState("");
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    setView(fit(pins, el.clientWidth, el.clientHeight));
    return () => ro.disconnect();
    // Fit once, when the view opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const center = project(view.lat, view.lng, view.zoom);
  const toScreen = (lat: number, lng: number) => {
    const p = project(lat, lng, view.zoom);
    return { left: p.x - center.x + size.w / 2, top: p.y - center.y + size.h / 2 };
  };
  const zoomBy = (d: number) => setView((v) => ({ ...v, zoom: Math.max(1, Math.min(18, v.zoom + d)) }));

  async function place(card: Card, lat: number, lng: number) {
    try {
      await v3.setLocation(workspaceId, board.id, card.id, { name: card.location_name ?? "", lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 });
      toast.success(tt("map.placed", "“{{card}}” placed on the map.", { card: card.title }));
      setPlacing(null);
      onRefresh();
      void qc.invalidateQueries({ queryKey: keys.board(workspaceId, board.id) });
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, cx: center.x, cy: center.y, moved: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    if (d.moved) {
      const c = unproject(d.cx - dx, d.cy - dy, view.zoom);
      setView((v) => ({ ...v, lat: c.lat, lng: c.lng }));
    }
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved || !placing) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const p = unproject(center.x + (e.clientX - rect.left - size.w / 2), center.y + (e.clientY - rect.top - size.h / 2), view.zoom);
    void place(placing, p.lat, p.lng);
  };
  const onWheel = (e: WheelEvent) => zoomBy(e.deltaY < 0 ? 1 : -1);

  // Tiles of the visible area (only with a configured provider and consent).
  const tileImgs = useMemo(() => {
    if (!tiles || !images) return [];
    const n = 2 ** view.zoom;
    const x0 = Math.floor((center.x - size.w / 2) / TILE);
    const y0 = Math.max(0, Math.floor((center.y - size.h / 2) / TILE));
    const x1 = Math.floor((center.x + size.w / 2) / TILE);
    const y1 = Math.min(n - 1, Math.floor((center.y + size.h / 2) / TILE));
    const out: { key: string; src: string; left: number; top: number }[] = [];
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const wx = ((x % n) + n) % n;
        out.push({
          key: `${view.zoom}/${x}/${y}`,
          src: tiles.replace("{z}", String(view.zoom)).replace("{x}", String(wx)).replace("{y}", String(y)),
          left: x * TILE - center.x + size.w / 2,
          top: y * TILE - center.y + size.h / 2,
        });
      }
    return out;
  }, [tiles, images, view.zoom, center.x, center.y, size.w, size.h]);

  // Offline grid: every 30° (or finer when zoomed in).
  const grid = useMemo(() => {
    const step = view.zoom >= 8 ? 1 : view.zoom >= 5 ? 5 : view.zoom >= 3 ? 15 : 30;
    const lines: { key: string; x1: number; y1: number; x2: number; y2: number }[] = [];
    for (let lng = -180; lng <= 180; lng += step) {
      const a = toScreen(85, lng);
      const b = toScreen(-85, lng);
      if (a.left > -10 && a.left < size.w + 10) lines.push({ key: `v${lng}`, x1: a.left, y1: a.top, x2: b.left, y2: b.top });
    }
    for (let lat = -80; lat <= 80; lat += step) {
      const a = toScreen(lat, -180);
      if (a.top > -10 && a.top < size.h + 10) lines.push({ key: `h${lat}`, x1: 0, y1: a.top, x2: size.w, y2: a.top });
    }
    return lines;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, size]);

  const filtered = pins.filter((c) => !q.trim() || c.title.toLowerCase().includes(q.trim().toLowerCase()) || (c.location_name ?? "").toLowerCase().includes(q.trim().toLowerCase()));
  const host = tiles ? new URL(tiles.replace(/\{[xyz]\}/g, "0")).host : "";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 sm:p-6 lg:flex-row" data-testid="map-view">
      <div className="relative min-h-80 flex-1 overflow-hidden rounded-xl border bg-[#dfe8ee] shadow-sm dark:bg-[#17232b]" ref={box}>
        <div
          className={cn("absolute inset-0 touch-none select-none", placing ? "cursor-crosshair" : "cursor-grab")}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onWheel={onWheel}
          data-testid="map-surface"
          aria-label={tt("map.surface", "Map")}
          role="application"
        >
          {tileImgs.map((tl) => (
            <img key={tl.key} src={tl.src} alt="" width={TILE} height={TILE} draggable={false} className="pointer-events-none absolute max-w-none" style={{ left: tl.left, top: tl.top }} referrerPolicy="no-referrer" />
          ))}
          {!tileImgs.length && (
            <svg className="pointer-events-none absolute inset-0 size-full text-foreground/15" aria-hidden="true">
              {grid.map((l) => (
                <line key={l.key} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke="currentColor" strokeWidth="1" />
              ))}
            </svg>
          )}
          {filtered.map((c) => {
            const p = toScreen(c.location_lat!, c.location_lng!);
            if (p.left < -20 || p.top < -20 || p.left > size.w + 20 || p.top > size.h + 20) return null;
            return (
              <button
                key={c.id}
                type="button"
                className="absolute -translate-x-1/2 -translate-y-full text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
                style={{ left: p.left, top: p.top }}
                onClick={() => onOpenCard(c.id)}
                aria-label={tt("map.pin", "{{card}} at {{place}}", { card: c.title, place: c.location_name || `${c.location_lat}, ${c.location_lng}` })}
                title={c.title}
                data-testid="map-pin"
                data-card-title={c.title}
              >
                <MapPinIcon className={cn("size-8 drop-shadow", c.due_complete ? "fill-moss text-moss-foreground" : "fill-primary text-primary-foreground")} aria-hidden="true" />
              </button>
            );
          })}
        </div>
        <div className="absolute end-2 top-2 flex flex-col gap-1">
          <Button variant="secondary" size="icon-sm" onClick={() => zoomBy(1)} aria-label={tt("map.zoomIn", "Zoom in")} data-testid="map-zoom-in">
            <PlusIcon aria-hidden="true" />
          </Button>
          <Button variant="secondary" size="icon-sm" onClick={() => zoomBy(-1)} aria-label={tt("map.zoomOut", "Zoom out")}>
            <MinusIcon aria-hidden="true" />
          </Button>
          <Button variant="secondary" size="icon-sm" onClick={() => setView(fit(pins, size.w, size.h))} aria-label={tt("map.fit", "Show every pin")}>
            <LocateIcon aria-hidden="true" />
          </Button>
        </div>
        {placing && (
          <p className="absolute inset-x-2 bottom-2 rounded-md bg-background/95 p-2 text-sm shadow" role="status">
            {tt("map.placing", "Click the map to place “{{card}}”.", { card: placing.title })}{" "}
            <button type="button" className="font-medium text-primary underline" onClick={() => setPlacing(null)}>
              {tt("common.cancel", "Cancel")}
            </button>
          </p>
        )}
        {tiles && images && (
          <p className="absolute start-2 bottom-2 rounded bg-background/80 px-1.5 text-[10px] text-muted-foreground">{tt("map.attribution", "Map images: {{host}}", { host })}</p>
        )}
      </div>
      <aside className="grid w-full content-start gap-3 rounded-xl border bg-background p-3 shadow-sm lg:w-72" aria-labelledby="map-list-h" data-testid="map-list">
        <h3 id="map-list-h" className="text-sm font-semibold">
          {tt("map.onMap", "On the map ({{n}})", { n: pins.length })}
        </h3>
        <Input placeholder={tt("map.find", "Find a card or place")} aria-label={tt("map.find", "Find a card or place")} value={q} onChange={(e) => setQ(e.target.value)} data-testid="map-find" />
        <ul className="grid max-h-60 gap-1 overflow-y-auto">
          {filtered.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="grid w-full rounded px-2 py-1 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  setView((v) => ({ ...v, lat: c.location_lat!, lng: c.location_lng!, zoom: Math.max(v.zoom, 10) }));
                  onOpenCard(c.id);
                }}
              >
                <span className="truncate font-medium">{c.title}</span>
                <span className="truncate text-xs text-muted-foreground">{c.location_name || `${c.location_lat?.toFixed(4)}, ${c.location_lng?.toFixed(4)}`}</span>
              </button>
            </li>
          ))}
        </ul>
        {canEdit && unplaced.length > 0 && (
          <>
            <h3 className="text-sm font-semibold">{tt("map.notPlaced", "Not on the map ({{n}})", { n: unplaced.length })}</h3>
            <ul className="grid max-h-48 gap-1 overflow-y-auto">
              {unplaced.slice(0, 100).map((c) => (
                <li key={c.id} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  <Button size="sm" variant={placing?.id === c.id ? "secondary" : "ghost"} onClick={() => setPlacing(c)} data-testid="map-place">
                    {tt("map.place", "Place")}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="grid gap-2 border-t pt-3 text-xs text-muted-foreground" data-testid="map-privacy">
          {tiles ? (
            <>
              <label className="flex items-start gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={images}
                  onChange={(e) => {
                    setImages(e.target.checked);
                    if (e.target.checked) localStorage.setItem(IMAGES_KEY, "1");
                    else localStorage.removeItem(IMAGES_KEY);
                  }}
                  data-testid="map-images"
                />
                {tt("map.images", "Show map pictures from {{host}}", { host })}
              </label>
              <p>{tt("map.imagesNote", "Only the pictures for the area you look at are requested. No card information is sent.")}</p>
            </>
          ) : (
            <p>{tt("map.offline", "Map pictures are off on this server, so nothing leaves your computer. Pins are shown on a latitude and longitude grid.")}</p>
          )}
        </div>
      </aside>
    </div>
  );
}

/** A view that shows every pin (the world when there are none). */
function fit(pins: Card[], w: number, h: number) {
  if (!pins.length) return { lat: 25, lng: 10, zoom: 2 };
  const lats = pins.map((c) => c.location_lat!);
  const lngs = pins.map((c) => c.location_lng!);
  const box = { n: Math.max(...lats), s: Math.min(...lats), e: Math.max(...lngs), w: Math.min(...lngs) };
  let zoom = 16;
  while (zoom > 1) {
    const a = project(box.n, box.w, zoom);
    const b = project(box.s, box.e, zoom);
    if (Math.abs(b.x - a.x) < w * 0.8 && Math.abs(b.y - a.y) < h * 0.8) break;
    zoom -= 1;
  }
  return { lat: (box.n + box.s) / 2, lng: (box.e + box.w) / 2, zoom: pins.length === 1 ? 10 : zoom };
}
