import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import { z } from "zod";
import { i18nMiddleware } from "../src/i18n/index.js";
import { HttpError, conflict, notFound, toErrorCode } from "../src/lib/errors.js";
import { sendCreated, sendMessage, sendPaginated, sendSuccess } from "../src/lib/response.js";
import { parse } from "../src/lib/validate.js";
import { errorHandler } from "../src/middleware/error.js";

process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/khidma_test";
process.env.JWT_SECRET ??= "test-jwt-secret-key-1234567890";

async function startTestServer(instance: express.Express) {
  return await new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve) => {
    const server = instance.listen(0, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Expected TCP server address");
      }
      resolve({
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: () => new Promise<void>((done, fail) => server.close((err) => (err ? fail(err) : done()))),
      });
    });
  });
}

void describe("Arabic-only configuration", () => {
  void it("removes English locale directory and provides non-empty Arabic translations", () => {
    assert.equal(fs.existsSync(path.resolve("locales/en")), false);
    const ar = JSON.parse(fs.readFileSync(path.resolve("locales/ar/translation.json"), "utf8")) as {
      errors: Record<string, string>;
      messages: Record<string, string>;
    };
    assert.ok(Object.keys(ar.errors).length > 0);
    assert.ok(Object.keys(ar.messages).length > 0);
    for (const value of [...Object.values(ar.errors), ...Object.values(ar.messages)]) {
      assert.match(value, /[\u0600-\u06FF]/);
    }
  });

  void it("builds Arabic OTP emails with RFC 2047 UTF-8 encoded headers", async () => {
    const { buildMessage } = await import("../src/lib/mailer.js");
    const raw = buildMessage("noreply@khidma.test", "user@example.com", "123456", "register");
    assert.match(raw, /^From: =\?UTF-8\?B\?.*\?= <noreply@khidma\.test>/m);
    assert.match(raw, /^Subject: =\?UTF-8\?B\?.*\?=/m);
    assert.ok(raw.includes("رمز التحقق الخاص بك في خدمة هو: 123456"));
  });
});

void describe("error codes", () => {
  void it("maps translation error keys to UPPER_SNAKE_CASE codes", () => {
    assert.equal(toErrorCode("errors.emailTaken"), "EMAIL_TAKEN");
    assert.equal(toErrorCode("errors.validation"), "VALIDATION_ERROR");
    assert.equal(toErrorCode("errors.internal"), "INTERNAL_ERROR");
    assert.equal(toErrorCode("errors.maintenance"), "MAINTENANCE_MODE");
    assert.equal(toErrorCode("errors.tooManyRequests"), "TOO_MANY_REQUESTS");
    assert.equal(new HttpError(429, "errors.badRequest", "CUSTOM_CODE").code, "CUSTOM_CODE");
  });
});

