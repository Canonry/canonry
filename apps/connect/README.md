# Canonry sign-in service

Canonry installs without an app of their own can sign in to Search Console,
Google Analytics and Bing Webmaster Tools, read-only, with Canonry's. The secrets of
those apps do not belong in open source code, so they stay in this service, at `https://connect.canonry.ai`. This source
does not establish that the address is live.

| Route | Purpose |
| --- | --- |
| `GET /google/start` | The install sends the browser here with its return address, state and PKCE challenge. A loopback address continues to Google; any other https address is first named on a page. |
| `GET /google/callback` | Google returns here. The browser goes back to the install with a sealed code, valid for five minutes. |
| `POST /google/token` | The install trades the code and its PKCE verifier for Google's tokens, and later refreshes them. |
| `GET /bing/start`, `GET /bing/callback`, `POST /bing/token` | The same for Bing. They answer 404 until Bing's ID and secret are set. |
| `GET /health` | Liveness probe. |

The service saves no tokens and has no database. It writes one log line for each
request: the route, status, duration and any problem. The host may keep more, such as
Cloud Run's request logs and traces, whose addresses can contain a sealed or one-time
sign-in code. Turn those off where you can, and keep https://canonry.ai/privacy true.
Reports go from Google and Bing to the install, not through here. If the service is down, new sign-ins and token refreshes wait
until it is back. Installs keep their connections.

## Settings

| Setting | Value |
| --- | --- |
| `CANONRY_CONNECT_ORIGIN` | `https://connect.canonry.ai`, without a trailing slash. |
| `CANONRY_CONNECT_GOOGLE_CLIENT_ID`, `CANONRY_CONNECT_GOOGLE_CLIENT_SECRET` | From the secret manager. An OAuth client of type **Web application** with the redirect URI `https://connect.canonry.ai/google/callback`. |
| `CANONRY_CONNECT_BING_CLIENT_ID`, `CANONRY_CONNECT_BING_CLIENT_SECRET` | Optional, both or neither. From the secret manager. An OAuth client from Bing Webmaster Tools (Settings, API Access) with the redirect URI `https://connect.canonry.ai/bing/callback`. |
| `CANONRY_CONNECT_TRUSTED_PROXIES` | How many proxies in front each add an address to `X-Forwarded-For`. `1` for Cloud Run on its own, `2` behind a Google load balancer, `0` for none. Too low counts all visitors as one; too high lets a visitor choose their own address. |
| `CANONRY_CONNECT_PREVIEW` | Optional. Sources that wait for Google's approval. None does now, and naming an approved one changes nothing. Installs ask for them only when they are set up to as well. |
| `PORT`, `HOST` | Default `4102` and `0.0.0.0`. Cloud Run sets `PORT`. |

A visitor gets 120 requests a minute. Each copy of the service counts on its own.

## Deploy on Cloud Run

Any host that runs a container behind HTTPS works. On Cloud Run, from the
repository root, with your own project, region and image name:

```sh
docker build --platform linux/amd64 -f apps/connect/Dockerfile -t "$IMAGE" .
docker push "$IMAGE"
gcloud iam service-accounts create canonry-connect --project "$PROJECT"
# Repeat for the secret that holds the client secret.
gcloud secrets add-iam-policy-binding "$CLIENT_ID_SECRET" --project "$PROJECT" \
  --member "serviceAccount:canonry-connect@$PROJECT.iam.gserviceaccount.com" \
  --role roles/secretmanager.secretAccessor
gcloud run deploy canonry-connect --project "$PROJECT" --region "$REGION" --image "$IMAGE" \
  --service-account "canonry-connect@$PROJECT.iam.gserviceaccount.com" \
  --allow-unauthenticated --min-instances 1 --max-instances 5 \
  --set-env-vars CANONRY_CONNECT_ORIGIN=https://connect.canonry.ai,CANONRY_CONNECT_TRUSTED_PROXIES=1 \
  --set-secrets "CANONRY_CONNECT_GOOGLE_CLIENT_ID=$CLIENT_ID_SECRET:latest,CANONRY_CONNECT_GOOGLE_CLIENT_SECRET=$CLIENT_SECRET_SECRET:latest"
```

For Bing, give the account its two secrets as well, and add them to `--set-secrets`.
The separate service account can read these secrets and nothing else. Give it no
access to the MCP gateway's.

Then point `connect.canonry.ai` at the service, and check it:

```sh
curl https://connect.canonry.ai/health
```

Sign in from an install on localhost and from one at an https address. Do this
before a Canonry release that offers the sign-in.

In the logs, `"problem":"google_refused_app"` or `"bing_refused_app"` means that the ID or secret is wrong.

## Show Google a source before it is approved

Google reviews the real sign-in, so it has to work before everyone gets it. Declare
the permission on the Google app first, and add the source to
`CANONRY_GOOGLE_APP_PREVIEW_SOURCES`. Then, with its name for `<source>`:

1. Add `CANONRY_CONNECT_PREVIEW=<source>` to this service. On Cloud Run:
   `gcloud run services update canonry-connect --project "$PROJECT" --region "$REGION" --update-env-vars "CANONRY_CONNECT_PREVIEW=<source>"`.
2. Start the test install with `CANONRY_GOOGLE_SIGN_IN_PREVIEW=<source> canonry serve`, and
   without a Google app of its own in Settings.

Other installs do not have the second switch, so they do not offer it. Until the
approval, Google shows its "unverified app" warning for it.

## Try it locally

Set `CANONRY_CONNECT_ORIGIN=http://localhost:4102` and
`CANONRY_CONNECT_TRUSTED_PROXIES=0`, run `pnpm --filter @canonry/canonry-connect dev`,
and start Canonry with `CANONRY_GOOGLE_SIGN_IN_SERVICE=http://localhost:4102`.
