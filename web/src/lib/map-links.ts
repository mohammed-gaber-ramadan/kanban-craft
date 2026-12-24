// Reads a location out of what someone pasted: plain coordinates, or a link
// from Google Maps or another map. Everything happens here, in the browser: no
// link is opened or sent anywhere.
//
// A Google Maps link only counts when it names one place or pin. The part after
// "@" is just the middle of the visible map, so it is never used.

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * Why nothing could be read: `short` links hide the place until Google opens
 * them, `no_pin` links show an area (or a route, or a search) but no single
 * spot, and `invalid` is anything else.
 */
export type LocationProblem = "short" | "no_pin" | "invalid";

export type LocationInput = { at: LatLng } | { problem: LocationProblem };

const inRange = (lat: number, lng: number): LatLng | null => (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null);

const DEGREES = String.raw`(\d{1,3}(?:\.\d+)?)\s*°\s*(?:(\d{1,2}(?:\.\d+)?)\s*['’′]\s*)?(?:(\d{1,2}(?:\.\d+)?)\s*(?:["”″]|'')\s*)?`;
const DECIMAL_PAIR = /^\(?\s*([-+]?\d{1,2}(?:\.\d+)?)°?\s*(?:[,;]\s*|\s+)([-+]?\d{1,3}(?:\.\d+)?)°?\s*\)?$/;
const DMS_PAIR = new RegExp(String.raw`^${DEGREES}([NS])[\s,;]*${DEGREES}([EW])$`, "i");

/** The whole text is one pair of coordinates: "52.52, 13.405" or 52°31'12"N 13°24'18"E. */
function coordinates(text: string): LatLng | null {
  const s = text.trim();
  const d = DECIMAL_PAIR.exec(s);
  if (d) return inRange(Number(d[1]), Number(d[2]));
  const m = DMS_PAIR.exec(s);
  if (!m) return null;
  const degrees = (i: number) => Number(m[i]) + Number(m[i + 1] ?? 0) / 60 + Number(m[i + 2] ?? 0) / 3600;
  return inRange(degrees(1) * (m[4]!.toUpperCase() === "S" ? -1 : 1), degrees(5) * (m[8]!.toUpperCase() === "W" ? -1 : 1));
}

function findUrl(text: string): URL | null {
  const m = /https?:\/\/\S+/i.exec(text)?.[0] ?? /(?:^|\s)((?:www\.|maps\.)?(?:google\.[a-z.]{2,6}|app\.goo\.gl|goo\.gl)\/\S+)/i.exec(text)?.[1];
  if (!m) return null;
  try {
    return new URL(/^https?:/i.test(m) ? m : `https://${m}`);
  } catch {
    return null;
  }
}

const isShort = (u: URL) => /^(maps\.app\.goo\.gl|goo\.gl|g\.co|share\.google)$/i.test(u.hostname);
const isGoogleMaps = (u: URL) => /^(www\.)?google\.[a-z.]{2,6}$/i.test(u.hostname) ? /^\/maps(\/|$)/.test(u.pathname) : /^maps\.google\.[a-z.]{2,6}$/i.test(u.hostname);

function decoded(part: string): string {
  try {
    return decodeURIComponent(part.replace(/\+/g, " "));
  } catch {
    return part;
  }
}

function googlePin(u: URL): LatLng | null {
  const path = decoded(u.pathname);
  // A route has at least two ends.
  if (/\/maps\/dir(\/|$)/.test(path)) return null;
  // The chosen place or pin: "!3d<latitude>!4d<longitude>" in the link's data.
  const pins = [...path.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)];
  if (pins.length > 0) {
    if (pins.some((p) => p[0] !== pins[0]![0])) return null;
    return inRange(Number(pins[0]![1]), Number(pins[0]![2]));
  }
  // A dropped pin: the coordinates are the place's name, or what was searched for.
  const named = /\/maps\/(?:place|search)\/([^/]+)/.exec(u.pathname)?.[1];
  const at = named ? coordinates(decoded(named)) : null;
  if (at) return at;
  for (const key of ["q", "query"]) {
    const value = u.searchParams.get(key);
    const found = value && coordinates(value.replace(/^loc:/i, "").replace(/\s*\([^)]*\)\s*$/, ""));
    if (found) return found;
  }
  return null;
}

/** A marker in another map's link: OpenStreetMap's mlat and mlon, or a parameter that is exactly one pair. */
function otherPin(u: URL): LatLng | null {
  const [lat, lng] = [u.searchParams.get("mlat"), u.searchParams.get("mlon")];
  if (lat && lng && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) return inRange(Number(lat), Number(lng));
  for (const key of ["q", "query", "ll", "loc", "coordinate", "marker"]) {
    const found = coordinates(u.searchParams.get(key) ?? "");
    if (found) return found;
  }
  return null;
}

/** What was pasted → a location to review, why there is none, or null for nothing typed yet. */
export function readLocation(raw: string): LocationInput | null {
  const text = raw.trim();
  if (!text) return null;
  const url = findUrl(text);
  if (!url) {
    const at = coordinates(text.replace(/^geo:([^;?]+).*$/i, "$1"));
    return at ? { at } : { problem: "invalid" };
  }
  if (isShort(url)) return { problem: "short" };
  const at = isGoogleMaps(url) ? googlePin(url) : otherPin(url);
  return at ? { at } : { problem: "no_pin" };
}
