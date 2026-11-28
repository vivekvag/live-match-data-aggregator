import Fastify, { type FastifyReply } from "fastify";
import { frames } from "./frames.ts";

const providerMatchId = "b-match-1001";

export async function startFakeProviderB(
  opts: { port?: number; host?: string; autoAdvanceMs?: number } = {},
) {
  let index = 0;
  const app = Fastify();

  const serve = (id: string, reply: FastifyReply, part: "snapshot" | "items") => {
    if (id !== providerMatchId) return reply.code(404).send({ error: "match not found" });
    const frame = frames[index];
    if ("error" in frame) return reply.code(frame.error).send({ error: "provider unavailable" });
    return { provider: "provider-b", providerMatchId, [part]: frame[part] };
  };

  app.get<{ Params: { id: string } }>("/provider/matches/:id/score", async (req, reply) =>
    serve(req.params.id, reply, "snapshot"),
  );
  app.get<{ Params: { id: string } }>("/provider/matches/:id/commentary", async (req, reply) =>
    serve(req.params.id, reply, "items"),
  );

  // Past the last frame the fake stays on it.
  const advance = () => (index = Math.min(index + 1, frames.length - 1));
  app.post("/control/advance", async () => ({ frame: advance() }));
  app.post("/control/reset", async () => ({ frame: (index = 0) }));

  const timer = opts.autoAdvanceMs ? setInterval(advance, opts.autoAdvanceMs) : undefined;
  app.addHook("onClose", async () => clearInterval(timer));

  const url = await app.listen({ port: opts.port ?? 0, host: opts.host ?? "127.0.0.1" });
  return { url, stop: () => app.close() };
}
