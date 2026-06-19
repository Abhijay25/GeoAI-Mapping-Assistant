import type { OsmPlace, OsmTags } from "@/lib/types";

/**
 * OpenStreetMap Overpass API client — server-only.
 *
 * Fetches real-world POIs near a point so DuckDB can rank them against the
 * loaded GeoJSON. We only ever request a bounded `around:` radius and collapse
 * ways/relations to a representative point (`out center`), so every result is a
 * single coordinate the geo layer can treat uniformly.
 */

const DEFAULT_OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const DEFAULT_TIMEOUT_MS = 25_000;

/**
 * Curated map from a free-form category (as the LLM extracts it) to an Overpass
 * tag filter. Kept small and high-signal — weak models pick common categories.
 * Unknown categories fall back to {@link fallbackFilter}.
 */
const OSM_CATEGORY_TAGS: Record<string, string> = {
  restaurant: 'amenity~"restaurant|cafe|fast_food|food_court"',
  cafe: 'amenity~"cafe|coffee_shop"',
  bar: 'amenity~"bar|pub|biergarten"',
  hospital: 'amenity~"hospital|clinic|doctors"',
  pharmacy: "amenity=pharmacy",
  health: 'amenity~"hospital|clinic|doctors|pharmacy|dentist"',
  school: 'amenity~"school|kindergarten"',
  university: 'amenity~"university|college"',
  education: 'amenity~"school|university|college|kindergarten|library"',
  supermarket: 'shop~"supermarket|convenience"',
  shop: "shop",
  mall: "shop=mall",
  bank: "amenity=bank",
  atm: "amenity=atm",
  fuel: "amenity=fuel",
  parking: "amenity=parking",
  hotel: 'tourism~"hotel|hostel|guest_house|motel"',
  park: 'leisure~"park|garden"',
  playground: "leisure=playground",
  gym: "leisure=fitness_centre",
  busStop: "highway=bus_stop",
  station: "railway=station",
  police: "amenity=police",
  bank_office: "office=financial",
};

/** Aliases so common phrasings resolve to a curated key. */
const CATEGORY_ALIASES: Record<string, keyof typeof OSM_CATEGORY_TAGS> = {
  restaurants: "restaurant",
  food: "restaurant",
  eat: "restaurant",
  cafes: "cafe",
  coffee: "cafe",
  bars: "bar",
  pub: "bar",
  pubs: "bar",
  hospitals: "hospital",
  clinic: "hospital",
  clinics: "hospital",
  pharmacies: "pharmacy",
  schools: "school",
  universities: "university",
  college: "university",
  colleges: "university",
  supermarkets: "supermarket",
  groceries: "supermarket",
  grocery: "supermarket",
  shops: "shop",
  stores: "shop",
  store: "shop",
  malls: "mall",
  banks: "bank",
  atms: "atm",
  "petrol station": "fuel",
  "gas station": "fuel",
  hotels: "hotel",
  parks: "park",
  garden: "park",
  gardens: "park",
  gyms: "gym",
  "bus stops": "busStop",
  "bus stop": "busStop",
  stations: "station",
};

/** Anything with a name tag — broad, used when the category is unrecognized. */
const FALLBACK_FILTER = '"name"';

/** Cuisine adjectives that refine a restaurant/food category via the `cuisine` tag. */
const CUISINES = [
  "italian", "chinese", "japanese", "indian", "thai", "korean", "mexican",
  "french", "vietnamese", "american", "seafood", "vegan", "vegetarian", "halal",
];

/** Resolve a single category word to its base Overpass tag filter, if known. */
function baseFilterFor(word: string): string | undefined {
  const key = word.trim().toLowerCase();
  if (OSM_CATEGORY_TAGS[key]) return OSM_CATEGORY_TAGS[key];
  const alias = CATEGORY_ALIASES[key];
  if (alias) return OSM_CATEGORY_TAGS[alias];
  return undefined;
}

