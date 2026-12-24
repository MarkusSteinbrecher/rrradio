import { CACHE_TTL_S } from '../respond';
import { EDITORIAL_STRIPS } from './editorial';
import { liveSportStrip } from './liveSport';
import type { Strip, StripsResponse } from './types';

/** How long an answer stays in the edge cache to be sent while a newer
 *  one is read. Cards carry their times, so an old list is still right,
 *  only less complete. */
const KEEP_S = 24 * 3600;
const BUILT_AT = 'X-Built-At';

export async function buildStrips(previous?: StripsResponse, now = Date.now()): Promise<StripsResponse> {
  const live = await liveSportStrip(previous?.strips.find((s) => s.id === 'live-sport'), now);
  const strips: Strip[] = [live, ...EDITORIAL_STRIPS];
  return { version: 1, strips: strips.filter((s) => s.cards.length > 0) };
}

/** Reading all schedules takes some 30 requests and a few seconds, so a
 *  listener waits for it only when the edge has nothing. After five
 *  minutes the next request still gets the kept answer at once and a new
 *  one is read behind it. */
export async function handleStrips(
  req: Request,
  headers: Record<string, string>,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Response> {
  const cache = typeof caches === 'undefined' ? undefined : (caches as unknown as { default?: Cache }).default;
  const key = new Request(new URL(req.url).origin + '/api/public/strips');
  const answer = (body: BodyInit, cacheControl: string, extra: Record<string, string> = headers): Response =>
    new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheControl, ...extra },
    });
  const fresh = `public, max-age=${CACHE_TTL_S}`;
  const build = async (previous?: StripsResponse): Promise<{ body: string; empty: boolean }> => {
    const data = await buildStrips(previous);
    const body = JSON.stringify(data);
    const empty = data.strips.length === 0;
    if (cache && !empty) {
      await cache.put(key, answer(body, `public, max-age=${KEEP_S}`, { [BUILT_AT]: String(Date.now()) }));
    }
    return { body, empty };
  };

  const hit = await cache?.match(key);
  if (hit) {
    const body = await hit.text();
    if (Date.now() - Number(hit.headers.get(BUILT_AT) ?? 0) > CACHE_TTL_S * 1000) {
      const refresh = build(JSON.parse(body) as StripsResponse).catch(() => undefined);
      if (ctx) ctx.waitUntil(refresh);
      else await refresh;
    }
    return answer(body, fresh);
  }
  const { body, empty } = await build();
  return answer(body, empty ? 'no-store' : fresh);
}
