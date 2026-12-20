import { STATS_WORKER_BASE } from './config';

/** What station staff can send from the "Is this your station?" sheet
 *  (docs/spec/contracts/station-contact.md). */
export interface ContactFields {
  message: string;
  logoUrl: string;
  titlesUrl: string;
  programUrl: string;
  contact: string;
}

export const CONTACT_MESSAGE_MAX = 2000;

/** The hash that opens the sheet on a station page: /station/<id>/#station. */
export const CONTACT_HASH = '#station';

export function wantsContactSheet(hash: string): boolean {
  return hash === CONTACT_HASH;
}

/** There is something to send: a message or at least one link. */
export function canSendContact(fields: ContactFields): boolean {
  return [fields.message, fields.logoUrl, fields.titlesUrl, fields.programUrl].some(
    (value) => value.trim() !== '',
  );
}

/** Payload for POST /api/public/station-contact. Empty fields are left out. */
export function buildContactBody(
  stationId: string,
  stationName: string,
  fields: ContactFields,
): Record<string, string> {
  const body: Record<string, string> = { stationId, stationName };
  const message = fields.message.trim().slice(0, CONTACT_MESSAGE_MAX);
  if (message) body.message = message;
  for (const key of ['logoUrl', 'titlesUrl', 'programUrl', 'contact'] as const) {
    const value = fields[key].trim();
    if (value) body[key] = value;
  }
  return body;
}

/** POST the message. Throws on any non-2xx answer. */
export async function sendStationContact(
  stationId: string,
  stationName: string,
  fields: ContactFields,
): Promise<void> {
  const res = await fetch(`${STATS_WORKER_BASE}/api/public/station-contact`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildContactBody(stationId, stationName, fields)),
  });
  if (!res.ok) throw new Error(`station contact failed: ${res.status}`);
}
