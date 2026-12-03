/**
 * Medicine bottle → product name and strength, for the app's "Log Medicine" scanner.
 *
 * 1. Barcode: US drug barcodes are UPC-A codes that carry the 10-digit NDC (number system "3",
 *    then the NDC, then a check digit). We ask openFDA's NDC directory (free, no key needed; an
 *    optional OPENFDA_API_KEY raises the rate limit) for that UPC or any of the NDC's three
 *    hyphenations (4-4-2, 5-3-2, 5-4-1), since the barcode doesn't say where the hyphens go.
 * 2. Label photo: pharmacy bottles often carry only the pharmacy's own barcode, so the app sends a
 *    photo and a vision model reads the name and strength off the label (parseLabelReply).
 *
 * This only IDENTIFIES what is in the bottle. It never returns or suggests an amount to give: the
 * family types what was actually given. Pure and fetch-injected, so it's unit tested.
 */

export type MedicineMatch = {
  found: true;
  source: "barcode" | "label";
  /** What the family calls it ("Children's Tylenol"). */
  name: string;
  /** Ingredient(s), strength and form ("Acetaminophen 160 mg/5 mL, suspension"). */
  detail?: string;
  /** Product NDC, when the barcode identified it. */
  ndc?: string;
};

/** Digits only, 8 to 14 of them; anything else is not a retail barcode. */
export function normalizeMedicineBarcode(raw: string): string | null {
  const digits = String(raw ?? "").replace(/\D+/g, "");
  if (digits.length < 10 || digits.length > 14) return null;
  return /[1-9]/.test(digits) ? digits : null;
}

/**
 * The 10 NDC digits inside a drug barcode, or null when it isn't one. Accepts UPC-A (12 digits,
 * leading "3"), the same code as EAN-13 / GTIN-14 (leading zeros), or a bare 10 or 11 digit NDC
 * read off a label.
 */
export function ndcDigitsFromBarcode(code: string): string | null {
  let d = code.replace(/\D+/g, "");
  if (d.length === 10) return d;
  if (d.length === 11) return d; // an 11-digit (HIPAA) NDC: handled by ndcVariants
  while (d.length > 12 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 12 && d.startsWith("3")) return d.slice(1, 11);
  return null;
}

/** Every hyphenated product and package NDC that these digits could be. */
export function ndcVariants(digits: string): { packages: string[]; products: string[] } {
  const packages = new Set<string>();
  const products = new Set<string>();
  if (digits.length === 10) {
    const a = `${digits.slice(0, 4)}-${digits.slice(4, 8)}`; // 4-4-2
    const b = `${digits.slice(0, 5)}-${digits.slice(5, 8)}`; // 5-3-2
    const c = `${digits.slice(0, 5)}-${digits.slice(5, 9)}`; // 5-4-1
    packages.add(`${a}-${digits.slice(8)}`);
    packages.add(`${b}-${digits.slice(8)}`);
    packages.add(`${c}-${digits.slice(9)}`);
    products.add(a).add(b).add(c);
  } else if (digits.length === 11) {
    // 5-4-2 with one padded zero; undo the padding in each place it could be.
    const lab = digits.slice(0, 5), prod = digits.slice(5, 9), pkg = digits.slice(9);
    if (lab.startsWith("0")) { packages.add(`${lab.slice(1)}-${prod}-${pkg}`); products.add(`${lab.slice(1)}-${prod}`); }
    if (prod.startsWith("0")) { packages.add(`${lab}-${prod.slice(1)}-${pkg}`); products.add(`${lab}-${prod.slice(1)}`); }
    if (pkg.startsWith("0")) { packages.add(`${lab}-${prod}-${pkg.slice(1)}`); products.add(`${lab}-${prod}`); }
  }
  return { packages: [...packages], products: [...products] };
}

/** The openFDA query for a scanned code: its UPC forms OR any NDC it could be. */
export function openFdaQuery(code: string): string | null {
  const ndc = ndcDigitsFromBarcode(code);
  const terms: string[] = [];
  let upc = code.replace(/\D+/g, "");
  while (upc.length > 12 && upc.startsWith("0")) upc = upc.slice(1);
  if (upc.length === 12) terms.push(`openfda.upc:"${upc}"`, `openfda.upc:"0${upc}"`);
  if (ndc) {
    const v = ndcVariants(ndc);
    for (const p of v.packages) terms.push(`packaging.package_ndc:"${p}"`);
  }
  return terms.length ? terms.join("+") : null;
}

