import { Router } from "express";
import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client.js";
import { categories, cities, governorates, otpCodes, providers, users } from "@/db/schema.js";
import { HttpError, badRequest, conflict, unauthorized } from "@/lib/errors.js";
import { sendCreated, sendMessage, sendSuccess } from "@/lib/response.js";
import { sendOtpEmail } from "@/lib/mailer.js";
import { SUPPORTED_CITY_ID, assertSupportedCity } from "@/lib/supported-location.js";
import { generateOtp, hashOtp, hashPassword, verifyPassword } from "@/lib/security.js";
import { createSession, revokeByRefreshToken, revokeSession, revokeUserSessions, rotateSession } from "@/lib/sessions.js";
import {
  emailSchema,
  optionalBirthDateSchema,
  optionalEmailSchema,
  parse,
  passwordSchema,
  phoneLookupCandidates,
  phoneSchema,
} from "@/lib/validate.js";
import { loadAuth, requireAuth } from "@/middleware/auth.js";
import { isMaintenanceOn } from "@/middleware/maintenance.js";
import { createRateLimiter } from "@/middleware/rate-limit.js";

export const authRouter = Router();

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

const registerRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
});

const registerSchema = z.discriminatedUnion("role", [
  z.object({
    role: z.literal("customer"),
    name: z.string().trim().min(2).max(100),
    phone: phoneSchema,
    email: optionalEmailSchema,
    password: passwordSchema,
    birthDate: optionalBirthDateSchema,
    cityId: z.number().int().positive().optional(),
  }),
  z.object({
    role: z.literal("provider"),
    name: z.string().trim().min(2).max(100),
    phone: phoneSchema,
    email: optionalEmailSchema,
    password: passwordSchema,
    birthDate: optionalBirthDateSchema,
    categoryId: z.number().int().positive(),
    cityId: z.number().int().positive().default(SUPPORTED_CITY_ID),
    photoUrl: z.url().optional(),
    yearsOfExperience: z.number().int().min(0).max(60).optional(),
    bio: z.string().trim().max(1000).optional(),
  }),
]);

authRouter.post("/register", registerRateLimiter, async (req, res) => {
  const body = parse(registerSchema, req.body);

  const [phoneUser] = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.phone, phoneLookupCandidates(body.phone)));
  if (phoneUser) throw conflict("errors.phoneTaken");

  if (body.email !== undefined) {
    const [emailUser] = await db.select({ id: users.id }).from(users).where(eq(users.email, body.email));
    if (emailUser) throw conflict("errors.emailTaken");
  }

  if (body.role === "provider") {
    const [category] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, body.categoryId));
    if (!category) throw badRequest("errors.categoryNotFound");
  }
  await assertSupportedCity(body.cityId);

  const passwordHash = await hashPassword(body.password);
  let user: { id: number; role: "customer" | "provider" | "admin" };
  try {
    user = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(users)
        .values({
          role: body.role,
          name: body.name,
          phone: body.phone,
          email: body.email ?? null,
          passwordHash,
          birthDate: body.birthDate ?? null,
          cityId: body.role === "customer" ? body.cityId : undefined,
          lastLoginAt: new Date(),
        })
        .returning({ id: users.id, role: users.role });
      if (!created) throw new Error("user insert failed");
      if (body.role === "provider") {
        await tx.insert(providers).values({
          userId: created.id,
          categoryId: body.categoryId,
          cityId: body.cityId,
          photoUrl: body.photoUrl,
          yearsOfExperience: body.yearsOfExperience,
          bio: body.bio,
        });
      }
      return created;
    });
  } catch (err) {
    const constraint = getUniqueConstraint(err);
    if (constraint !== null) {
      if (constraint.includes("email")) throw conflict("errors.emailTaken");
      if (constraint.includes("phone")) throw conflict("errors.phoneTaken");
      throw conflict();
    }
    throw err;
  }

  sendCreated(res, { ...(await createSession(user.id, user.role)), user }, req.t("messages.registered"));
});

const loginSchema = z.object({
  phone: phoneSchema,
  password: z.string().min(1),
});

const adminEmailLoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1),
});

