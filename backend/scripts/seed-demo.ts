/**
 * Demo activity for development, testing and portfolio screenshots.
 *
 *   npm run demo:reset                 sample catalogue + demo customers, orders, reviews, wishlists + simulated demand
 *   npm run demo:reset -- --no-demand  skip the simulated search demand
 *
 * What it creates (all fictional, all removable by running it again):
 *   - 14 demo customers (…@demo.threadkart.local, password DemoShopper2026), one of them a wholesale buyer
 *   - ~60 orders over the last 90 days, placed through the real API: cart → checkout → test payment →
 *     seller ships → delivered. So stock, invoices, payments, notifications and analytics are all
 *     consistent. Final states cover the whole lifecycle: new, processing, shipped, delivered, cancelled,
 *     payment failed, returned and refunded, a pending return, an open dispute
 *   - verified-purchase reviews (some held for moderation), wishlists and two abandoned carts
 *   - 12 weeks of simulated search demand (npm run demand:simulate) unless --no-demand
 *   - labelled synthetic sales history for forecasting (python -m forecasting.synth), if ai-service/.venv exists
 *
 * It refuses to run in production, with no override: demo reviews and orders must never appear as real
 * activity on a live site. Orders go through the built-in test payment gateway (PAYMENT_PROVIDER=mock).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { closePool, pool } from '../src/db/pool.js';
import { refreshPopularity } from '../src/lib/popularity.js';
import { hashPassword } from '../src/lib/password.js';
import { SAMPLE_SELLER_PASSWORD, seed } from './seed.js';
import { fetchSamplePhotos } from './fetch-photos.js';

export const DEMO_DOMAIN = 'demo.threadkart.local';
export const DEMO_PASSWORD = process.env.DEMO_CUSTOMER_PASSWORD ?? 'DemoShopper2026';

// ------------------------------------------------------------------------------------- data
interface DemoCustomer { name: string; key: string; city: string; state: string; pin: string; line1: string; wholesale?: boolean }
const CUSTOMERS: DemoCustomer[] = [
  { name: 'Asha Patel', key: 'asha', city: 'Surat', state: 'Gujarat', pin: '395003', line1: '12, Shanti Kunj, Athwa Lines' },
  { name: 'Priya Nair', key: 'priya', city: 'Kochi', state: 'Kerala', pin: '682016', line1: '4B, Marine View Apartments, MG Road' },
  { name: 'Meera Iyer', key: 'meera', city: 'Chennai', state: 'Tamil Nadu', pin: '600004', line1: '18, Luz Church Road, Mylapore' },
  { name: 'Ananya Das', key: 'ananya', city: 'Kolkata', state: 'West Bengal', pin: '700029', line1: '7/2, Hindusthan Park, Gariahat' },
  { name: 'Kavya Reddy', key: 'kavya', city: 'Hyderabad', state: 'Telangana', pin: '500034', line1: 'Plot 22, Road No. 10, Banjara Hills' },
  { name: 'Riya Sharma', key: 'riya', city: 'Jaipur', state: 'Rajasthan', pin: '302001', line1: '56, Tilak Marg, C-Scheme' },
  { name: 'Sneha Kulkarni', key: 'sneha', city: 'Pune', state: 'Maharashtra', pin: '411004', line1: 'Flat 9, Prabhat Road, Erandwane' },
  { name: 'Fatima Sheikh', key: 'fatima', city: 'Lucknow', state: 'Uttar Pradesh', pin: '226001', line1: '3, Ashok Marg, Hazratganj' },
  { name: 'Harpreet Kaur', key: 'harpreet', city: 'Ludhiana', state: 'Punjab', pin: '141001', line1: '101, Model Town Extension' },
  { name: 'Divya Menon', key: 'divya', city: 'Bengaluru', state: 'Karnataka', pin: '560038', line1: '45, 12th Main, Indiranagar' },
  { name: 'Rahul Verma', key: 'rahul', city: 'New Delhi', state: 'Delhi', pin: '110024', line1: 'C-14, Lajpat Nagar II' },
  { name: 'Arjun Mehta', key: 'arjun', city: 'Mumbai', state: 'Maharashtra', pin: '400050', line1: '22, Hill Road, Bandra West' },
  { name: 'Nisha Boutique (Neha Gupta)', key: 'nisha', city: 'Indore', state: 'Madhya Pradesh', pin: '452001', line1: 'Shop 5, MG Road Market', wholesale: true },
  { name: 'Sunita Joshi', key: 'sunita', city: 'Nagpur', state: 'Maharashtra', pin: '440010', line1: '8, Dharampeth Extension' },
  { name: 'Lakshmi Krishnan', key: 'lakshmi', city: 'Coimbatore', state: 'Tamil Nadu', pin: '641002', line1: '27, DB Road, RS Puram' },
  { name: 'Pooja Agarwal', key: 'pooja', city: 'Kanpur', state: 'Uttar Pradesh', pin: '208002', line1: '117/K, Gumti No. 5' },
  { name: 'Deepika Rao', key: 'deepika', city: 'Mangaluru', state: 'Karnataka', pin: '575003', line1: '3rd Floor, Balmatta Road' },
  { name: 'Shreya Ghosh', key: 'shreya', city: 'Siliguri', state: 'West Bengal', pin: '734001', line1: '14, Hill Cart Road' },
  { name: 'Aisha Khan', key: 'aisha', city: 'Bhopal', state: 'Madhya Pradesh', pin: '462016', line1: 'E-5/32, Arera Colony' },
  { name: 'Neha Saxena', key: 'neha', city: 'Gurugram', state: 'Haryana', pin: '122002', line1: 'Tower 4, 1102, DLF Phase 2' },
  { name: 'Swati Deshpande', key: 'swati', city: 'Nashik', state: 'Maharashtra', pin: '422005', line1: '9, College Road' },
  { name: 'Bhavana Shetty', key: 'bhavana', city: 'Udupi', state: 'Karnataka', pin: '576101', line1: '2-41, Car Street' },
  { name: 'Gayatri Mishra', key: 'gayatri', city: 'Bhubaneswar', state: 'Odisha', pin: '751007', line1: 'Plot 88, Saheed Nagar' },
  { name: 'Roshni Thomas', key: 'roshni', city: 'Thiruvananthapuram', state: 'Kerala', pin: '695010', line1: 'TC 25/1182, Vazhuthacaud' },
  { name: 'Komal Chauhan', key: 'komal', city: 'Ahmedabad', state: 'Gujarat', pin: '380015', line1: '31, Satellite Road' },
  { name: 'Tanvi Bhatt', key: 'tanvi', city: 'Vadodara', state: 'Gujarat', pin: '390007', line1: '6, Alkapuri Society' },
  { name: 'Madhuri Pawar', key: 'madhuri', city: 'Kolhapur', state: 'Maharashtra', pin: '416003', line1: '1450 E, Rajarampuri 5th Lane' },
  { name: 'Sanjana Bose', key: 'sanjana', city: 'Durgapur', state: 'West Bengal', pin: '713216', line1: '12, City Centre' },
  { name: 'Irfan Qureshi', key: 'irfan', city: 'Srinagar', state: 'Jammu and Kashmir', pin: '190001', line1: 'Residency Road, Lal Chowk' },
  { name: 'Vikram Singh', key: 'vikram', city: 'Jodhpur', state: 'Rajasthan', pin: '342003', line1: '19, Sardarpura 3rd C Road' },
  { name: 'Karthik Subramanian', key: 'karthik', city: 'Madurai', state: 'Tamil Nadu', pin: '625001', line1: '44, West Masi Street' },
  { name: 'Aditya Joshi', key: 'aditya', city: 'Dehradun', state: 'Uttarakhand', pin: '248001', line1: '7, Rajpur Road' },
  { name: 'Manish Tiwari', key: 'manish', city: 'Varanasi', state: 'Uttar Pradesh', pin: '221005', line1: 'B 21/115, Kamachha' },
  { name: 'Rekha Yadav', key: 'rekha', city: 'Patna', state: 'Bihar', pin: '800001', line1: '5, Fraser Road' },
  { name: 'Jyoti Patil', key: 'jyoti', city: 'Belagavi', state: 'Karnataka', pin: '590001', line1: '22, Khade Bazar' },
  { name: 'Anjali Kapoor', key: 'anjali', city: 'Chandigarh', state: 'Chandigarh', pin: '160022', line1: 'House 1123, Sector 22-B' },
  { name: 'Shalini Pillai', key: 'shalini', city: 'Thrissur', state: 'Kerala', pin: '680001', line1: 'Round South, Near Vadakkunnathan' },
  { name: 'Mehak Fashions (Mehak Arora)', key: 'mehak', city: 'Amritsar', state: 'Punjab', pin: '143001', line1: 'Shop 18, Hall Bazaar', wholesale: true },
  { name: 'Silk Route Boutique (Revathi S)', key: 'revathi', city: 'Salem', state: 'Tamil Nadu', pin: '636007', line1: '7, Omalur Main Road', wholesale: true },
];

/** More shoppers, generated deterministically from Indian first names and cities (all fictional). */
const MORE: [string, string, string, string, string][] = [
  ['Nandini Rao', 'Visakhapatnam', 'Andhra Pradesh', '530017', '9-18, Siripuram Junction'],
  ['Keerthi Suresh', 'Tiruchirappalli', 'Tamil Nadu', '620018', '12, Thillai Nagar 5th Cross'],
  ['Mitali Sen', 'Asansol', 'West Bengal', '713304', '22, GT Road, Burnpur'],
  ['Priyanka Jha', 'Ranchi', 'Jharkhand', '834001', '4, Main Road, Lalpur'],
  ['Simran Gill', 'Jalandhar', 'Punjab', '144001', '57, Model Town'],
  ['Ishita Bansal', 'Faridabad', 'Haryana', '121006', 'House 310, Sector 15'],
  ['Radhika Nair', 'Kozhikode', 'Kerala', '673001', 'Mavoor Road, Near KSRTC'],
  ['Pallavi Kale', 'Aurangabad', 'Maharashtra', '431001', '14, Samarth Nagar'],
  ['Zoya Mirza', 'Hyderabad', 'Telangana', '500028', '8-2-293, Masab Tank'],
  ['Bhumika Shah', 'Rajkot', 'Gujarat', '360001', '6, Kalawad Road'],
  ['Trisha Dutta', 'Guwahati', 'Assam', '781005', 'Beltola, Survey Road'],
  ['Hema Gowda', 'Hubballi', 'Karnataka', '580020', '33, Vidya Nagar'],
  ['Ritu Agarwal', 'Agra', 'Uttar Pradesh', '282002', '19, Sanjay Place'],
  ['Shweta Pandey', 'Prayagraj', 'Uttar Pradesh', '211001', '7, Civil Lines'],
  ['Lavanya Iyer', 'Pondicherry', 'Puducherry', '605001', '11, Rue Romain Rolland'],
  ['Sakshi Malhotra', 'Shimla', 'Himachal Pradesh', '171001', 'Mall Road, Near Scandal Point'],
  ['Farhan Ali', 'Aligarh', 'Uttar Pradesh', '202001', 'Marris Road, Civil Lines'],
  ['Rohan Kulkarni', 'Belgaum', 'Karnataka', '590006', '5, Tilakwadi 2nd Gate'],
  ['Deepak Nair', 'Kollam', 'Kerala', '691001', 'Chinnakada Road'],
  ['Ganesh Iyer', 'Thanjavur', 'Tamil Nadu', '613001', '41, South Main Street'],
  ['Shringar Collections (Kiran Patil)', 'Solapur', 'Maharashtra', '413001', 'Shop 9, Navi Peth'],
];
for (const [name, city, state, pin, line1] of MORE) {
  const key = name.toLowerCase().replace(/\(.*\)/, '').trim().split(' ')[0]!;
  CUSTOMERS.push({ name, key: CUSTOMERS.some((c) => c.key === key) ? `${key}2` : key, city, state, pin, line1, ...(name.includes('(') ? { wholesale: true } : {}) });
}

