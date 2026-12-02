import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import express from "express";
import { z } from "zod";
import { i18nMiddleware } from "@/i18n/index.js";
import { notFound } from "@/lib/errors.js";
import { sendMessage } from "@/lib/response.js";
import {
  normalizeEgyptPhone,
  optionalBirthDateSchema,
  optionalEmailSchema,
  parse,
  passwordSchema,
  phoneLookupCandidates,
  phoneSchema,
} from "@/lib/validate.js";
import { errorHandler } from "@/middleware/error.js";
import { createRateLimiter } from "@/middleware/rate-limit.js";

process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/khidma_test";
process.env.JWT_SECRET ??= "test-jwt-secret-key-1234567890";

const { authRouter } = await import("@/modules/auth/auth.routes.js");
const { adminRouter } = await import("@/modules/admin/admin.routes.js");
const { pool } = await import("@/db/client.js");

void describe("Egyptian phone normalization and validation", () => {
  void it("normalizes local, international, spaced, and Arabic-Indic Egyptian mobile numbers to +201XXXXXXXXX", () => {
    assert.equal(normalizeEgyptPhone("01012345678"), "+201012345678");
    assert.equal(normalizeEgyptPhone("+201112345678"), "+201112345678");
    assert.equal(normalizeEgyptPhone("201212345678"), "+201212345678");
    assert.equal(normalizeEgyptPhone("00201512345678"), "+201512345678");
    assert.equal(normalizeEgyptPhone("010 1234-5678"), "+201012345678");
    assert.equal(normalizeEgyptPhone("٠١٠١٢٣٤٥٦٧٨"), "+201012345678");
  });

  void it("rejects invalid operator prefixes, wrong lengths, and non-Egyptian numbers", () => {
    assert.equal(normalizeEgyptPhone("01912345678"), null);
    assert.equal(normalizeEgyptPhone("0101234567"), null);
    assert.equal(normalizeEgyptPhone("010123456789"), null);
    assert.equal(normalizeEgyptPhone("1012345678"), null);
    assert.equal(normalizeEgyptPhone("+2001012345678"), null);
    assert.equal(normalizeEgyptPhone("+966501234567"), null);
    assert.equal(normalizeEgyptPhone("abc"), null);
  });

  void it("transforms valid input via phoneSchema and rejects invalid input with Arabic error", () => {
    const schema = z.object({ phone: phoneSchema });
    assert.deepEqual(parse(schema, { phone: "01012345678" }), { phone: "+201012345678" });
    assert.throws(() => parse(schema, { phone: "01900000000" }), (err: unknown) => {
      assert.ok(err && typeof err === "object" && "fields" in err);
      const fields = (err as { fields: Record<string, string[]> }).fields;
      assert.match(fields.phone?.[0] ?? "", /[\u0600-\u06FF]/);
      return true;
    });
  });

  void it("produces consistent lookup candidates for normalized and legacy phone strings", () => {
    assert.deepEqual(phoneLookupCandidates("+201012345678"), ["+201012345678", "01012345678", "201012345678"]);
    assert.deepEqual(phoneLookupCandidates("01012345678"), ["+201012345678", "01012345678", "201012345678"]);
  });
});

void describe("password and optional fields validation", () => {
  void it("accepts passwords of length 6..128 and rejects shorter ones", () => {
    const schema = z.object({ password: passwordSchema });
    assert.deepEqual(parse(schema, { password: "123456" }), { password: "123456" });
    assert.throws(() => parse(schema, { password: "12345" }));
  });

  void it("treats undefined, empty strings, and null as omitted for optional email and birthDate", () => {
    const schema = z.object({
      email: optionalEmailSchema,
      birthDate: optionalBirthDateSchema,
    });
    for (const input of [{}, { email: "", birthDate: "" }, { email: null, birthDate: null }]) {
      const parsed = parse(schema, input);
      assert.equal(parsed.email, undefined);
      assert.equal(parsed.birthDate, undefined);
    }
    assert.deepEqual(parse(schema, { email: " USER@Example.COM ", birthDate: "1995-05-10" }), {
      email: "user@example.com",
      birthDate: "1995-05-10",
    });
    assert.throws(() => parse(schema, { email: "not-an-email" }));
    assert.throws(() => parse(schema, { birthDate: "10-05-1995" }));
  });
});

