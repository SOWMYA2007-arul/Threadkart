/**
 * Delivery estimates: how long an order takes from a seller's city to the customer, in the way
 * Indian couriers usually work. Used by the product page, checkout, the order page and the
 * assistant, so a customer sees the same promise everywhere.
 *
 *   arrives = order day + packing (business days) + transit (days, by distance between regions)
 *
 * Sundays are skipped for packing and for the final delivery day. It is an estimate, not a
 * guarantee: once a seller ships, the courier's date from the seller replaces it.
 */

/** Broad courier zones. Transit time depends on how far apart the zones are. */
const REGION: Record<string, string> = {
  'delhi': 'N', 'haryana': 'N', 'punjab': 'N', 'chandigarh': 'N', 'uttar pradesh': 'N', 'uttarakhand': 'N', 'rajasthan': 'N', 'himachal pradesh': 'H', 'jammu and kashmir': 'H', 'ladakh': 'H',
  'maharashtra': 'W', 'gujarat': 'W', 'goa': 'W', 'dadra and nagar haveli and daman and diu': 'W',
  'madhya pradesh': 'C', 'chhattisgarh': 'C',
  'karnataka': 'S', 'tamil nadu': 'S', 'kerala': 'S', 'telangana': 'S', 'andhra pradesh': 'S', 'puducherry': 'S',
  'west bengal': 'E', 'odisha': 'E', 'bihar': 'E', 'jharkhand': 'E',
  'assam': 'NE', 'meghalaya': 'NE', 'manipur': 'NE', 'mizoram': 'NE', 'nagaland': 'NE', 'tripura': 'NE', 'arunachal pradesh': 'NE', 'sikkim': 'NE',
  'andaman and nicobar islands': 'I', 'lakshadweep': 'I',
};
/** Seller locations are often "Area, City" (e.g. "Bandra, Mumbai"): well-known cities -> their state. */
const CITY_STATE: Record<string, string> = {
  'mumbai': 'maharashtra', 'pune': 'maharashtra', 'nagpur': 'maharashtra', 'nashik': 'maharashtra', 'kolhapur': 'maharashtra',
  'surat': 'gujarat', 'ahmedabad': 'gujarat', 'vadodara': 'gujarat', 'rajkot': 'gujarat',
  'delhi': 'delhi', 'new delhi': 'delhi', 'gurugram': 'haryana', 'gurgaon': 'haryana', 'noida': 'uttar pradesh', 'panipat': 'haryana',
  'jaipur': 'rajasthan', 'jodhpur': 'rajasthan', 'kota': 'rajasthan', 'sanganer': 'rajasthan',
  'lucknow': 'uttar pradesh', 'varanasi': 'uttar pradesh', 'kanpur': 'uttar pradesh', 'agra': 'uttar pradesh',
  'bengaluru': 'karnataka', 'bangalore': 'karnataka', 'mysuru': 'karnataka', 'mysore': 'karnataka', 'mangaluru': 'karnataka',
  'chennai': 'tamil nadu', 'coimbatore': 'tamil nadu', 'tiruppur': 'tamil nadu', 'madurai': 'tamil nadu', 'kanchipuram': 'tamil nadu', 'erode': 'tamil nadu', 'salem': 'tamil nadu',
  'hyderabad': 'telangana', 'pochampally': 'telangana', 'kochi': 'kerala', 'thiruvananthapuram': 'kerala',
  'kolkata': 'west bengal', 'bhagalpur': 'bihar', 'patna': 'bihar', 'bhubaneswar': 'odisha', 'guwahati': 'assam',
  'indore': 'madhya pradesh', 'bhopal': 'madhya pradesh', 'maheshwar': 'madhya pradesh', 'chanderi': 'madhya pradesh',
  'ludhiana': 'punjab', 'amritsar': 'punjab', 'chandigarh': 'chandigarh', 'srinagar': 'jammu and kashmir',
};

/** The state of a place: its state if known, else the state of a known city in either field. */
function stateOf(p: DeliveryPlace): string {
  const st = norm(p.state);
  if (REGION[st]) return st;
  return CITY_STATE[st] ?? CITY_STATE[norm(p.city)] ?? st;
}