/**
 * Turn one category term (e.g. "italian restaurant", "park") into the Overpass
 * tag filters that an element must satisfy — combined as AND within the term.
 * A leading cuisine adjective adds a `cuisine` tag; an unknown term falls back
 * to "has a name" so the search still returns something.
 */
function termFilters(term: string): string[] {
  const words = term.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filters: string[] = [];
  const cuisine = words.find((w) => CUISINES.includes(w));
  // Try the whole term first (e.g. "bus stop"), then each word, for a base tag.
  const base =
    baseFilterFor(term) ?? words.map(baseFilterFor).find((f) => f !== undefined);
  if (base) filters.push(base);
  if (cuisine) filters.push(`cuisine~"${cuisine}",i`);
  if (filters.length === 0) filters.push(FALLBACK_FILTER);
  return filters;
}

/**
 * Build the Overpass QL query for a (possibly multi-category) request.
 *
 * Conjunction semantics (as specified):
 * - "a or b"  -> UNION: elements matching either category.
 * - "a and b" -> INTERSECTION: elements matching every category at once.
 * - a single term with a cuisine ("italian restaurant") intersects amenity+cuisine.
 */
export function buildOverpassQuery(
  center: readonly [number, number],
  radiusMeters: number,
  category: string,
): string {
  const [lng, lat] = center;
  const around = `around:${radiusMeters},${lat},${lng}`;
  const text = category.trim().toLowerCase();
  const intersect = /\band\b/.test(text);
  const terms = text
    .split(/\s+and\s+|\s+or\s+|,/)
    .map((s) => s.trim())
    .filter(Boolean);
  const groups = (terms.length ? terms : [text]).map(termFilters);

  const clause = (filters: string[]): string => {
    const tags = filters.map((f) => `[${f}]`).join("");
    return `node(${around})${tags};way(${around})${tags};`;
  };

  // `out center` collapses ways/relations to a representative point.
  const body = intersect
    ? clause(groups.flat()) // all filters on one element
    : groups.map(clause).join(""); // one clause per category
  return `[out:json][timeout:25];(${body});out center tags;`;
}

/** Raised when the Overpass request itself fails (network, HTTP, parse). */
export class OverpassError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OverpassError";
  }
}

interface OverpassElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: OsmTags;
}

interface OverpassResponse {
  elements?: OverpassElement[];
}

/**
 * Fetch named places of `category` within `radiusMeters` of `center`.
 * Returns an empty array when Overpass has no matches (not an error).
 *
 * @throws {OverpassError} on timeout, non-2xx (incl. 429 rate limiting), or
 *   malformed JSON — a boundary failure the caller surfaces to the user.
 */
export async function fetchNearbyPlaces(
  center: readonly [number, number],
  radiusMeters: number,
  category: string,
): Promise<OsmPlace[]> {
  const query = buildOverpassQuery(center, radiusMeters, category);

  const url = process.env.OVERPASS_URL ?? DEFAULT_OVERPASS_URL;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "GeoAI-Mapping-Assistant/0.1 (educational MVP)",
      },
      body: new URLSearchParams({ data: query }).toString(),
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new OverpassError("Overpass request timed out.");
    }
    throw new OverpassError(
      `Overpass request failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    clearTimeout(timeout);
  }

  if (response.status === 429) {
    throw new OverpassError("Overpass is rate-limiting requests — try again shortly.");
  }
  if (!response.ok) {
    throw new OverpassError(`Overpass returned HTTP ${response.status}.`);
  }

  let payload: OverpassResponse;
  try {
    payload = (await response.json()) as OverpassResponse;
  } catch {
    throw new OverpassError("Overpass returned a malformed response.");
  }

  return (payload.elements ?? []).flatMap((el) => toPlace(el, category));
}

/** Normalize an Overpass element to an {@link OsmPlace}, dropping ones with no coords. */
function toPlace(el: OverpassElement, category: string): OsmPlace[] {
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  if (typeof lat !== "number" || typeof lon !== "number") return [];
  const tags = el.tags ?? {};
  const name = tags.name ?? `Unnamed ${category}`;
  return [{ osmId: el.id, name, tags, lng: lon, lat }];
}
