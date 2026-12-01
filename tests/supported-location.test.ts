import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import { i18nMiddleware } from "../src/i18n/index.js";
import { badRequest, toErrorCode } from "../src/lib/errors.js";
import { errorHandler } from "../src/middleware/error.js";

process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/khidma_test";
process.env.JWT_SECRET ??= "test-jwt-secret-key-1234567890";

const {
  SUPPORTED_CITY_ID,
  SUPPORTED_CITY_NAME_AR,
  SUPPORTED_GOVERNORATE_ID,
  SUPPORTED_GOVERNORATE_NAME_AR,
  assertSupportedCity,
  isSupportedLocationRow,
} = await import("../src/lib/supported-location.js");
const { pool } = await import("../src/db/client.js");

interface LocationDatasetItem {
  id: number;
  nameAr: string;
  cities: Array<{ id: number; nameAr: string }>;
}

void describe("supported location constants", () => {
  void it("matches Nabaroh (155) in Dakahlia (4) inside egypt-locations.json", () => {
    const locations = JSON.parse(
      fs.readFileSync(path.resolve("src/data/egypt-locations.json"), "utf8"),
    ) as LocationDatasetItem[];
    const gov = locations.find((g) => g.id === SUPPORTED_GOVERNORATE_ID);
    assert.ok(gov);
    assert.equal(gov.nameAr, SUPPORTED_GOVERNORATE_NAME_AR);

    const city = gov.cities.find((c) => c.id === SUPPORTED_CITY_ID);
    assert.ok(city);
    assert.equal(city.nameAr, SUPPORTED_CITY_NAME_AR);
  });

  void it("accepts only Nabaroh in Dakahlia via isSupportedLocationRow", () => {
    assert.equal(
      isSupportedLocationRow({
        id: SUPPORTED_CITY_ID,
        nameAr: SUPPORTED_CITY_NAME_AR,
        governorateId: SUPPORTED_GOVERNORATE_ID,
        governorateNameAr: SUPPORTED_GOVERNORATE_NAME_AR,
      }),
      true,
    );
    assert.equal(
      isSupportedLocationRow({
        id: 137,
        nameAr: "المنصورة",
        governorateId: SUPPORTED_GOVERNORATE_ID,
        governorateNameAr: SUPPORTED_GOVERNORATE_NAME_AR,
      }),
      false,
    );
    assert.equal(
      isSupportedLocationRow({
        id: 1,
        nameAr: "15 مايو",
        governorateId: 1,
        governorateNameAr: "القاهرة",
      }),
      false,
    );
  });

  void it("skips validation when cityId is undefined or null", async () => {
    await assertSupportedCity(undefined);
    await assertSupportedCity(null);
  });
});

void describe("cityOutOfSupport error envelope", () => {
  let baseUrl = "";
  let close: () => Promise<void>;

  before(async () => {
    const app = express();
    app.use(i18nMiddleware);
    app.get("/unsupported-city", () => {
      throw badRequest("errors.cityOutOfSupport");
    });
    app.use(errorHandler);

    await new Promise<void>((resolve) => {
      const server = app.listen(0, () => {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Expected TCP server address");
        baseUrl = `http://127.0.0.1:${address.port}`;
        close = () => new Promise<void>((done, fail) => server.close((err) => (err ? fail(err) : done())));
        resolve();
      });
    });
  });

  after(async () => {
    await close();
    await pool.end();
  });

  void it("maps errors.cityOutOfSupport to CITY_OUT_OF_SUPPORT with exact Arabic message", async () => {
    assert.equal(toErrorCode("errors.cityOutOfSupport"), "CITY_OUT_OF_SUPPORT");

    const res = await fetch(`${baseUrl}/unsupported-city`);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), {
      success: false,
      message: "مدينتك خارج الدعم حاليا.",
      error: {
        code: "CITY_OUT_OF_SUPPORT",
        message: "مدينتك خارج الدعم حاليا.",
      },
    });
  });
});
