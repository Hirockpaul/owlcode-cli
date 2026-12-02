const SUBDOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export type PreviewConfig = { subdomain: string; domain: string; url: string };

function clean(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Parses preview settings from `~/.owlcode/config.json` (`preview.subdomain`,
 * `preview.domain`) with environment overrides. Returns null when the feature is
 * not configured or the values are not valid DNS names.
 */
export function parsePreviewConfig(
  fileConfig: unknown,
  env: Record<string, string | undefined> = process.env,
): PreviewConfig | null {
  const file = (fileConfig && typeof fileConfig === "object" ? (fileConfig as Record<string, unknown>) : {});
  const subdomain = clean(env.OWLCODE_PREVIEW_SUBDOMAIN) || clean(file.subdomain);
  const domain = clean(env.OWLCODE_PREVIEW_DOMAIN) || clean(file.domain);
  if (!SUBDOMAIN.test(subdomain) || !DOMAIN.test(domain)) return null;
  return { subdomain, domain, url: `https://${subdomain}.${domain}` };
}