export async function loginAdminByEmail(
  rawBody: unknown,
  errorKey = "errors.adminInvalidCredentials",
): Promise<{
  token: string;
  refreshToken: string;
  expiresIn: number;
  user: { id: number; role: "customer" | "provider" | "admin"; name: string };
}> {
  const { email, password } = parse(adminEmailLoginSchema, rawBody);
  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.email, email), eq(users.role, "admin")));
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    throw unauthorized(errorKey, "INVALID_CREDENTIALS");
  }
  await db.update(users).set({ lastLoginAt: new Date(), hiddenAt: null }).where(eq(users.id, user.id));
  return {
    ...(await createSession(user.id, user.role)),
    user: { id: user.id, role: user.role, name: user.name },
  };
}

authRouter.post("/login", async (req, res) => {
  const rawBody = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : null;
  const usesAdminEmail =
    rawBody !== null &&
    !("phone" in rawBody) &&
    ("email" in rawBody || (typeof rawBody.identifier === "string" && rawBody.identifier.includes("@")));

  if (usesAdminEmail) {
    const session = await loginAdminByEmail(
      { email: rawBody.email ?? rawBody.identifier, password: rawBody.password },
      "errors.invalidCredentials",
    );
    sendSuccess(res, session, { message: req.t("messages.loggedIn") });
    return;
  }

  const { phone, password } = parse(loginSchema, req.body);
  const [user] = await db
    .select()
    .from(users)
    .where(inArray(users.phone, phoneLookupCandidates(phone)));
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    throw unauthorized("errors.invalidCredentials");
  }
  if (user.role !== "admin" && (await isMaintenanceOn())) {
    throw new HttpError(503, "errors.maintenance");
  }

  const restored = user.hiddenAt !== null;
  await db.update(users).set({ lastLoginAt: new Date(), hiddenAt: null }).where(eq(users.id, user.id));
  sendSuccess(
    res,
    {
      ...(await createSession(user.id, user.role)),
      user: { id: user.id, role: user.role, name: user.name },
    },
    { message: req.t(restored ? "messages.accountRestored" : "messages.loggedIn") },
  );
});

// Forgot password. The request answers the same way whether or not the email has an account.
authRouter.post("/forgot-password/request-otp", async (req, res) => {
  const { email } = parse(z.object({ email: emailSchema }), req.body);
  const message = req.t("messages.resetOtpSent");

  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (!user) {
    sendMessage(res, message);
    return;
  }
  const [last] = await db
    .select({ createdAt: otpCodes.createdAt })
    .from(otpCodes)
    .where(and(eq(otpCodes.email, email), eq(otpCodes.purpose, "reset_password")))
    .orderBy(desc(otpCodes.createdAt))
    .limit(1);
  if (last && Date.now() - last.createdAt.getTime() < OTP_RESEND_MS) {
    sendMessage(res, message);
    return;
  }

  const code = generateOtp();
  await db.insert(otpCodes).values({
    email,
    purpose: "reset_password",
    codeHash: hashOtp(email, code),
    expiresAt: new Date(Date.now() + OTP_TTL_MS),
  });
  await sendOtpEmail(email, code, "reset_password");
  sendMessage(res, message);
});

const resetSchema = z.object({
  email: emailSchema,
  otp: z.string().regex(/^\d{6}$/),
  newPassword: passwordSchema,
});

