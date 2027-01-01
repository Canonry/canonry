# Install open-source Canonry

Use one Canonry instance per team. The commands below assume a fresh install on your own machine. For a throwaway example, [try the demo](/) first.

## Docker Compose

From the root of a [Canonry checkout](https://github.com/Canonry/canonry), run `docker compose up --build -d --wait`. Follow [first sign-in](/deployment#docker-compose) to create your password. You can skip the CLI install and server startup below. Run subsequent commands inside the container with `docker compose exec canonry cnry` in place of `cnry`.

For a hosted instance, see [Fly.io](/deployment#flyio), [Render](/deployment#render) and [Vercel](/deployment#vercel).

## Install the CLI

Use Node.js matching `{{engines}}`. Check it with `node --version`.

```bash
npm install -g @canonry/canonry
cnry --version
```

The package provides both `cnry` and `canonry`. If you already have a working instance, skip bootstrap. Run `cnry doctor --format json` to inspect your setup.

## Start the server

```bash
cnry bootstrap
cnry serve
```

Keep the key printed by bootstrap private. Leave the process running and open [local setup](http://127.0.0.1:4100/setup). Use the setup screen or the commands below to create your project. See [deployment](/deployment) before exposing an instance on a network.

## Create a project

In a second terminal, replace the name, domain and locale with your own values.

```bash
cnry project create my-site --domain example.com --country US --language en
cnry --stored-only project show my-site --format json
```

For a site you control, you can run a bounded [Agent Readiness scan](/site-health) without a model provider. This makes requests to the site.

```bash
cnry agent-readiness run my-site --max-pages 50 --wait --format json
```

## Check an AI answer

Connect a [provider](/providers) in Settings. Choose a query a customer might ask without naming your brand. Add any [competitors](/cli/competitor) you want to track before the run.

```bash
cnry query add my-site "Who repairs a leaking roof in Detroit?"
```

The next command uses Gemini as an example and can spend provider credits. Run it only after setting up Gemini and approving the cost.

```bash
cnry run my-site --provider gemini --wait
cnry --stored-only visibility-stats my-site --by-provider --format json
```

A mention counts your brand in the answer text. A citation counts a link to your site in the sources. `not-cited` means Canonry checked and found no link. `not-measured` means citation evidence was unavailable. [Read the results](/query-visibility) or [compare competitors](/recipes).

To see which cited pages also receive AI traffic, [connect a source or import access logs](/guides/crawlers-citations-referrals) and run `cnry traffic pages my-site`.