void describe("HTTP envelope contract", () => {
  let baseUrl = "";
  let close: () => Promise<void>;

  before(async () => {
    const testApp = express();
    testApp.use(i18nMiddleware);
    testApp.use(express.json({ limit: "64b" }));

    testApp.get("/items", (req, res) => {
      sendSuccess(res, [{ id: 1 }], { message: req.t("messages.success") });
    });

    testApp.get("/paginated", (req, res) => {
      const total = Number(req.query.total ?? 45);
      sendPaginated(res, total === 0 ? [] : [{ id: 1 }], { page: 1, limit: 20, total }, req.t("messages.success"));
    });

    testApp.post("/items", (req, res) => {
      const body = parse(z.object({ email: z.email() }), req.body);
      if (body.email === "taken@example.com") {
        throw conflict("errors.emailTaken");
      }
      sendCreated(res, { email: body.email }, req.t("messages.registered"));
    });

    testApp.delete("/items/:id", (req, res) => {
      sendMessage(res, req.t("messages.categoryDeleted"));
    });

    testApp.get("/rate-limit", () => {
      throw new HttpError(429, "errors.tooManyRequests");
    });

    testApp.get("/boom", () => {
      throw new Error("unexpected failure");
    });

    testApp.use((_req, _res, next) => {
      next(notFound());
    });
    testApp.use(errorHandler);

    const started = await startTestServer(testApp);
    baseUrl = started.baseUrl;
    close = started.close;
  });

  after(async () => {
    await close();
  });

  void it("always responds in Arabic even when Accept-Language: en is sent", async () => {
    const res = await fetch(`${baseUrl}/items`, { headers: { "Accept-Language": "en" } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      success: true,
      message: "تمت العملية بنجاح.",
      data: [{ id: 1 }],
    });
  });

  void it("wraps paginated lists with meta total and totalPages", async () => {
    const res = await fetch(`${baseUrl}/paginated?total=45`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      success: true,
      message: "تمت العملية بنجاح.",
      data: [{ id: 1 }],
      meta: { page: 1, limit: 20, total: 45, totalPages: 3 },
    });

    const emptyRes = await fetch(`${baseUrl}/paginated?total=0`);
    assert.equal(emptyRes.status, 200);
    assert.deepEqual(await emptyRes.json(), {
      success: true,
      message: "تمت العملية بنجاح.",
      data: [],
      meta: { page: 1, limit: 20, total: 0, totalPages: 0 },
    });
  });

  void it("returns 201 and message on created mutations", async () => {
    const res = await fetch(`${baseUrl}/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "new@example.com" }),
    });
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), {
      success: true,
      message: "تم إنشاء حسابك بنجاح.",
      data: { email: "new@example.com" },
    });
  });

  void it("returns data: null and Arabic message on message-only mutations", async () => {
    const res = await fetch(`${baseUrl}/items/1`, { method: "DELETE" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      success: true,
      message: "تم حذف القسم بنجاح.",
      data: null,
    });
  });

  void it("returns Arabic message at both top-level and inside error for HttpError", async () => {
    const res = await fetch(`${baseUrl}/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept-Language": "en" },
      body: JSON.stringify({ email: "taken@example.com" }),
    });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), {
      success: false,
      message: "هذا الإيميل مسجل بالفعل.",
      error: {
        code: "EMAIL_TAKEN",
        message: "هذا الإيميل مسجل بالفعل.",
      },
    });
  });

  void it("returns VALIDATION_ERROR with Arabic Zod field errors", async () => {
    const res = await fetch(`${baseUrl}/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept-Language": "en" },
      body: JSON.stringify({ email: "bad" }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as {
      success: boolean;
      message: string;
      error: { code: string; message: string; fields?: Record<string, string[]> };
    };
    assert.equal(body.success, false);
    assert.equal(body.message, "بعض الحقول غير صحيحة.");
    assert.equal(body.error.code, "VALIDATION_ERROR");
    assert.equal(body.error.message, "بعض الحقول غير صحيحة.");
    assert.ok(Array.isArray(body.error.fields?.email));
    assert.match(body.error.fields.email[0] ?? "", /[\u0600-\u06FF]/);
  });

  void it("handles 429, 404, invalid JSON, payload too large, and 500 with unified Arabic envelope", async () => {
    const rateRes = await fetch(`${baseUrl}/rate-limit`, { headers: { "Accept-Language": "en" } });
    assert.equal(rateRes.status, 429);
    assert.deepEqual(await rateRes.json(), {
      success: false,
      message: "طلبات كثيرة. حاول لاحقًا.",
      error: { code: "TOO_MANY_REQUESTS", message: "طلبات كثيرة. حاول لاحقًا." },
    });

    const missingRes = await fetch(`${baseUrl}/unknown`, { headers: { "Accept-Language": "en" } });
    assert.equal(missingRes.status, 404);
    assert.deepEqual(await missingRes.json(), {
      success: false,
      message: "غير موجود.",
      error: { code: "NOT_FOUND", message: "غير موجود." },
    });

    const badJsonRes = await fetch(`${baseUrl}/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept-Language": "en" },
      body: "{bad",
    });
    assert.equal(badJsonRes.status, 400);
    assert.deepEqual(await badJsonRes.json(), {
      success: false,
      message: "طلب غير صالح.",
      error: { code: "INVALID_JSON", message: "طلب غير صالح." },
    });

    const largeRes = await fetch(`${baseUrl}/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept-Language": "en" },
      body: JSON.stringify({ email: `${"a".repeat(80)}@example.com` }),
    });
    assert.equal(largeRes.status, 413);
    assert.deepEqual(await largeRes.json(), {
      success: false,
      message: "طلب غير صالح.",
      error: { code: "PAYLOAD_TOO_LARGE", message: "طلب غير صالح." },
    });

    const origError = console.error;
    console.error = () => {};
    try {
      const boomRes = await fetch(`${baseUrl}/boom`, { headers: { "Accept-Language": "en" } });
      assert.equal(boomRes.status, 500);
      assert.deepEqual(await boomRes.json(), {
        success: false,
        message: "حدث خطأ ما.",
        error: { code: "INTERNAL_ERROR", message: "حدث خطأ ما." },
      });
    } finally {
      console.error = origError;
    }
  });
});

void describe("real app /health and body parser envelope", () => {
  void it("returns unified Arabic envelope on GET /health and invalid JSON", async () => {
    const [{ app }, { pool }] = await Promise.all([import("../src/app.js"), import("../src/db/client.js")]);
    const started = await startTestServer(app);
    try {
      const res = await fetch(`${started.baseUrl}/health`, { headers: { "Accept-Language": "en" } });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        success: true,
        message: "تمت العملية بنجاح.",
        data: { ok: true },
      });

      const badJsonRes = await fetch(`${started.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept-Language": "en" },
        body: "{bad",
      });
      assert.equal(badJsonRes.status, 400);
      assert.deepEqual(await badJsonRes.json(), {
        success: false,
        message: "طلب غير صالح.",
        error: { code: "INVALID_JSON", message: "طلب غير صالح." },
      });
    } finally {
      await started.close();
      await pool.end();
    }
  });
});