authRouter.post("/forgot-password/reset", async (req, res) => {
  const body = parse(resetSchema, req.body);
  const [otp] = await db
    .select()
    .from(otpCodes)
    .where(
      and(
        eq(otpCodes.email, body.email),
        eq(otpCodes.purpose, "reset_password"),
        isNull(otpCodes.consumedAt),
        gt(otpCodes.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(otpCodes.createdAt))
    .limit(1);
  if (!otp) throw badRequest("errors.otpInvalid");
  if (otp.attempts >= OTP_MAX_ATTEMPTS) throw new HttpError(429, "errors.otpTooManyAttempts");
  if (otp.codeHash !== hashOtp(body.email, body.otp)) {
    await db.update(otpCodes).set({ attempts: otp.attempts + 1 }).where(eq(otpCodes.id, otp.id));
    throw badRequest("errors.otpInvalid");
  }

  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, body.email));
  if (!user) throw badRequest("errors.otpInvalid");
  const passwordHash = await hashPassword(body.newPassword);
  await db.transaction(async (tx) => {
    await tx.update(otpCodes).set({ consumedAt: new Date() }).where(eq(otpCodes.id, otp.id));
    await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
  });
  await revokeUserSessions(user.id);
  sendMessage(res, req.t("messages.passwordReset"));
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const [user] = await db
    .select({
      id: users.id,
      role: users.role,
      name: users.name,
      phone: users.phone,
      email: users.email,
      birthDate: users.birthDate,
      cityId: users.cityId,
    })
    .from(users)
    .where(eq(users.id, req.auth!.id));

  // Providers also get their own profile, so the edit page needs no second request.
  let provider = null;
  if (user?.role === "provider") {
    [provider = null] = await db
      .select({
        categoryId: providers.categoryId,
        categoryNameAr: categories.nameAr,
        categoryNameEn: categories.nameEn,
        cityId: providers.cityId,
        cityNameAr: cities.nameAr,
        cityNameEn: cities.nameEn,
        governorateId: cities.governorateId,
        governorateNameAr: governorates.nameAr,
        governorateNameEn: governorates.nameEn,
        photoUrl: providers.photoUrl,
        yearsOfExperience: providers.yearsOfExperience,
        bio: providers.bio,
        isActive: providers.isActive,
      })
      .from(providers)
      .innerJoin(categories, eq(categories.id, providers.categoryId))
      .leftJoin(cities, eq(cities.id, providers.cityId))
      .leftJoin(governorates, eq(governorates.id, cities.governorateId))
      .where(eq(providers.userId, user.id));
  }
  // Customers get their optional city with its governorate, null when they have none.
  let city = null;
  if (user?.role === "customer" && user.cityId) {
    [city = null] = await db
      .select({
        id: cities.id,
        nameAr: cities.nameAr,
        nameEn: cities.nameEn,
        governorateId: cities.governorateId,
        governorateNameAr: governorates.nameAr,
        governorateNameEn: governorates.nameEn,
      })
      .from(cities)
      .innerJoin(governorates, eq(governorates.id, cities.governorateId))
      .where(eq(cities.id, user.cityId));
  }
  sendSuccess(
    res,
    { user, ...(provider ? { provider } : {}), ...(user?.role === "customer" ? { city } : {}) },
    { message: req.t("messages.success") },
  );
});

// Deleting an account hides it. It is purged after 30 days without sign-in.
authRouter.delete("/me", requireAuth, async (req, res) => {
  if (req.auth!.role === "admin") throw new HttpError(403, "errors.forbidden");
  await db.update(users).set({ hiddenAt: new Date() }).where(eq(users.id, req.auth!.id));
  await revokeUserSessions(req.auth!.id);
  sendMessage(res, req.t("messages.accountHidden"));
});

// Trades a refresh token for a new access token and a new refresh token. Each refresh token works once.
authRouter.post("/refresh", async (req, res) => {
  const { refreshToken } = parse(z.object({ refreshToken: z.string().min(20).max(200) }), req.body);
  const pair = await rotateSession(refreshToken, async (userId) => {
    const [user] = await db
      .select({ role: users.role, hiddenAt: users.hiddenAt })
      .from(users)
      .where(eq(users.id, userId));
    return user && !user.hiddenAt ? user.role : undefined;
  });
  if (!pair) throw unauthorized("errors.refreshInvalid");
  sendSuccess(res, pair, { message: req.t("messages.sessionRefreshed") });
});

// Ends the session on the server. Works with the access token, the refresh token, or both.
// The answer is the same when the token is already dead, so a client can always clear itself.
authRouter.post("/logout", async (req, res) => {
  const { refreshToken } = parse(z.object({ refreshToken: z.string().max(200).optional() }), req.body ?? {});
  const auth = await loadAuth(req.headers.authorization);
  if (auth) await revokeSession(auth.sid);
  if (refreshToken) await revokeByRefreshToken(refreshToken);
  sendMessage(res, req.t("messages.loggedOut"));
});

async function requireCurrentPassword(userId: number, password: string) {
  const [user] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId));
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    throw badRequest("errors.currentPasswordWrong");
  }
}

