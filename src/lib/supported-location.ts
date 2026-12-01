import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { cities, governorates } from "../db/schema.js";
import { badRequest } from "./errors.js";

export const SUPPORTED_GOVERNORATE_ID = 4;
export const SUPPORTED_GOVERNORATE_NAME_AR = "الدقهلية";
export const SUPPORTED_CITY_ID = 155;
export const SUPPORTED_CITY_NAME_AR = "نبروه";

export function isSupportedLocationRow(row: {
  id: number;
  nameAr: string;
  governorateId: number;
  governorateNameAr: string;
}): boolean {
  return (
    row.id === SUPPORTED_CITY_ID &&
    row.governorateId === SUPPORTED_GOVERNORATE_ID &&
    row.nameAr === SUPPORTED_CITY_NAME_AR &&
    row.governorateNameAr === SUPPORTED_GOVERNORATE_NAME_AR
  );
}

/** Ensures `cityId` (when provided) exists and belongs to Nabaroh, Dakahlia. */
export async function assertSupportedCity(cityId: number | null | undefined): Promise<void> {
  if (cityId === undefined || cityId === null) return;

  const [row] = await db
    .select({
      id: cities.id,
      nameAr: cities.nameAr,
      governorateId: cities.governorateId,
      governorateNameAr: governorates.nameAr,
    })
    .from(cities)
    .innerJoin(governorates, eq(governorates.id, cities.governorateId))
    .where(eq(cities.id, cityId));

  if (!row) throw badRequest("errors.cityNotFound");
  if (!isSupportedLocationRow(row)) throw badRequest("errors.cityOutOfSupport");
}
