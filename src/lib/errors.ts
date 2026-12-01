const ERROR_CODE_OVERRIDES: Record<string, string> = {
  "errors.validation": "VALIDATION_ERROR",
  "errors.internal": "INTERNAL_ERROR",
  "errors.maintenance": "MAINTENANCE_MODE",
};

/** Derives a stable UPPER_SNAKE_CASE error code from an i18n error key. */
export function toErrorCode(messageKey: string): string {
  const override = ERROR_CODE_OVERRIDES[messageKey];
  if (override) return override;
  const key = messageKey.replace(/^errors\./, "");
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

export class HttpError extends Error {
  public readonly code: string;

  constructor(
    public status: number,
    public messageKey: string,
    code?: string,
  ) {
    super(messageKey);
    this.code = code ?? toErrorCode(messageKey);
  }
}

export const badRequest = (key = "errors.badRequest", code?: string) => new HttpError(400, key, code);
export const unauthorized = (key = "errors.unauthorized", code?: string) => new HttpError(401, key, code);
export const forbidden = (key = "errors.forbidden", code?: string) => new HttpError(403, key, code);
export const notFound = (key = "errors.notFound", code?: string) => new HttpError(404, key, code);
export const conflict = (key = "errors.conflict", code?: string) => new HttpError(409, key, code);
