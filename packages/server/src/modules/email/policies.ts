import { z } from "zod";

export const emailAddressSchema = z.string().trim().email().max(320);
export const recipientListSchema = z.array(emailAddressSchema).min(1).max(50);

export function deduplicateAddresses(addresses: string[]) {
  const seen = new Set<string>();
  return addresses.filter((item) => {
    const key = item.trim().toLocaleLowerCase("en-US");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((item) => item.trim());
}

export function enforceMandatoryCc(cc: string[], ownerAddress: string) {
  const owner = emailAddressSchema.safeParse(ownerAddress);
  if (!owner.success) throw new Error("EMAIL_ALWAYS_CC must contain a valid email address");
  const parsed = z.array(emailAddressSchema).max(50).parse(cc);
  return deduplicateAddresses([...parsed, owner.data]);
}

export function sanitizeInboundText(value: unknown, maxCharacters = 100_000) {
  if (typeof value !== "string") return undefined;
  return value.replace(/\0/g, "").slice(0, maxCharacters);
}