/** Registered but never verified their email, so they appear in the admin user list with no orders. */
const UNVERIFIED = [
  { name: 'Ritika Jain', key: 'ritika' },
  { name: 'Suresh Babu', key: 'suresh' },
];

/** People who applied to sell. Fictional; documents are generated "SAMPLE" PDFs, not real certificates. */
interface Applicant { key: string; owner: string; business: string; type: string; city: string; outcome: 'PENDING' | 'PENDING_NO_DOCS' | 'REJECTED' | 'APPROVED' | 'SUSPENDED'; reason?: string; daysAgo: number }
const APPLICANTS: Applicant[] = [
  { key: 'kanchi', owner: 'Murugan Selvam', business: 'Kanchi Pattu Weavers', type: 'WEAVER', city: 'Kanchipuram', outcome: 'PENDING', daysAgo: 2 },
  { key: 'jaipurprints', owner: 'Farida Bano', business: 'Pink City Block Prints', type: 'MANUFACTURER', city: 'Jaipur', outcome: 'PENDING', daysAgo: 3 },
  { key: 'surat', owner: 'Hitesh Desai', business: 'Surat Synthetics Wholesale', type: 'WHOLESALER', city: 'Surat', outcome: 'PENDING', daysAgo: 5 },
  { key: 'kotastudio', owner: 'Rekha Meena', business: 'Kota Doria Studio', type: 'WEAVER', city: 'Kota', outcome: 'PENDING_NO_DOCS', daysAgo: 1 },
  { key: 'quickfab', owner: 'Rohit Malhotra', business: 'QuickFab Deals', type: 'RETAILER', city: 'Delhi', outcome: 'REJECTED', reason: 'The GST certificate is for a different business name. Please upload a certificate in the name of QuickFab Deals and apply again.', daysAgo: 12 },
  { key: 'maheshwari', owner: 'Sunanda Choudhary', business: 'Maheshwar Handloom Collective', type: 'WEAVER', city: 'Maheshwar', outcome: 'APPROVED', daysAgo: 20 },
  { key: 'urbanthreads', owner: 'Kabir Anand', business: 'Urban Threads Studio', type: 'MANUFACTURER', city: 'Bengaluru', outcome: 'APPROVED', daysAgo: 16 },
  { key: 'fastfashion', owner: 'Sameer Khan', business: 'Bargain Bazaar Online', type: 'RETAILER', city: 'Mumbai', outcome: 'SUSPENDED', reason: 'Several customers reported items that did not match the listing photos. Suspended while we review.', daysAgo: 40 },
];

