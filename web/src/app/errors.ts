import type { TFunction } from "i18next";
import { ApiError, NetworkError } from "@/lib/api";

/** A translated, user-facing message for any error thrown by the API client. */
export function errorMessage(t: TFunction, err: unknown): string {
  if (err instanceof NetworkError) return t("errors.network");
  if (err instanceof ApiError) {
    const key = `errors.${err.code}`;
    const msg = t(key);
    return msg === key ? t("errors.generic") : msg;
  }
  return t("errors.generic");
}

export function fieldOf(err: unknown): string | undefined {
  return err instanceof ApiError ? err.field : undefined;
}