// Changing the password signs out every other device. This one keeps its session.
authRouter.post("/change-password", requireAuth, async (req, res) => {
  const body = parse(
    z.object({ currentPassword: z.string().min(1), newPassword: passwordSchema }),
    req.body,
  );
  await requireCurrentPassword(req.auth!.id, body.currentPassword);
  const passwordHash = await hashPassword(body.newPassword);
  await db.update(users).set({ passwordHash }).where(eq(users.id, req.auth!.id));
  await revokeUserSessions(req.auth!.id, req.auth!.sid);
  sendMessage(res, req.t("messages.passwordChanged"));
});

// Changing the email needs the password, and a code sent to the new address.
authRouter.post("/change-email/request-otp", requireAuth, async (req, res) => {
  const body = parse(z.object({ newEmail: emailSchema, password: z.string().min(1) }), req.body);
  await requireCurrentPassword(req.auth!.id, body.password);
  const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, body.newEmail));
  if (taken) throw conflict("errors.emailTaken");

  const [last] = await db
    .select({ createdAt: otpCodes.createdAt })
    .from(otpCodes)
    .where(and(eq(otpCodes.email, body.newEmail), eq(otpCodes.purpose, "change_email")))
    .orderBy(desc(otpCodes.createdAt))
    .limit(1);
  if (last && Date.now() - last.createdAt.getTime() < OTP_RESEND_MS) {
    throw new HttpError(429, "errors.tooManyRequests");
  }

  const code = generateOtp();
  await db.insert(otpCodes).values({
    email: body.newEmail,
    purpose: "change_email",
    codeHash: hashOtp(body.newEmail, code),
    expiresAt: new Date(Date.now() + OTP_TTL_MS),
  });
  await sendOtpEmail(body.newEmail, code, "change_email");
  sendMessage(res, req.t("messages.otpSent"));
});

authRouter.post("/change-email", requireAuth, async (req, res) => {
  const body = parse(z.object({ newEmail: emailSchema, otp: z.string().regex(/^\d{6}$/) }), req.body);
  const [otp] = await db
    .select()
    .from(otpCodes)
    .where(
      and(
        eq(otpCodes.email, body.newEmail),
        eq(otpCodes.purpose, "change_email"),
        isNull(otpCodes.consumedAt),
        gt(otpCodes.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(otpCodes.createdAt))
    .limit(1);
  if (!otp) throw badRequest("errors.otpInvalid");
  if (otp.attempts >= OTP_MAX_ATTEMPTS) throw new HttpError(429, "errors.otpTooManyAttempts");
  if (otp.codeHash !== hashOtp(body.newEmail, body.otp)) {
    await db.update(otpCodes).set({ attempts: otp.attempts + 1 }).where(eq(otpCodes.id, otp.id));
    throw badRequest("errors.otpInvalid");
  }

  try {
    await db.transaction(async (tx) => {
      await tx.update(otpCodes).set({ consumedAt: new Date() }).where(eq(otpCodes.id, otp.id));
      await tx
        .update(users)
        .set({ email: body.newEmail, emailVerifiedAt: new Date() })
        .where(eq(users.id, req.auth!.id));
    });
  } catch (err) {
    if (getUniqueConstraint(err) !== null) throw conflict("errors.emailTaken");
    throw err;
  }
  sendSuccess(res, { email: body.newEmail }, { message: req.t("messages.emailChanged") });
});

// The phone is normalized to E.164 (+201...) without SMS OTP, so changing it needs the password only.
authRouter.post("/change-phone", requireAuth, async (req, res) => {
  const body = parse(z.object({ newPhone: phoneSchema, password: z.string().min(1) }), req.body);
  await requireCurrentPassword(req.auth!.id, body.password);
  const [taken] = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.phone, phoneLookupCandidates(body.newPhone)));
  if (taken && taken.id !== req.auth!.id) throw conflict("errors.phoneTaken");
  try {
    await db.update(users).set({ phone: body.newPhone }).where(eq(users.id, req.auth!.id));
  } catch (err) {
    if (getUniqueConstraint(err) !== null) throw conflict("errors.phoneTaken");
    throw err;
  }
  sendSuccess(res, { phone: body.newPhone }, { message: req.t("messages.phoneChanged") });
});

function getUniqueConstraint(err: unknown): string | null {
  let current: unknown = err;
  while (current && typeof current === "object") {
    const pgErr = current as { code?: string; constraint?: string };
    if (pgErr.code === "23505") return pgErr.constraint ?? "";
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}
