# Sign-in service

This app is `https://connect.canonry.ai`: Google and Bing sign-in for Canonry installs
that have no app of their own. It is public, and every such install depends on it.

- It holds the client secrets of Canonry's Google and Bing apps, and nothing else. Never give it
  the MCP gateway's keys, database or grants, and never merge the two apps:
  the gateway holds managed clients' logins, and this service serves anyone.
- Keep it stateless. A sign-in in progress is sealed in the browser's cookie, and
  Google's code is sealed inside the install's. A restart or a second copy of the
  service must not break a sign-in.
- Never store or log a token, code, state or URL. The audit event has a fixed route name.
  The host still keeps some request records, so never write that the service "keeps nothing".
  Text about it must match https://canonry.ai/privacy.
- Google and Bing share the flow in `sign-in.ts`, one provider each. Their cookies and
  sealed codes are never interchangeable. Bing has no PKCE, so the service checks the install's itself.
- Only the browser that started a sign-in finishes it, and only the install that holds
  the PKCE verifier gets the tokens. Name the return address on a page unless it is loopback.
- Report a problem of this service as 503, never as `invalid_grant`: installs drop a
  connection on that.
- A new source needs its read-only scope in `sign-in.ts` and an entry in
  `CANONRY_GOOGLE_APP_PREVIEW_SOURCES`. It is then served only where
  `CANONRY_CONNECT_PREVIEW` names it. Move it to `CANONRY_GOOGLE_APP_SOURCES` once Google
  approves the scope for Canonry's app, and deploy this service before the release that offers it.
- Released installs have this address and these routes built in. Keep both working.
- Environment parsing lives in `packages/config/src/connect.ts`.
- Pages follow `DESIGN.md`, load nothing from elsewhere and work without JavaScript.
