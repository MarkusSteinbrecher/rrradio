import { describe, expect, it } from 'vitest';
import {
  CONTACT_MESSAGE_MAX,
  buildContactBody,
  canSendContact,
  wantsContactSheet,
  type ContactFields,
} from './stationContact';

const empty: ContactFields = { message: '', logoUrl: '', titlesUrl: '', programUrl: '', contact: '' };

describe('station contact', () => {
  it('opens only for the #station hash', () => {
    expect(wantsContactSheet('#station')).toBe(true);
    expect(wantsContactSheet('')).toBe(false);
    expect(wantsContactSheet('#stationx')).toBe(false);
  });

  it('needs a message or a link; an email alone is not enough', () => {
    expect(canSendContact(empty)).toBe(false);
    expect(canSendContact({ ...empty, message: '   ' })).toBe(false);
    expect(canSendContact({ ...empty, contact: 'a@b.example' })).toBe(false);
    expect(canSendContact({ ...empty, message: 'hi' })).toBe(true);
    expect(canSendContact({ ...empty, programUrl: 'https://a.example/p.json' })).toBe(true);
  });

  it('builds a body without empty fields and caps the message', () => {
    expect(buildContactBody('ch-x', 'Radio X', { ...empty, message: ' hi ', contact: ' a@b.example ' })).toEqual({
      stationId: 'ch-x',
      stationName: 'Radio X',
      message: 'hi',
      contact: 'a@b.example',
    });
    const long = buildContactBody('ch-x', 'Radio X', { ...empty, message: 'x'.repeat(CONTACT_MESSAGE_MAX + 9) });
    expect(long.message).toHaveLength(CONTACT_MESSAGE_MAX);
  });
});