const NEAR: Record<string, string[]> = { N: ['C', 'W', 'H'], W: ['C', 'N', 'S'], C: ['N', 'W', 'E', 'S'], S: ['W', 'C'], E: ['C', 'NE', 'N'], NE: ['E'], H: ['N'], I: [] };

export interface DeliveryPlace { city?: string | null; state?: string | null }
export interface DeliveryWindow {
  /** Days from today to the earliest and latest delivery day. */
  minDays: number;
  maxDays: number;
  /** ISO dates (yyyy-mm-dd). */
  earliest: string;
  latest: string;
}

const norm = (s?: string | null) => (s ?? '').trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');

/** "Mysuru, Karnataka" → { city: 'Mysuru', state: 'Karnataka' } (seller display locations). */
export function parseLocation(display?: string | null): DeliveryPlace {
  const parts = (display ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  return { city: parts[0] ?? null, state: parts.at(-1) ?? null };
}

/** Transit days [min, max] between two places. Unknown places get the widest normal range. */
export function transitDays(from: DeliveryPlace, to: DeliveryPlace): [number, number] {
  const fs = stateOf(from);
  const ts = stateOf(to);
  const a = REGION[fs];
  const b = REGION[ts];
  const fromCity = CITY_STATE[norm(from.state)] ? norm(from.state) : norm(from.city); // "Bandra, Mumbai" -> mumbai
  if (fromCity && norm(to.city) && fromCity === norm(to.city)) return [1, 2];
  if (fs && ts && fs === ts) return [2, 3];
  if (!a || !b) return [3, 6];
  if (a === 'I' || b === 'I') return [6, 9];
  if (a === b) return [2, 4];
  if (a === 'NE' || b === 'NE' || a === 'H' || b === 'H') return NEAR[a]?.includes(b) ? [4, 6] : [5, 8];
  return NEAR[a]?.includes(b) ? [3, 5] : [4, 6];
}

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const isSunday = (d: Date) => d.getDay() === 0;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Adds working days (Mon–Sat). */
function addWorkingDays(start: Date, n: number): Date {
  let d = start;
  for (let left = n; left > 0; ) {
    d = addDays(d, 1);
    if (!isSunday(d)) left--;
  }
  return d;
}
const notSunday = (d: Date) => (isSunday(d) ? addDays(d, 1) : d);

/**
 * When an order placed at `start` should arrive. `packingDays` is the seller's dispatch time
 * (default 1–2 working days; orders placed after 4 pm count from the next day).
 */
export function deliveryWindow(from: DeliveryPlace, to: DeliveryPlace, start: Date = new Date(), packingDays: [number, number] = [1, 2]): DeliveryWindow {
  const base = start.getHours() >= 16 ? addDays(start, 1) : start;
  const [tMin, tMax] = transitDays(from, to);
  const earliest = notSunday(addDays(addWorkingDays(base, packingDays[0]), tMin));
  const latest = notSunday(addDays(addWorkingDays(base, packingDays[1]), tMax));
  const day0 = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const diff = (d: Date) => Math.round((d.getTime() - day0.getTime()) / 86_400_000);
  return { minDays: diff(earliest), maxDays: diff(latest), earliest: iso(earliest), latest: iso(latest) };
}

/** "Tue, 26 Nov" (or "Tue, 26 – Thu, 28 Nov") for showing a window to a customer. */
export function formatDeliveryWindow(earliest: string, latest: string): string {
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmt = (s: string, withMonth: boolean) => {
    const d = new Date(`${s}T12:00:00`);
    return `${WD[d.getDay()]}, ${d.getDate()}${withMonth ? ` ${MON[d.getMonth()]}` : ''}`;
  };
  if (earliest === latest) return fmt(earliest, true);
  const sameMonth = earliest.slice(0, 7) === latest.slice(0, 7);
  return `${fmt(earliest, !sameMonth)} – ${fmt(latest, true)}`;
}