void describe("rate limiting middleware", () => {
  let baseUrl = "";
  let close: () => Promise<void>;

  before(async () => {
    const app = express();
    app.use(i18nMiddleware);
    app.post("/limited", createRateLimiter({ windowMs: 60_000, max: 2 }), (req, res) => {
      sendMessage(res, req.t("messages.success"));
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
  });

  void it("allows requests within max and returns 429 TOO_MANY_REQUESTS when exceeded", async () => {
    const r1 = await fetch(`${baseUrl}/limited`, { method: "POST" });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get("ratelimit-remaining"), "1");

    const r2 = await fetch(`${baseUrl}/limited`, { method: "POST" });
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get("ratelimit-remaining"), "0");

    const r3 = await fetch(`${baseUrl}/limited`, { method: "POST" });
    assert.equal(r3.status, 429);
    assert.ok(r3.headers.get("retry-after"));
    const body = (await r3.json()) as { success: boolean; error: { code: string; message: string } };
    assert.equal(body.success, false);
    assert.equal(body.error.code, "TOO_MANY_REQUESTS");
    assert.match(body.error.message, /[\u0600-\u06FF]/);
  });
});

void describe("auth and admin route contracts", () => {
  let baseUrl = "";
  let close: () => Promise<void>;

  before(async () => {
    const app = express();
    app.use(i18nMiddleware);
    app.use(express.json());
    app.use("/api/auth", authRouter);
    app.use("/api/admin", adminRouter);
    app.use((_req, _res, next) => next(notFound()));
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

  void it("removes /register/request-otp and /register/verify-otp routes", async () => {
    const reqOtp = await fetch(`${baseUrl}/api/auth/register/request-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "user@example.com" }),
    });
    assert.equal(reqOtp.status, 404);

    const verOtp = await fetch(`${baseUrl}/api/auth/register/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", otp: "123456" }),
    });
    assert.equal(verOtp.status, 404);
  });

  void it("requires phone key instead of identifier for user login and validates Egyptian phone", async () => {
    const withOldKey = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: "01012345678", password: "123456" }),
    });
    assert.equal(withOldKey.status, 400);
    const oldKeyBody = (await withOldKey.json()) as { error: { code: string; fields?: Record<string, string[]> } };
    assert.equal(oldKeyBody.error.code, "VALIDATION_ERROR");
    assert.ok(oldKeyBody.error.fields?.phone);

    const withBadPhone = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "12345", password: "123456" }),
    });
    assert.equal(withBadPhone.status, 400);
    const badPhoneBody = (await withBadPhone.json()) as { error: { fields?: Record<string, string[]> } };
    assert.ok(badPhoneBody.error.fields?.phone);
  });

  void it("validates provider register payload without requiring email, birthDate, cityId, or OTP", async () => {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        role: "provider",
        name: "محمد",
        phone: "01900000000",
        password: "12345",
        categoryId: 1,
      }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: { fields?: Record<string, string[]> } };
    assert.ok(body.error.fields?.phone);
    assert.ok(body.error.fields?.password);
    assert.equal(body.error.fields?.email, undefined);
    assert.equal(body.error.fields?.birthDate, undefined);
    assert.equal(body.error.fields?.cityId, undefined);
    assert.equal(body.error.fields?.verificationToken, undefined);
  });

  void it("exposes public admin login validation and protects admin reset-password", async () => {
    const badAdminLogin = await fetch(`${baseUrl}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "not-an-email", password: "" }),
    });
    assert.equal(badAdminLogin.status, 400);
    const loginErr = (await badAdminLogin.json()) as { error: { fields?: Record<string, string[]> } };
    assert.ok(loginErr.error.fields?.email);
    assert.ok(loginErr.error.fields?.password);

    const unauthReset = await fetch(`${baseUrl}/api/admin/users/1/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newPassword: "123456" }),
    });
    assert.equal(unauthReset.status, 401);
  });
});
