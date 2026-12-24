const nodeEnv = process.env.NODE_ENV ?? "development";

export const env = {
  nodeEnv,
  isProduction: nodeEnv === "production",
  isTest: nodeEnv === "test",
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? "",
  clientUrl: process.env.CLIENT_URL ?? "http://localhost:5173",
  sessionCookieName: process.env.SESSION_COOKIE_NAME ?? "resolvex_session",
  sessionTtlDays: Number(process.env.SESSION_TTL_DAYS ?? 7),
  resetTokenTtlMin: Number(process.env.RESET_TOKEN_TTL_MIN ?? 30),
} as const;

export const sessionTtlMs = env.sessionTtlDays * 24 * 60 * 60 * 1000;
export const resetTokenTtlMs = env.resetTokenTtlMin * 60 * 1000;
