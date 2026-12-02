import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import { i18nMiddleware } from "@/i18n/index.js";
import { getNabarohBoundary, isPointInNabaroh } from "@/lib/location-boundary.js";
import type { ApiErrorEnvelope, ApiSuccessEnvelope } from "@/lib/response.js";
import { errorHandler } from "@/middleware/error.js";

process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/khidma_test";
process.env.JWT_SECRET ??= "test-jwt-secret-key-1234567890";

const { createLocationsRouter } = await import("@/modules/locations/locations.routes.js");
const { pool } = await import("@/db/client.js");

const nabarohCity = {
  id: 155,
  governorateId: 4,
  nameAr: "نبروه",
  nameEn: "Nabaroh",
  governorateNameAr: "الدقهلية",
  governorateNameEn: "Dakahlia",
};

void describe("Nabaroh GeoJSON boundary", () => {
  void it("loads a valid closed Polygon feature for Markaz Nabaroh", () => {
    const raw = JSON.parse(
      fs.readFileSync(path.resolve("src/data/nabaroh-boundary.geojson"), "utf8"),
    ) as {
      type: string;
      properties: Record<string, string>;
      geometry: { type: string; coordinates: number[][][] };
    };

    assert.equal(raw.type, "Feature");
    assert.equal(raw.properties.shapeName, "Nebro");
    assert.equal(raw.properties.shapeID, "37247803B57477737935705");
    assert.equal(raw.geometry.type, "Polygon");

    const ring = raw.geometry.coordinates[0];
    assert.ok(ring && ring.length > 4);
    assert.deepEqual(ring[0], ring[ring.length - 1]);

    const loaded = getNabarohBoundary();
    assert.equal(loaded.geometry.type, "Polygon");
  });

  void it("returns true for locations inside Markaz Nabaroh", () => {
    assert.equal(isPointInNabaroh(31.0949754, 31.3035054), true); // Nabaroh center
    assert.equal(isPointInNabaroh(31.116, 31.273), true); // Bahut
    assert.equal(isPointInNabaroh(31.076, 31.289), true); // Dirin
    assert.equal(isPointInNabaroh(31.132, 31.239), true); // Tira
  });

  void it("returns false for neighboring areas, swapped coordinates, and invalid numbers", () => {
    assert.equal(isPointInNabaroh(31.048, 31.377), false); // Talkha
    assert.equal(isPointInNabaroh(31.209, 31.358), false); // Bilqas
    assert.equal(isPointInNabaroh(31.0409, 31.3785), false); // Mansoura
    assert.equal(isPointInNabaroh(30.0444, 31.2357), false); // Cairo
    assert.equal(isPointInNabaroh(31.3035054, 31.0949754), false); // Swapped lat/lng
    assert.equal(isPointInNabaroh(0, 0), false);
    assert.equal(isPointInNabaroh(Number.NaN, 31.3035054), false);
    assert.equal(isPointInNabaroh(31.0949754, Number.POSITIVE_INFINITY), false);
  });
});

void describe("POST /api/locations/check", () => {
  let baseUrl = "";
  let close: () => Promise<void>;
  let cityAvailable = true;

  before(async () => {
    const testApp = express();
    testApp.use(i18nMiddleware);
    testApp.use(express.json({ limit: "100kb" }));
    testApp.use(
      "/api",
      createLocationsRouter(() => Promise.resolve(cityAvailable ? nabarohCity : undefined)),
    );
    testApp.use(errorHandler);

    await new Promise<void>((resolve) => {
      const server = testApp.listen(0, () => {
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

  void it("returns supported: true and Nabaroh city when inside boundary", async () => {
    cityAvailable = true;
    const res = await fetch(`${baseUrl}/api/locations/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lat: 31.0949754, lng: 31.3035054 }),
    });

    assert.equal(res.status, 200);
    const body = (await res.json()) as ApiSuccessEnvelope<{ supported: boolean; city: typeof nabarohCity | null }>;
    assert.deepEqual(body, {
      success: true,
      message: "موقعك داخل نطاق الخدمة.",
      data: {
        supported: true,
        city: nabarohCity,
      },
    });
  });

  void it("returns supported: false and Arabic out-of-support message when outside boundary", async () => {
    const res = await fetch(`${baseUrl}/api/locations/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lat: 31.0409, lng: 31.3785 }),
    });

    assert.equal(res.status, 200);
    const body = (await res.json()) as ApiSuccessEnvelope<{ supported: boolean; city: null }>;
    assert.deepEqual(body, {
      success: true,
      message: "الخدمة غير متاحة في منطقتك حاليا.",
      data: {
        supported: false,
        city: null,
      },
    });
  });

  void it("returns 400 VALIDATION_ERROR for out-of-range or invalid coordinates", async () => {
    for (const payload of [
      {},
      { lat: 95, lng: 31.3 },
      { lat: 31.1, lng: 200 },
      { lat: "31.1", lng: "31.3" },
    ]) {
      const res = await fetch(`${baseUrl}/api/locations/check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 400);
      const body = (await res.json()) as ApiErrorEnvelope;
      assert.equal(body.success, false);
      assert.equal(body.error.code, "VALIDATION_ERROR");
      assert.ok(body.error.fields && Object.keys(body.error.fields).length > 0);
    }
  });

  void it("returns 404 CITY_NOT_FOUND when supported city row is missing from database", async () => {
    cityAvailable = false;
    const res = await fetch(`${baseUrl}/api/locations/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lat: 31.0949754, lng: 31.3035054 }),
    });
    assert.equal(res.status, 404);
    const body = (await res.json()) as ApiErrorEnvelope;
    assert.equal(body.error.code, "CITY_NOT_FOUND");
  });
});
