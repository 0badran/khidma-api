import { Router } from "express";
import { and, asc, eq, or, type AnyColumn } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client.js";
import { cities, governorates } from "@/db/schema.js";
import { badRequest, notFound } from "@/lib/errors.js";
import { sendSuccess } from "@/lib/response.js";
import { containsFolded } from "@/lib/search.js";
import { isPointInNabaroh } from "@/lib/location-boundary.js";
import { SUPPORTED_CITY_ID, SUPPORTED_GOVERNORATE_ID } from "@/lib/supported-location.js";
import { parse } from "@/lib/validate.js";

export interface SupportedCitySummary {
  id: number;
  governorateId: number;
  nameAr: string;
  nameEn: string;
  governorateNameAr: string;
  governorateNameEn: string;
}

const searchQuery = z.object({ q: z.string().trim().min(1).optional() });

// Matches the Arabic or English name.
const nameMatch = (nameAr: AnyColumn, nameEn: AnyColumn, q: string) =>
  or(containsFolded(nameAr, q), containsFolded(nameEn, q));

const cityColumns = {
  id: cities.id,
  governorateId: cities.governorateId,
  nameAr: cities.nameAr,
  nameEn: cities.nameEn,
};

async function defaultLoadSupportedCity(): Promise<SupportedCitySummary | undefined> {
  const [city] = await db
    .select({
      ...cityColumns,
      governorateNameAr: governorates.nameAr,
      governorateNameEn: governorates.nameEn,
    })
    .from(cities)
    .innerJoin(governorates, eq(governorates.id, cities.governorateId))
    .where(and(eq(cities.id, SUPPORTED_CITY_ID), eq(cities.governorateId, SUPPORTED_GOVERNORATE_ID)));
  return city;
}

const checkLocationBody = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export function createLocationsRouter(
  loadSupportedCity: () => Promise<SupportedCitySummary | undefined> = defaultLoadSupportedCity,
): Router {
  const router = Router();

// Currently restricted to Dakahlia governorate only. Optional ?q= filters by name.
router.get("/governorates", async (req, res) => {
  const { q } = parse(searchQuery, req.query);
  const rows = await db
    .select()
    .from(governorates)
    .where(
      and(
        eq(governorates.id, SUPPORTED_GOVERNORATE_ID),
        q ? nameMatch(governorates.nameAr, governorates.nameEn, q) : undefined,
      ),
    )
    .orderBy(asc(governorates.id));
  sendSuccess(res, rows, { message: req.t("messages.success") });
});

// Cities across all governorates, currently restricted to Nabaroh (Dakahlia).
// Optional ?q= filters by name, ?id= returns one city, ?governorateId= narrows to one governorate, ?limit= caps the rows (default 50, max 100).
const citiesQuery = z.object({
  q: z.string().trim().min(1).optional(),
  id: z.coerce.number().int().positive().optional(),
  governorateId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

router.get("/cities", async (req, res) => {
  const { q, id, governorateId, limit } = parse(citiesQuery, req.query);
  const rows = await db
    .select({
      ...cityColumns,
      governorateNameAr: governorates.nameAr,
      governorateNameEn: governorates.nameEn,
    })
    .from(cities)
    .innerJoin(governorates, eq(governorates.id, cities.governorateId))
    .where(
      and(
        eq(cities.id, SUPPORTED_CITY_ID),
        eq(cities.governorateId, SUPPORTED_GOVERNORATE_ID),
        id ? eq(cities.id, id) : undefined,
        governorateId ? eq(cities.governorateId, governorateId) : undefined,
        q ? nameMatch(cities.nameAr, cities.nameEn, q) : undefined,
      ),
    )
    .orderBy(asc(cities.governorateId), asc(cities.id))
    .limit(limit);
  sendSuccess(res, rows, { message: req.t("messages.success") });
});

// Cities of one governorate, currently restricted to Nabaroh (Dakahlia). Optional ?q= filters by name.
router.get("/governorates/:id/cities", async (req, res) => {
  const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
  const { q } = parse(searchQuery, req.query);
  const [gov] = await db.select().from(governorates).where(eq(governorates.id, id));
  if (!gov) throw notFound();
  if (gov.id !== SUPPORTED_GOVERNORATE_ID) throw badRequest("errors.cityOutOfSupport");
  const rows = await db
    .select(cityColumns)
    .from(cities)
    .where(
      and(
        eq(cities.governorateId, id),
        eq(cities.id, SUPPORTED_CITY_ID),
        q ? nameMatch(cities.nameAr, cities.nameEn, q) : undefined,
      ),
    )
    .orderBy(asc(cities.id));
  sendSuccess(res, { governorate: gov, cities: rows }, { message: req.t("messages.success") });
});

// Checks whether a GPS coordinate falls inside Markaz Nabaroh (GeoJSON polygon boundary).
router.post("/locations/check", async (req, res) => {
  const { lat, lng } = parse(checkLocationBody, req.body);
  if (!isPointInNabaroh(lat, lng)) {
    sendSuccess(
      res,
      { supported: false, city: null },
      { message: req.t("messages.locationOutOfSupport") },
    );
    return;
  }

  const city = await loadSupportedCity();
  if (!city) throw notFound("errors.cityNotFound");

  sendSuccess(
    res,
    { supported: true, city },
    { message: req.t("messages.locationSupported") },
  );
});

  return router;
}

export const locationsRouter = createLocationsRouter();
