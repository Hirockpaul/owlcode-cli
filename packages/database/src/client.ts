import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

const  databaseUrl = process.env.DATABASE_URL;


if(!databaseUrl) {
    throw new Error("DATABASE_URL is not set")
}

const adapter = new PrismaPg({connectionString:databaseUrl});

// Prisma's default maxWait is 2s, which a cold or distant Neon connection can exceed
// ("Unable to start a transaction in the given time"). Give transactions more room.
export const db = new PrismaClient({
    adapter,
    transactionOptions: { maxWait: 10_000, timeout: 15_000 },
})
