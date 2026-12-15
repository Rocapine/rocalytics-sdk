// The attributes flag filters read, from the device context and the app's own setAttributes.

import type { FlagAttributes, FlagDeviceContext } from "./contract";

const DAY_MS = 86_400_000;

/** The region of a BCP 47 locale (fr-FR -> FR), as the warehouse derives `country`; null when it has none. */
export function localeCountry(locale: string | null | undefined): string | null {
  const m = typeof locale === "string" ? /^[A-Za-z]{2,3}[-_]([A-Za-z]{2})$/.exec(locale) : null;
  return m ? m[1].toUpperCase() : null;
}

/** The language of a BCP 47 locale (fr-FR -> fr); null when it has none. */
export function localeLanguage(locale: string | null | undefined): string | null {
  const m = typeof locale === "string" ? /^([A-Za-z]{2,3})(?:[-_]|$)/.exec(locale) : null;
  return m ? m[1].toLowerCase() : null;
}

export function deviceAttributes(
  context: FlagDeviceContext | null,
  signedIn: boolean | null,
  custom: Record<string, string | number | boolean>,
  now: number,
): FlagAttributes {
  const attrs: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(custom)) attrs[`custom.${name}`] = value;
  if (context) {
    if (context.platform === "ios" || context.platform === "android") attrs.platform = context.platform;
    if (context.appVersion) attrs.app_version = context.appVersion;
    if (context.osVersion) attrs.os_version = context.osVersion;
    const country = localeCountry(context.locale);
    const language = localeLanguage(context.locale);
    if (country) attrs.country = country;
    if (language) attrs.language = language;
    if (typeof context.installTime === "number" && Number.isFinite(context.installTime)) {
      attrs.days_since_install = Math.max(0, Math.floor((now - context.installTime) / DAY_MS));
    }
  }
  if (signedIn !== null) attrs.signed_in = signedIn;
  return attrs as FlagAttributes;
}
