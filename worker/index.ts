import { DurableObject } from "cloudflare:workers";
import handler from "vinext/server/fetch-handler";

type Env = { SUMMARY_RUNNER?: DurableObjectNamespace<SummaryRunner> };
type AppHandler = { fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> };
const app = handler as unknown as AppHandler;

/**
 * Runs the same app code as the Worker, but Cloudflare lets a Durable Object finish its request
 * after the browser disconnects. A plain Worker is stopped about 30 seconds later.
 * It keeps nothing in its own storage.
 */
export class SummaryRunner extends DurableObject<Env> {
  fetch(request: Request) {
    return app.fetch(request, this.env, this.ctx);
  }
}

/** Only full meeting reports carry this header; see postGemini in app/lib/api.ts. */
function isSummaryRun(request: Request) {
  return request.method === "POST" && request.headers.get("x-summary-run") === "1"
    && new URL(request.url).pathname === "/api/gemini";
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (env.SUMMARY_RUNNER && isSummaryRun(request)) {
      // One object per address keeps the route's in-memory rate limit meaningful.
      const id = env.SUMMARY_RUNNER.idFromName(request.headers.get("cf-connecting-ip") || "unknown");
      // Gemini rejects some locations: stay in eastern North America, like the Worker's placement.
      return env.SUMMARY_RUNNER.get(id, { locationHint: "enam" }).fetch(request);
    }
    return app.fetch(request, env, ctx);
  },
};
export default worker;