const REVIEWS: Record<number, { title: string; body: string }[]> = {
  5: [
    { title: 'Exactly as shown', body: 'The colour is exactly like the picture and the fabric feels lovely. Stitching is neat. Will order again.' },
    { title: 'Beautiful for the price', body: 'Wore it to my cousin’s mehendi and got so many compliments. Fits true to size.' },
    { title: 'Lovely quality', body: 'Soft fabric, rich colour, and it came well packed. Delivery was quicker than expected.' },
    { title: 'Perfect for festive wear', body: 'The zari work is neat and the drape is very graceful. Totally worth it.' },
    { title: 'Great fabric', body: 'Breathable and comfortable even in this heat. Washed once, no colour bleed.' },
  ],
  4: [
    { title: 'Good, slightly different shade', body: 'Nice quality overall. The shade is a little darker than on screen, but still pretty.' },
    { title: 'Comfortable', body: 'Comfortable for daily wear. Sleeves were a bit long for me, easy to alter.' },
    { title: 'Nice', body: 'Good stitching and the print is crisp. Took a day longer to arrive than shown.' },
    { title: 'Value for money', body: 'Good quality for the price. I would size down if you are between sizes.' },
  ],
  3: [
    { title: 'Okay', body: 'The fabric is fine but thinner than I expected. Needs a lining for a saree-style drape.' },
    { title: 'Average', body: 'Colour is good, but there were a few loose threads at the hem.' },
  ],
  2: [{ title: 'Not as expected', body: 'The fit was too loose at the waist and the colour faded a little after the first wash.' }],
};

/**
 * Contain links, so the platform holds them for an admin to moderate. The admin approves the first,
 * rejects the second (spam), and leaves the rest in the queue.
 */
const HELD_REVIEWS = [
  { rating: 5, title: 'Lovely, see how I styled it', body: 'Wore it for Diwali, the colour is rich and the fall is perfect. Styling photos: https://photos.example.com/diwali-look' },
  { rating: 1, title: 'Cheaper elsewhere!!!', body: 'Buy the same thing for half price at www.cheap-fabric-deals.example, DM for discount codes' },
  { rating: 4, title: 'Photos of the drape', body: 'Lovely saree, I posted photos of how it drapes here: https://photos.example.com/asha-saree' },
  { rating: 5, title: 'Great for my boutique', body: 'Good quality pieces. Other boutique owners can see our collection at www.example-boutique.in' },
];

const DISPUTES = [
  { subject: 'Parcel arrived damaged', description: 'The outer packet was torn and one item has a water stain. I have photos of the packaging if needed.' },
  { subject: 'Wrong colour delivered', description: 'I ordered the maroon one but received a dark brown piece. The tag says maroon but it is clearly a different shade.' },
  { subject: 'Item missing from parcel', description: 'The invoice lists two items but only the kurti was in the parcel. The dupatta is missing.' },
  { subject: 'Size label does not match', description: 'The kurti is labelled M but measures like an S. The seller has not replied to my message for 4 days.' },
];

const ORDER_COUNT = Number(process.env.DEMO_ORDERS ?? 400);

/** A tiny one-page PDF that says what it is: a sample document for the demo, not a real certificate. */
function samplePdf(title: string, business: string): string {
  const text = `SAMPLE DOCUMENT - ThreadKart demo data. ${title} for ${business}. Not a real certificate.`.replace(/[()\\]/g, '');
  const stream = `BT /F1 12 Tf 50 780 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out; // ASCII only, so string offsets are byte offsets
}

// deterministic choices, so every reset produces the same story
let state = 20261121;
const rnd = () => ((state = (state * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const chance = (p: number) => rnd() < p;

// ------------------------------------------------------------------------------------- HTTP helpers
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let BASE = '';
const ORIGIN = env.frontendOrigins[0] ?? 'http://localhost:5173';

async function call(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: ORIGIN, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Json) : {} };
}

async function ok(method: string, path: string, token?: string, body?: unknown): Promise<Json> {
  const r = await call(method, path, token, body);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body;
}

// ------------------------------------------------------------------------------------- cleanup
/**
 * The admin that makes the demo's moderation decisions, so the audit log has real entries. Its
 * password is random on every reset and never printed: nobody can sign in as it. It is kept across
 * resets because the audit log is append-only and points at it.
 */
export const DEMO_OPS_EMAIL = `operations@${DEMO_DOMAIN}`;

/** Removes every demo customer, demo seller applicant and everything they did, in foreign-key order. */
export async function removeDemoActivity(): Promise<number> {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM users WHERE email LIKE $1 AND email <> $2`, [`%@${DEMO_DOMAIN}`, DEMO_OPS_EMAIL]);
  const ids = rows.map((r) => r.id);
  if (!ids.length) return 0;
  const orders = `(SELECT id FROM orders WHERE user_id = ANY($1::uuid[]))`;
  await pool.query('DELETE FROM reviews WHERE user_id = ANY($1::uuid[])', [ids]);
  await pool.query(`DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE order_id IN ${orders})`, [ids]);
  await pool.query('DELETE FROM returns WHERE user_id = ANY($1::uuid[])', [ids]);
  await pool.query(`DELETE FROM disputes WHERE raised_by = ANY($1::uuid[]) OR order_id IN ${orders}`, [ids]);
  await pool.query(`DELETE FROM payments WHERE order_id IN ${orders}`, [ids]);
  await pool.query('DELETE FROM orders WHERE user_id = ANY($1::uuid[])', [ids]);
  // demo seller applicants: their listings and documents (skipped if a real customer has ordered from them)
  const { rows: sellers } = await pool.query<{ id: string; user_id: string }>('SELECT id, user_id FROM sellers WHERE user_id = ANY($1::uuid[])', [ids]);
  for (const sl of sellers) {
    const used = await pool.query('SELECT 1 FROM seller_orders WHERE seller_id = $1 LIMIT 1', [sl.id]);
    if (used.rowCount) {
      console.warn(`kept demo seller ${sl.id}: someone has ordered from it`);
      ids.splice(ids.indexOf(sl.user_id), 1);
      continue;
    }
    await pool.query('DELETE FROM products WHERE seller_id = $1', [sl.id]);
    await pool.query('DELETE FROM seller_verifications WHERE seller_id = $1', [sl.id]);
    await pool.query('DELETE FROM sellers WHERE id = $1', [sl.id]);
  }
  await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [ids]);
  return ids.length;
}

