// Placeholder values so modules that validate env at import time can load in tests
// and CI. Real values (for example from --env-file) always win.
process.env.CLERK_SECRET_KEY ??= "test-clerk-secret";
process.env.CLERK_PUBLISHABLE_KEY ??= "test-clerk-publishable";
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.POLAR_ACCESS_TOKEN ??= "test-polar-token";
