import { z } from "zod";

z.config(z.locales.ar());

export class ValidationError extends Error {
  constructor(public fields: Record<string, string[]>) {
    super("validation");
  }
}

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const fields: Record<string, string[]> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.join(".") || "_";
    (fields[key] ??= []).push(issue.message);
  }
  throw new ValidationError(fields);
}

export const PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_MAX_LENGTH = 128;

export const passwordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

export const emailSchema = z.string().trim().pipe(z.email()).transform((v) => v.toLowerCase());

function emptyToUndefined(value: unknown): unknown {
  if (value === null) return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  return value;
}

export const optionalEmailSchema = z.preprocess(emptyToUndefined, emailSchema.optional());
export const optionalBirthDateSchema = z.preprocess(emptyToUndefined, z.iso.date().optional());

/**
 * Normalizes Egyptian mobile numbers (`01...`, `+201...`, `201...`, `00201...`,
 * including Arabic-Indic digits) into E.164 `+201XXXXXXXXX` format.
 */
export function normalizeEgyptPhone(raw: string): string | null {
  const ascii = raw
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\s()-]/g, "");

  if (!/^\+?\d+$/.test(ascii)) return null;

  let local = ascii;
  if (local.startsWith("+20")) local = local.slice(3);
  else if (local.startsWith("0020")) local = local.slice(4);
  else if (local.startsWith("20")) local = local.slice(2);
  else if (local.startsWith("0")) local = local.slice(1);
  else return null;

  if (!/^1[0125]\d{8}$/.test(local)) return null;
  return `+20${local}`;
}

/** Returns possible stored forms for an Egyptian mobile number to match legacy rows as well. */
export function phoneLookupCandidates(phone: string): string[] {
  const normalized = normalizeEgyptPhone(phone);
  if (!normalized) return [phone];
  const local = normalized.slice(3);
  return Array.from(new Set([normalized, `0${local}`, `20${local}`, phone]));
}

export const phoneSchema = z.string().transform((value, ctx) => {
  const normalized = normalizeEgyptPhone(value);
  if (!normalized) {
    ctx.addIssue({
      code: "custom",
      message: "أدخل رقم موبايل مصري صحيح (مثال: 01012345678 أو +201012345678).",
    });
    return z.NEVER;
  }
  return normalized;
});