/** Creates (or re-keys) the demo operations admin and returns its access token. */
async function opsAdminToken(): Promise<string> {
  const password = randomBytes(24).toString('base64url');
  const hash = await hashPassword(password);
  await pool.query(
    `INSERT INTO users (email, password_hash, role, full_name, email_verified_at) VALUES ($1, $2, 'ADMIN', 'Demo Operations (sample admin)', now())
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, status = 'ACTIVE'`,
    [DEMO_OPS_EMAIL, hash],
  );
  return (await ok('POST', '/auth/login', undefined, { email: DEMO_OPS_EMAIL, password })).accessToken as string;
}

// ------------------------------------------------------------------------------------- backdating
/** Timestamp columns written while an order is processed. Everything created after `since` moves back. */
const SHIFT: Record<string, string[]> = {
  orders: ['placed_at', 'created_at', 'updated_at', 'reservation_expires_at', 'confirmed_at', 'cancelled_at'],
  seller_orders: ['created_at', 'updated_at', 'invoiced_at', 'delivery_eta_from', 'delivery_eta_to'],
  order_status_history: ['created_at'],
  payments: ['verified_at', 'created_at', 'updated_at'],
  refunds: ['created_at', 'updated_at'],
  shipments: ['shipped_at', 'delivered_at', 'created_at', 'updated_at', 'estimated_delivery'],
  returns: ['created_at', 'updated_at', 'resolved_at'],
  disputes: ['created_at', 'updated_at'],
  reviews: ['created_at', 'updated_at'],
  stock_movements: ['created_at'],
  notifications: ['created_at', 'read_at'],
  product_events: ['created_at'],
  coupon_redemptions: ['redeemed_at'],
};

async function dbNow(): Promise<Date> {
  return (await pool.query<{ t: Date }>('SELECT clock_timestamp() AS t')).rows[0]!.t;
}

/**
 * Moves everything created since `since` back by `days` (plus a time of day), so dashboards show
 * a believable history instead of 60 orders placed in the same minute.
 */
async function backdate(since: Date, days: number) {
  const shift = `${days} days ${Math.floor(rnd() * 10)} hours ${Math.floor(rnd() * 60)} minutes`;
  for (const [table, cols] of Object.entries(SHIFT)) {
    const key = table === 'coupon_redemptions' ? 'redeemed_at' : 'created_at';
    const sets = cols.map((c) => `${c} = ${c} - $2::interval`).join(', ');
    await pool.query(`UPDATE ${table} SET ${sets} WHERE ${key} >= $1`, [since, shift]);
  }
}

// ------------------------------------------------------------------------------------- scenario
type Final = 'NEW' | 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED' | 'FAILED' | 'RETURNED' | 'RETURN_REQUESTED' | 'RETURN_APPROVED' | 'RETURN_REJECTED' | 'DISPUTE';

/**
 * The order book: ages over the last six months (more recent orders than old ones) and a final
 * state for each. Recent orders are still moving; older ones have finished. Every state appears a
 * fixed number of times (scaled with the number of orders) so every screen has something to show.
 */
function plan(n: number): { daysAgo: number; final: Final }[] {
  // most orders spread over six months, plus a steady flow in the last few days so sellers have work in hand
  const recent = Math.round(n * 0.15);
  const ages = [
    ...Array.from({ length: n - recent }, () => Math.max(0, Math.round(180 * (1 - Math.sqrt(rnd()))))),
    ...Array.from({ length: recent }, () => Math.floor(rnd() * 5)),
  ].sort((a, b) => b - a);
  const k = Math.max(1, Math.round(n / 60));
  const times = (xs: Final[]) => Array.from({ length: k }, () => xs).flat();
  const bands: [number, number, Final, Final[]][] = [
    // [from days, to days, default state, special states spread through the band]
    [15, 999, 'DELIVERED', times(['RETURNED', 'CANCELLED', 'FAILED', 'RETURN_REJECTED', 'DISPUTE', 'RETURNED', 'CANCELLED', 'FAILED'])],
    [5, 14, 'DELIVERED', times(['RETURN_REQUESTED', 'DISPUTE', 'SHIPPED', 'RETURN_APPROVED', 'RETURN_REQUESTED', 'DISPUTE'])],
    [2, 4, 'SHIPPED', times(['PROCESSING', 'CANCELLED', 'PROCESSING', 'DELIVERED', 'PROCESSING'])],
    [0, 1, 'NEW', ['PROCESSING', 'FAILED', 'PROCESSING', 'SHIPPED']],
  ];
  const out: { daysAgo: number; final: Final }[] = [];
  for (const [from, to, dflt, special] of bands) {
    const inBand = ages.filter((d) => d >= from && d <= to);
    const step = Math.max(1, Math.floor(inBand.length / (special.length + 1)));
    inBand.forEach((daysAgo, i) => {
      const j = (i + 1) % step === 0 ? (i + 1) / step - 1 : -1;
      out.push({ daysAgo, final: j >= 0 && j < special.length ? special[j]! : dflt });
    });
  }
  return out;
}

interface Pickable { variant_id: string; product_id: string; price_unit: string; moq: number; qty_step: number; available: number; is_wholesale_only: boolean; category: string }

async function catalogue(): Promise<Pickable[]> {
  const { rows } = await pool.query<Pickable>(
    `SELECT v.id AS variant_id, p.id AS product_id, p.price_unit, v.moq::float8 AS moq, v.qty_step::float8 AS qty_step,
            (i.quantity_on_hand - i.quantity_reserved)::float8 AS available, NOT p.is_retail_enabled AS is_wholesale_only, c.slug AS category
       FROM product_variants v JOIN products p ON p.id = v.product_id JOIN inventory i ON i.variant_id = v.id
       JOIN categories c ON c.id = p.category_id JOIN sellers s ON s.id = p.seller_id
      WHERE p.status = 'ACTIVE' AND v.is_active AND s.is_sample ORDER BY v.sku`,
  );
  return rows;
}

function quantityFor(v: Pickable, wholesale: boolean): number {
  if (v.price_unit === 'METRE') {
    const metres = wholesale ? pick([25, 30, 50]) : pick([1.5, 2, 2.5, 3, 4, 5]);
    return Math.max(v.moq, Math.round(metres / v.qty_step) * v.qty_step);
  }
  if (wholesale && v.category === 'tshirts') return pick([12, 25, 30]);
  return Math.max(v.moq, chance(0.15) ? 2 : 1);
}

