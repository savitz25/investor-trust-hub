/** investor hub policy for the shared TrustHub Sentry module. No DSN values. */
export const SENTRY_HUB = {
  id: "investor",
  siteOrigin: "https://www.investortrusthub.com",
  traceHost: /^https:\/\/(www\.)?investortrusthub\.com/,
  privatePathPrefixes: ["/claim", "/auth", "/account", "/portal", "/api/auth", "/api/claim"],
  /** Senior and Insurance stay errors-only. Other hubs use the low Ask/Move trace rate. */
  errorsOnly: false,
} as const;
