/**
 * Cloudflare Pages Function — Zero-hop Service Binding proxy to the `puckpulse` Worker.
 * Keeps KV, Workers AI, Cron triggers, and ADMIN_PASSWORD centralized on the Worker
 * while serving the public site cleanly at https://getpuckpulse.pages.dev.
 */
export async function onRequest(context) {
  const worker = context.env?.PUCKPULSE_WORKER;
  if (!worker || typeof worker.fetch !== 'function') {
    return new Response(
      JSON.stringify({ error: 'PUCKPULSE_WORKER service binding is not configured.' }),
      {
        status: 503,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }
    );
  }
  return worker.fetch(context.request);
}