async function run(opts: { demand: boolean; photos: boolean }) {
  const removed = await removeDemoActivity();
  console.log(`removed ${removed} previous demo customers and their activity`);
  // real photos for the catalogue (needs internet; skipped quietly when offline or with --no-photos)
  const credits = resolve(import.meta.dirname, '../../database/seeds/photos/CREDITS.json');
  if (opts.photos && existsSync(credits)) console.log('photos: using the real photos already downloaded (run `npm run photos:fetch` to fill gaps).');
  else if (opts.photos) {
    console.log('photos: downloading real photos for the catalogue (first time only, a few minutes; --no-photos to skip)…');
    try {
      await fetchSamplePhotos([], (m) => console.log(m.startsWith('  ') ? m.replace(/^\s+/, '  · ') : m));
    } catch (err) {
      console.warn(`photos: skipped (${(err as Error).message.slice(0, 160)}); the drawn images are used. Run \`npm run photos:fetch\` later.`);
    }
  }
  const s = await seed({ syntheticEvents: true });
  console.log(`catalogue: ${s.products} products from ${s.sellers} sample sellers`);
  // the sample sellers have been on the platform for a while (8 months to 2 years)
  await pool.query(
    `UPDATE sellers s SET created_at = now() - make_interval(days => 240 + (abs(hashtext(s.slug)) % 480)),
            approved_at = now() - make_interval(days => 236 + (abs(hashtext(s.slug)) % 480)) WHERE s.is_sample`,
  );
  await pool.query(`UPDATE users u SET created_at = s.created_at FROM sellers s WHERE s.user_id = u.id AND s.is_sample`);

  const app = createApp({ credentialRateLimit: 1000 });
  const server: Server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // ---- sellers (sample sellers sign in like real ones)
    const { rows: sellerRows } = await pool.query<{ id: string; email: string }>(
      `SELECT s.id, u.email FROM sellers s JOIN users u ON u.id = s.user_id WHERE s.is_sample`,
    );
    const sellerToken = new Map<string, string>();
    for (const r of sellerRows) {
      const b = await ok('POST', '/auth/login', undefined, { email: r.email, password: SAMPLE_SELLER_PASSWORD });
      sellerToken.set(r.id, b.accessToken as string);
    }

    // ---- customers
    const people: { c: DemoCustomer; token: string; addressId: string; userId: string }[] = [];
    for (const [i, c] of CUSTOMERS.entries()) {
      const email = `${c.key}@${DEMO_DOMAIN}`;
      const reg = await ok('POST', '/auth/register', undefined, { fullName: c.name, email, password: DEMO_PASSWORD });
      const userId = reg.user.id as string;
      await pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [userId]);
      const token = reg.accessToken as string;
      const a = await ok('POST', '/users/me/addresses', token, {
        recipientName: c.name.replace(/^.*\((.*)\)$/, '$1'), phone: `98${String(20000000 + i * 137731).padStart(8, '0')}`,
        line1: c.line1, city: c.city, state: c.state, postalCode: c.pin, isDefault: true,
      });
      people.push({ c, token, addressId: a.address.id as string, userId });
    }
    // registration dates spread over the last ~8 months; a couple of people never verified their email
    for (const p of people) await pool.query(`UPDATE users SET created_at = now() - ($2 || ' days')::interval WHERE id = $1`, [p.userId, String(185 + Math.floor(rnd() * 60))]);
    for (const u of UNVERIFIED) {
      const reg = await ok('POST', '/auth/register', undefined, { fullName: u.name, email: `${u.key}@${DEMO_DOMAIN}`, password: DEMO_PASSWORD });
      await pool.query(`UPDATE users SET created_at = now() - interval '3 days' WHERE id = $1`, [reg.user.id]);
    }

    const stock = await catalogue();
    const garments = stock.filter((v) => v.price_unit !== 'METRE');
    const fabrics = stock.filter((v) => v.price_unit === 'METRE' && !v.is_wholesale_only);
    const bulk = stock.filter((v) => v.category === 'tshirts' || v.is_wholesale_only);

    const tally: Record<string, number> = {};
    const usedCoupon = new Set<string>();
    const delivered: { token: string; productId: string; orderId: string }[] = [];
    for (const [n, { daysAgo, final }] of plan(ORDER_COUNT).entries()) {
      const who = people[(n * 7) % people.length]!;
      const since = await dbNow();

      // basket: mostly garments, sometimes fabric; the boutique buys in bulk
      const lines: { v: Pickable; qty: number }[] = [];
      const count = pick([1, 1, 1, 2, 2, 3]);
      for (let k = 0; k < count; k++) {
        const pool_ = who.c.wholesale ? bulk : chance(0.7) ? garments : fabrics;
        const v = pick(pool_);
        const qty = quantityFor(v, Boolean(who.c.wholesale));
        if (v.available < qty + 2 || lines.some((l) => l.v.variant_id === v.variant_id)) continue;
        lines.push({ v, qty });
        v.available -= qty;
      }
      if (!lines.length) continue;

      await clearCart(who.token);
      for (const l of lines) await ok('POST', '/cart/items', who.token, { variantId: l.v.variant_id, quantity: l.qty });
      // about one order in five uses a coupon (each customer can use each coupon once)
      const coupon = who.c.wholesale ? 'BULK500' : 'WELCOME10';
      const tryCoupon = !usedCoupon.has(`${who.userId}:${coupon}`) && chance(0.35);
      let checkout = await call('POST', '/checkout', who.token, { addressId: who.addressId, idempotencyKey: randomUUID().replace(/-/g, ''), ...(tryCoupon ? { couponCode: coupon } : {}) });
      if (checkout.status >= 400 && tryCoupon) checkout = await call('POST', '/checkout', who.token, { addressId: who.addressId, idempotencyKey: randomUUID().replace(/-/g, '') });
      else if (tryCoupon) usedCoupon.add(`${who.userId}:${coupon}`);
      if (checkout.status >= 400) throw new Error(`checkout → ${checkout.status} ${JSON.stringify(checkout.body).slice(0, 300)}`);
      const orderId = checkout.body.orderId as string;

      if (final === 'FAILED') {
        await ok('POST', '/payments/mock/checkout', who.token, { orderId, outcome: 'failure' });
        await ok('POST', '/payments/failed', who.token, { orderId, reason: 'Payment declined by bank (simulated)' });
      } else {
        const sim = await ok('POST', '/payments/mock/checkout', who.token, { orderId, outcome: 'success', method: pick(['upi', 'upi', 'card', 'netbanking']) });
        await ok('POST', '/payments/verify', who.token, {
          orderId, razorpayOrderId: sim.razorpay_order_id, razorpayPaymentId: sim.razorpay_payment_id, razorpaySignature: sim.razorpay_signature,
        });
        const detail = (await ok('GET', `/orders/${orderId}`, who.token)).order;
        if (final === 'CANCELLED') {
          await ok('POST', `/orders/${orderId}/cancel`, who.token, { reason: pick(['Ordered the wrong size', 'Found a different colour I prefer', 'Plans changed']) });
        } else if (final !== 'NEW') {
          for (const so of detail.sellerOrders as Json[]) {
            const t = sellerToken.get(await sellerIdOf(so.id as string))!;
            await ok('POST', `/seller/orders/${so.id}/status`, t, { status: 'PROCESSING' });
            if (final === 'PROCESSING') continue;
            const eta = new Date(Date.now() + (3 + Math.floor(rnd() * 4)) * 86_400_000).toISOString().slice(0, 10);
            await ok('POST', `/seller/orders/${so.id}/status`, t, {
              status: 'SHIPPED', carrier: pick(['Delhivery', 'Blue Dart', 'India Post', 'Ekart', 'DTDC', 'Xpressbees', 'Shadowfax']),
              trackingNumber: `TK${createHash('md5').update(String(so.id)).digest('hex').slice(0, 10).toUpperCase()}`,
              estimatedDelivery: eta,
              note: pick(['Packed in a moisture-proof cover.', 'Shipped in one parcel.', 'Gift-wrapped as requested.', 'Packed flat to avoid creases.', undefined]),
            });
            if (final === 'SHIPPED') continue;
            await ok('POST', `/seller/orders/${so.id}/status`, t, { status: 'DELIVERED' });
          }
          const after = (await ok('GET', `/orders/${orderId}`, who.token)).order;
          const items = (after.sellerOrders as Json[]).flatMap((so) => (so.items as Json[]).map((it): Json => ({ ...it, sellerOrderId: so.id })));
          if (final === 'RETURNED' || final === 'RETURN_REQUESTED' || final === 'RETURN_APPROVED' || final === 'RETURN_REJECTED') {
            const it = items[0]!;
            await ok('POST', `/orders/${orderId}/returns`, who.token, {
              orderItemId: it.id, quantity: it.quantity, reason: pick(['Size too small, would like a refund', 'The colour is quite different from the photo', 'Fabric has a small snag near the hem']),
            });
            if (final !== 'RETURN_REQUESTED') {
              const t = sellerToken.get(await sellerIdOf(it.sellerOrderId as string))!;
              const ret = (await ok('GET', `/seller/orders/${it.sellerOrderId}`, t)).order.returns.find((r: Json) => r.status === 'REQUESTED');
              if (final === 'RETURN_REJECTED') {
                await ok('POST', `/seller/returns/${ret.id}`, t, { decision: 'REJECT', note: pick(['The item was washed and the tags removed, so we can’t accept it back.', 'Custom-stitched blouses can’t be returned (shown on the listing).']) });
              } else {
                await ok('POST', `/seller/returns/${ret.id}`, t, { decision: 'APPROVE', note: 'Please pack it in the original cover; our courier will collect it in 2–3 days.' });
                if (final === 'RETURNED') await ok('POST', `/seller/returns/${ret.id}`, t, { decision: 'RECEIVE', note: 'Received in original condition' });
              }
            }
          }
          if (final === 'DISPUTE') await ok('POST', `/orders/${orderId}/disputes`, who.token, pick(DISPUTES));
          if (final === 'DELIVERED') for (const it of items) delivered.push({ token: who.token, productId: it.productId as string, orderId });
        }
      }
      await clearCart(who.token);
      await backdate(since, daysAgo);
      tally[final] = (tally[final] ?? 0) + 1;
    }

    // ---- verified-purchase reviews on about 60% of delivered items
    console.log(`delivered items available for review: ${delivered.length}`);
    let reviews = 0;
    for (const [k, d] of delivered.entries()) {
      if (k >= HELD_REVIEWS.length && !chance(0.55)) continue;
      const rating = pick([5, 5, 5, 4, 4, 4, 3, 2]);
      const since = await dbNow();
      const r = await call('POST', `/products/${d.productId}/reviews`, d.token, HELD_REVIEWS[k] ?? { rating, ...pick(REVIEWS[rating]!) });
      if (r.status === 201) {
        reviews++;
        await backdate(since, Math.floor(rnd() * 20));
      } else if (r.status !== 409 && r.status !== 403) { // 403/409: already reviewed this product from an earlier order
        console.warn(`review not created: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      }
    }

    // ---- wishlists and two abandoned carts
    for (const p of people) {
      for (let k = 0; k < 2 + Math.floor(rnd() * 4); k++) await call('POST', '/wishlist/items', p.token, { productId: pick(garments).product_id });
    }
    for (const p of people.slice(0, 2)) {
      const v = pick(garments.filter((g) => g.available > 3));
      await ok('POST', '/cart/items', p.token, { variantId: v.variant_id, quantity: 1 });
    }

    // ---- the admin side: moderation, disputes, seller applications, new listings, user support
    const ops = await opsAdminToken();
    const adminLog = await adminActivity(ops, people, sellerToken, garments);

    // backdating can move a promised delivery day onto a Sunday; couriers don't deliver then
    for (const col of ['delivery_eta_from', 'delivery_eta_to']) {
      await pool.query(`UPDATE seller_orders SET ${col} = ${col} + 1 WHERE extract(dow FROM ${col}) = 0`);
    }
    await pool.query(`UPDATE shipments SET estimated_delivery = estimated_delivery + 1 WHERE extract(dow FROM estimated_delivery) = 0`);

    // ---- people sign in at different times; some notifications have been read
    await pool.query(`UPDATE users SET last_login_at = now() - (random() * interval '20 days') WHERE email LIKE $1 AND email_verified_at IS NOT NULL`, [`%@${DEMO_DOMAIN}`]);
    await pool.query(`UPDATE users u SET last_login_at = now() - (random() * interval '3 days') FROM sellers s WHERE s.user_id = u.id AND s.is_sample`);
    await pool.query(`UPDATE notifications SET read_at = created_at + interval '2 hours' WHERE read_at IS NULL AND created_at < now() - interval '4 days'`);

    console.log(`orders: ${Object.entries(tally).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(', ')}`);
    console.log(`admin: ${adminLog}`);
    console.log(`reviews: ${reviews} (some held for moderation), customers: ${people.length}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }

  await refreshPopularity();
  if (opts.demand) {
    console.log('simulating 12 weeks of search demand…');
    const r = spawnSync(process.execPath, ['--import', 'tsx', resolve(import.meta.dirname, 'simulate-demand.ts')], { stdio: 'inherit', env: process.env });
    if (r.status !== 0) throw new Error('demand simulation failed');
  }
  const wroteHistory = forecastHistory();
  await aiRefresh(opts.demand, wroteHistory);
}

/**
 * Asks the AI service to recompute demand insights and run a forecast, so those pages are filled
 * straight away. Skipped (with a hint) when the AI service isn't running.
 */
async function aiRefresh(demand: boolean, wroteHistory: boolean) {
  let forecast = wroteHistory;
  const app = createApp({ credentialRateLimit: 1000 });
  const server: Server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const ops = await opsAdminToken();
    if (demand) {
      const r = await call('POST', '/admin/demand/recompute', ops);
      console.log(r.status < 400 ? 'demand insights: recomputed' : 'demand insights: start the AI service, then Admin > Demand intelligence > Recompute');
    }
    if (!forecast) {
      // no local Python virtualenv found: ask the running AI service to write the labelled history instead
      const h = await call('POST', '/admin/forecasts/demo-history', ops);
      forecast = h.status < 400;
      console.log(forecast ? `forecasting: wrote ${String(h.body.rows)} labelled SYNTHETIC sales rows via the AI service` : 'forecasting: start the AI service, then Admin > Forecasting > "Create demo sales history & forecast"');
    }
    if (forecast) {
      console.log('forecasting: running the forecast (about a minute)…');
      const r = await call('POST', '/admin/forecasts/run', ops);
      console.log(r.status < 400 ? `forecasting: run ${String(r.body.status ?? 'finished').toLowerCase()}` : 'forecasting: start the AI service, then Admin > Forecasting > Run now');
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

/**
 * Forecasting needs 26+ weeks of sales; the demo has ~12. The AI service can write clearly labelled
 * SYNTHETIC history for development. Runs it if the AI service's virtualenv is where SETUP puts it.
 */
function forecastHistory(): boolean {
  const ai = resolve(import.meta.dirname, '../../ai-service');
  const python = [resolve(ai, '.venv/Scripts/python.exe'), resolve(ai, '.venv/bin/python'), process.env.AI_PYTHON ?? ''].find((p) => p && existsSync(p));
  if (!python) {
    return false; // aiRefresh asks the AI service instead
  }
  console.log('forecasting: writing labelled synthetic sales history…');
  const r = spawnSync(python, ['-m', 'forecasting.synth'], { cwd: ai, stdio: 'inherit', env: process.env });
  if (r.status !== 0) console.warn('forecasting history step failed (the rest of the demo data is fine).');
  return r.status === 0;
}

async function clearCart(token: string) {
  const cart = await ok('GET', '/cart', token);
  for (const line of (cart.lines ?? []) as Json[]) await ok('DELETE', `/cart/items/${line.id}`, token);
}

/** Everything an admin team would have done recently. Returns a one-line summary. */
async function adminActivity(ops: string, people: { c: DemoCustomer; token: string; userId: string }[], sellerToken: Map<string, string>, garments: Pickable[]): Promise<string> {
  const done: string[] = [];

  // held reviews: approve one, reject the spam, leave the rest in the queue
  const held = (await ok('GET', '/admin/reviews?status=PENDING', ops)).items as Json[];
  const byTitle = (t: string) => held.find((r) => r.title === t);
  const good = byTitle(HELD_REVIEWS[0]!.title);
  const spam = byTitle(HELD_REVIEWS[1]!.title);
  if (good) await ok('POST', `/admin/reviews/${good.id}/decision`, ops, { decision: 'APPROVE' });
  if (spam) await ok('POST', `/admin/reviews/${spam.id}/decision`, ops, { decision: 'REJECT' });
  done.push(`${held.length - (good ? 1 : 0) - (spam ? 1 : 0)} reviews left to moderate`);

  // disputes: oldest resolved or closed, some in review, the newest still open
  const disputes = ((await ok('GET', '/admin/disputes', ops)).items as Json[]).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const outcomes: [string, string | undefined][] = [
    ['RESOLVED', 'Seller sent a replacement by Blue Dart; customer confirmed it arrived in good condition.'],
    ['RESOLVED', 'Refund of the missing item issued by the seller. Customer informed by email.'],
    ['CLOSED', 'Customer confirmed the colour difference is acceptable after seeing it in daylight; no action needed.'],
    ['IN_REVIEW', undefined],
    ['IN_REVIEW', undefined],
  ];
  for (const [i, d] of disputes.entries()) {
    const o = outcomes[i];
    if (!o || i >= disputes.length - 2) break; // the two newest stay OPEN
    if (o[0] !== 'IN_REVIEW') await ok('PATCH', `/admin/disputes/${d.id}`, ops, { status: 'IN_REVIEW' });
    await ok('PATCH', `/admin/disputes/${d.id}`, ops, { status: o[0], ...(o[1] ? { resolution: o[1] } : {}) });
  }
  done.push(`${disputes.length} disputes`);

  // seller applications
  let listingsQueued = 0;
  for (const a of APPLICANTS) {
    const email = `${a.key}@${DEMO_DOMAIN}`;
    const reg = await ok('POST', '/auth/register/seller', undefined, { fullName: a.owner, email, password: DEMO_PASSWORD, businessName: a.business, sellerType: a.type });
    const userId = reg.user.id as string;
    const token = reg.accessToken as string;
    await pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [userId]);
    await call('PATCH', '/seller/me', token, { displayLocation: a.city, description: `${a.business} from ${a.city}. (Fictional demo seller.)` });
    if (a.outcome !== 'PENDING_NO_DOCS') {
      for (const [type, title] of [['GST_CERTIFICATE', 'GST registration certificate'], ['PAN', 'PAN card'], ['BANK_PROOF', 'Cancelled cheque']] as const) {
        const form = new FormData();
        form.append('documentType', type);
        form.append('file', new Blob([samplePdf(title, a.business)], { type: 'application/pdf' }), `${type.toLowerCase()}-sample.pdf`);
        const r = await fetch(`${BASE}/api/v1/seller/me/documents`, { method: 'POST', headers: { origin: ORIGIN, authorization: `Bearer ${token}` }, body: form });
        if (r.status >= 400) console.warn(`document upload for ${a.business}: ${r.status} ${(await r.text()).slice(0, 200)}`);
      }
    }
    const sellerId = (await pool.query<{ id: string }>('SELECT id FROM sellers WHERE user_id = $1', [userId])).rows[0]!.id;
    if (a.outcome === 'REJECTED') await ok('POST', `/admin/sellers/${sellerId}/decision`, ops, { decision: 'REJECT', reason: a.reason });
    if (a.outcome === 'APPROVED' || a.outcome === 'SUSPENDED') {
      await ok('POST', `/admin/sellers/${sellerId}/decision`, ops, { decision: 'APPROVE' });
      listingsQueued += await newListings(token, sellerId, a);
    }
    if (a.outcome === 'SUSPENDED') await ok('POST', `/admin/sellers/${sellerId}/decision`, ops, { decision: 'SUSPEND', reason: a.reason });
    await pool.query(`UPDATE sellers SET created_at = now() - ($2 || ' days')::interval WHERE id = $1`, [sellerId, String(a.daysAgo)]);
    await pool.query(`UPDATE users SET created_at = now() - ($2 || ' days')::interval WHERE id = $1`, [userId, String(a.daysAgo)]);
  }
  done.push(`${APPLICANTS.length} seller applications`);

  // catalogue queue: approve the oldest submission, reject one, leave the rest waiting
  const queue = (await ok('GET', '/admin/products?status=PENDING_REVIEW', ops)).items as Json[];
  if (queue[0]) await ok('POST', `/admin/products/${queue[0].id}/decision`, ops, { decision: 'APPROVE' });
  if (queue[1]) await ok('POST', `/admin/products/${queue[1].id}/decision`, ops, { decision: 'REJECT', reason: 'The photos are too dark to judge the colour. Please add a photo in daylight and a close-up of the weave.' });
  done.push(`${Math.max(0, queue.length - 2)} of ${listingsQueued} new listings awaiting review`);

  // user support: a suspension, a reactivation, a password reset link
  const flagged = people.find((p) => p.c.key === 'manish')!;
  const returning = people.find((p) => p.c.key === 'irfan')!;
  await ok('POST', `/admin/users/${flagged.userId}/action`, ops, { decision: 'SUSPEND', reason: 'Bank reported several disputed payments (chargebacks). Suspended pending review.' });
  await ok('POST', `/admin/users/${returning.userId}/action`, ops, { decision: 'SUSPEND', reason: 'Account showed sign-ins from an unusual location.' });
  await ok('POST', `/admin/users/${returning.userId}/action`, ops, { decision: 'REACTIVATE' });
  await ok('POST', `/admin/users/${people.find((p) => p.c.key === 'sunita')!.userId}/password-reset`, ops, {});
  done.push('1 customer suspended');

  // sellers restock a few sold-out sizes (stock history), leaving most sold out for testing
  const { rows: out } = await pool.query<{ variant_id: string; seller_id: string }>(
    `SELECT v.id AS variant_id, p.seller_id FROM product_variants v JOIN products p ON p.id = v.product_id JOIN inventory i ON i.variant_id = v.id
      JOIN sellers s ON s.id = p.seller_id WHERE s.is_sample AND i.quantity_on_hand - i.quantity_reserved <= 0 ORDER BY v.sku LIMIT 12`,
  );
  for (const r of out) {
    await ok('POST', `/seller/inventory/${r.variant_id}/adjust`, sellerToken.get(r.seller_id)!, { change: pick([10, 12, 20, 25]), reason: 'RESTOCK', note: pick(['New lot from the weaver', 'Restocked from warehouse', 'Fresh batch stitched']) });
  }
  void garments;
  done.push(`${out.length} sold-out sizes restocked`);
  return done.join(', ');
}

/** An approved applicant prepares listings: two submitted for review, one left as a draft. */
async function newListings(token: string, sellerId: string, a: Applicant): Promise<number> {
  const { rows: imgs } = await pool.query<{ url: string; storage_key: string; slug: string; alt_text: string | null }>(
    `SELECT DISTINCT ON (c.slug) pi.url, pi.storage_key, c.slug, pi.alt_text FROM product_images pi JOIN products p ON p.id = pi.product_id JOIN categories c ON c.id = p.category_id
      WHERE c.slug IN ('sarees','kurtis','dupattas') AND pi.is_primary ORDER BY c.slug, pi.url`,
  );
  const items = [
    { name: `${a.city} Handwoven Cotton Saree`, cat: 'sarees', price: 2199, colour: ['Peacock Blue', '#1F6E8C', 'BLUE'] },
    { name: `${a.city} Block Print Kurti`, cat: 'kurtis', price: 899, colour: ['Indigo', '#2E3A87', 'BLUE'] },
    { name: `${a.city} Chanderi Dupatta`, cat: 'dupattas', price: 749, colour: ['Rani Pink', '#C2185B', 'PINK'] },
  ];
  let submitted = 0;
  for (const [i, it] of items.entries()) {
    const sizes = it.cat === 'kurtis' ? ['S', 'M', 'L', 'XL'] : [undefined];
    const body = {
      name: it.name, categorySlug: it.cat, material: 'COTTON', pattern: it.cat === 'kurtis' ? 'ETHNIC' : 'SOLID', weaveType: 'PLAIN', gsm: 95,
      description: `${it.name} by ${a.business}. Soft, breathable cotton made in small batches; slight variations are part of the handmade process. (Fictional demo listing.)`,
      usageTags: [], occasionTags: ['CASUAL', 'FESTIVE'], priceUnit: 'PIECE', retail: true, wholesale: false,
      fibres: [{ fibre: 'Cotton', percentage: 100 }],
      variants: sizes.map((size) => ({ colourName: it.colour[0], colourHex: it.colour[1], colourFamily: it.colour[2], sizeLabel: size, basePrice: it.price, moq: 1, qtyStep: 1, initialStock: 15 })),
    };
    const r = await call('POST', '/seller/products', token, body);
    if (r.status >= 400) { console.warn(`listing ${it.name}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); continue; }
    const productId = (r.body.product?.id ?? r.body.id) as string;
    const img = imgs.find((x) => x.slug === it.cat);
    if (img) {
      await pool.query(
        `INSERT INTO product_images (product_id, url, storage_key, alt_text, width_px, height_px, sort_order, is_primary) VALUES ($1, $2, $3, $4, 640, 640, 0, true)`,
        // keep the borrowed image's origin note: "(illustration)" or "(photo by … on Pexels)"
        [productId, img.url, img.storage_key, `${it.name} ${/\((illustration|photo by [^)]+)\)$/.exec(img.alt_text ?? '')?.[0] ?? ''}`.trim()],
      );
    }
    if (i < 2) {
      await ok('POST', `/seller/products/${productId}/submit`, token, {});
      submitted++;
    }
  }
  void sellerId;
  return submitted;
}

async function sellerIdOf(sellerOrderId: string): Promise<string> {
  return (await pool.query<{ seller_id: string }>('SELECT seller_id FROM seller_orders WHERE id = $1', [sellerOrderId])).rows[0]!.seller_id;
}

/** Entry point (see scripts/demo-reset.ts, which makes sure the test gateway is used). */
export async function main(argv: string[]): Promise<void> {
  if (env.isProd) {
    console.error('Refusing to create demo orders and reviews in production: they would look like real activity.');
    process.exitCode = 1;
    return;
  }
  if (env.PAYMENT_PROVIDER !== 'mock') {
    console.error('Demo orders use the built-in test gateway: run `npm run demo:reset` (it selects PAYMENT_PROVIDER=mock for itself).');
    process.exitCode = 1;
    return;
  }
  try {
    await run({ demand: !argv.includes('--no-demand'), photos: !argv.includes('--no-photos') && !process.env.CI });
    console.log(`done. Demo customers sign in with <name>@${DEMO_DOMAIN} / ${DEMO_PASSWORD} (e.g. asha@${DEMO_DOMAIN}).`);
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  void main(process.argv.slice(2));
}
