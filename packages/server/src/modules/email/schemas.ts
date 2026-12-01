import { z } from "zod";
import { emailAddressSchema, recipientListSchema } from "./policies";

export const draftInputSchema = z.object({
  to: recipientListSchema,
  cc: z.array(emailAddressSchema).max(50).default([]),
  subject: z.string().trim().min(1).max(998),
  bodyText: z.string().min(1).max(500_000),
  bodyHtml: z.string().max(1_000_000).optional(),
  replyToMessageId: z.string().trim().min(3).max(998).optional(),
}).strict();

export const draftPatchSchema = draftInputSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  "At least one draft field is required",
);