type OpenFdaRecord = {
  brand_name?: string;
  generic_name?: string;
  dosage_form?: string;
  product_ndc?: string;
  active_ingredients?: { name?: string; strength?: string }[];
};

/** "ACETAMINOPHEN" → "Acetaminophen"; mixed-case text is kept as written. */
export function tidyCase(s: string): string {
  const t = s.trim().replace(/\s+/g, " ");
  if (t !== t.toUpperCase()) return t;
  return t.toLowerCase().replace(/(^|[\s(/-])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase());
}

/** "160 mg/5mL" → "160 mg/5 mL"; "200 mg/1" → "200 mg". */
export function tidyStrength(s: string): string {
  return s
    .trim()
    .replace(/\/1$/, "")
    .replace(/(\d)\s*(mg|mcg|g|mL|ml|unit|units|%)\b/gi, "$1 $2")
    .replace(/\bml\b/g, "mL")
    .replace(/\s+/g, " ");
}

/** One openFDA record → the name and detail the app shows. */
export function recordToMatch(r: OpenFdaRecord): MedicineMatch | null {
  const name = tidyCase(r.brand_name || r.generic_name || "");
  if (!name) return null;
  const ingredients = (r.active_ingredients ?? [])
    .filter((i) => i.name)
    .slice(0, 3)
    .map((i) => `${tidyCase(i.name!)}${i.strength ? ` ${tidyStrength(i.strength)}` : ""}`);
  const form = r.dosage_form ? r.dosage_form.split(",")[0]!.trim().toLowerCase() : "";
  const detail = [ingredients.join(", "), form].filter(Boolean).join(", ");
  return {
    found: true,
    source: "barcode",
    name: name.slice(0, 80),
    ...(detail ? { detail: detail.slice(0, 120) } : {}),
    ...(r.product_ndc ? { ndc: r.product_ndc } : {}),
  };
}

export async function lookupMedicineBarcode(
  code: string,
  deps: { fetch: (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>; apiKey?: string },
): Promise<MedicineMatch | null> {
  const search = openFdaQuery(code);
  if (!search) return null;
  const key = deps.apiKey ? `&api_key=${encodeURIComponent(deps.apiKey)}` : "";
  const url = `https://api.fda.gov/drug/ndc.json?search=${encodeURI(search)}&limit=1${key}`;
  const res = await deps.fetch(url);
  if (res.status === 404) return null; // openFDA's "no matches"
  if (!res.ok) throw new Error(`openFDA ${res.status}`);
  const body = (await res.json()) as { results?: OpenFdaRecord[] };
  const first = body.results?.[0];
  return first ? recordToMatch(first) : null;
}

/** The prompt for a label photo. Identification only: no dosing, ever. */
export const LABEL_PROMPT = `Read this medicine label (a pharmacy bottle, box or bottle of over the counter medicine).
Respond ONLY with a JSON object, no markdown:
{"name": "the medicine's name as printed (brand if shown, else the drug name)", "detail": "active ingredient(s) with strength and form, for example Prednisolone 15 mg/5 mL, solution"}
If you cannot read a medicine name, respond exactly {"known": false}.
Never include directions, how much to take, patient names, doctor names, pharmacy names, prescription numbers or addresses.
Never use dashes between words or clauses; use a comma instead.`;

/** The model's reply → a match, or null when it couldn't read the label. */
export function parseLabelReply(text: string): MedicineMatch | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j: { name?: unknown; detail?: unknown; known?: unknown };
  try {
    j = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (j.known === false || typeof j.name !== "string") return null;
  const clean = (s: string) => s.replace(/\s+[–—-]\s+/g, ", ").replace(/[—–]/g, ", ").trim();
  const name = clean(j.name).slice(0, 80);
  if (!name) return null;
  const detail = typeof j.detail === "string" ? clean(j.detail).slice(0, 120) : "";
  return { found: true, source: "label", name, ...(detail ? { detail } : {}) };
}
