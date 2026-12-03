import { describe, expect, it } from "vitest";
import {
  lookupMedicineBarcode,
  ndcDigitsFromBarcode,
  ndcVariants,
  normalizeMedicineBarcode,
  openFdaQuery,
  parseLabelReply,
  recordToMatch,
  tidyCase,
  tidyStrength,
} from "./medicine-lookup";

describe("barcode → NDC", () => {
  it("pulls the 10 NDC digits out of a drug UPC-A, with or without leading zeros", () => {
    expect(ndcDigitsFromBarcode("350580170016")).toBe("5058017001");
    expect(ndcDigitsFromBarcode("0350580170016")).toBe("5058017001");
    expect(ndcDigitsFromBarcode("00350580170016")).toBe("5058017001");
  });

  it("isn't fooled by a food barcode", () => {
    expect(ndcDigitsFromBarcode("016000275287")).toBeNull();
  });

  it("tries every hyphenation, since a barcode doesn't carry them", () => {
    expect(ndcVariants("5058017001").packages).toEqual(["5058-0170-01", "50580-170-01", "50580-1700-1"]);
    expect(ndcVariants("00045049660").packages).toContain("0045-0496-60");
  });

  it("builds an OR query over the UPC and the package NDCs", () => {
    const q = openFdaQuery("350580170016")!;
    expect(q).toContain('openfda.upc:"350580170016"');
    expect(q).toContain('packaging.package_ndc:"50580-170-01"');
    expect(q.split("+")).toHaveLength(5);
  });

  it("rejects things that aren't barcodes", () => {
    expect(normalizeMedicineBarcode("abc")).toBeNull();
    expect(normalizeMedicineBarcode("0000000000")).toBeNull();
    expect(normalizeMedicineBarcode("3 50580 17001 6")).toBe("350580170016");
  });
});

describe("openFDA record → what the app shows", () => {
  it("tidies case, strength and form", () => {
    expect(tidyCase("ACETAMINOPHEN")).toBe("Acetaminophen");
    expect(tidyCase("Children's Tylenol")).toBe("Children's Tylenol");
    expect(tidyStrength("160 mg/5mL")).toBe("160 mg/5 mL");
    expect(tidyStrength("200 mg/1")).toBe("200 mg");
    expect(
      recordToMatch({
        brand_name: "Children's Tylenol",
        dosage_form: "SUSPENSION",
        product_ndc: "50580-170",
        active_ingredients: [{ name: "ACETAMINOPHEN", strength: "160 mg/5mL" }],
      }),
    ).toEqual({
      found: true,
      source: "barcode",
      name: "Children's Tylenol",
      detail: "Acetaminophen 160 mg/5 mL, suspension",
      ndc: "50580-170",
    });
  });

  it("falls back to the generic name, and returns nothing without any name", () => {
    expect(recordToMatch({ generic_name: "IBUPROFEN", dosage_form: "TABLET, COATED" })?.detail).toBe("tablet");
    expect(recordToMatch({ generic_name: "IBUPROFEN" })?.name).toBe("Ibuprofen");
    expect(recordToMatch({})).toBeNull();
  });
});

describe("lookupMedicineBarcode", () => {
  const ok = (body: unknown) => async () => ({ ok: true, status: 200, json: async () => body });

  it("returns the first match", async () => {
    let asked = "";
    const match = await lookupMedicineBarcode("350580170016", {
      fetch: async (url) => {
        asked = url;
        return ok({ results: [{ brand_name: "Motrin", active_ingredients: [{ name: "IBUPROFEN", strength: "100 mg/5mL" }] }] })();
      },
      apiKey: "k",
    });
    expect(match?.name).toBe("Motrin");
    expect(asked).toContain("https://api.fda.gov/drug/ndc.json?search=");
    expect(asked).toContain("&api_key=k");
    expect(asked).not.toContain(" ");
  });

  it("is null on openFDA's 404 and throws on an outage", async () => {
    expect(await lookupMedicineBarcode("350580170016", { fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }) })).toBeNull();
    await expect(
      lookupMedicineBarcode("350580170016", { fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }) }),
    ).rejects.toThrow(/500/);
  });
});

describe("parseLabelReply", () => {
  it("reads the name and detail, without dashes", () => {
    expect(parseLabelReply('{"name":"Prednisolone","detail":"Prednisolone 15 mg/5 mL — solution"}')).toEqual({
      found: true,
      source: "label",
      name: "Prednisolone",
      detail: "Prednisolone 15 mg/5 mL, solution",
    });
  });

  it("is null when the label couldn't be read or the reply is junk", () => {
    expect(parseLabelReply('{"known": false}')).toBeNull();
    expect(parseLabelReply("sorry")).toBeNull();
    expect(parseLabelReply('{"name":"  "}')).toBeNull();
  });
});
