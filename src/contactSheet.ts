import { reportWorkerError } from './errors';
import {
  canSendContact,
  sendStationContact,
  wantsContactSheet,
  type ContactFields,
} from './stationContact';

export interface ContactStation {
  id: string;
  name: string;
}

/** Wire the "Is this your station?" sheet. It opens from the button on a
 *  station landing page, and on load when the address ends in #station.
 *  `stationFromUrl` names the station when there is no landing button
 *  (dev server, pages that are not pre-rendered). */
export function initContactSheet(stationFromUrl: () => ContactStation | null): void {
  const $ = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;
  const sheet = $('contact-sheet');
  const form = $<HTMLFormElement>('contact-sheet-form');
  const fieldsBox = $('contact-sheet-fields');
  const hint = $('contact-sheet-hint');
  const status = $('contact-sheet-status');
  const stationLine = $('contact-sheet-station');
  const send = $<HTMLButtonElement>('contact-sheet-send');
  const message = $<HTMLTextAreaElement>('contact-sheet-message');
  const logo = $<HTMLInputElement>('contact-sheet-logo');
  const titles = $<HTMLInputElement>('contact-sheet-titles');
  const program = $<HTMLInputElement>('contact-sheet-program');
  const contact = $<HTMLInputElement>('contact-sheet-contact');
  if (!sheet || !form || !fieldsBox || !hint || !status || !stationLine || !send) return;
  if (!message || !logo || !titles || !program || !contact) return;

  const closeButton = $<HTMLButtonElement>('contact-sheet-close');
  let station: ContactStation | null = null;

  const fields = (): ContactFields => ({
    message: message.value,
    logoUrl: logo.value,
    titlesUrl: titles.value,
    programUrl: program.value,
    contact: contact.value,
  });
  /** Opened from the address before the catalog loaded: the name is
   *  still the id. Take the real one as soon as it is known. */
  const refreshName = (): void => {
    if (!station || station.name !== station.id) return;
    const fresh = stationFromUrl();
    if (fresh && fresh.id === station.id) {
      station = fresh;
      stationLine.textContent = fresh.name;
    }
  };
  const sync = (): void => {
    refreshName();
    send.disabled = !canSendContact(fields());
  };
  const showStatus = (text: string, isError: boolean): void => {
    status.textContent = text;
    status.hidden = false;
    status.classList.toggle('is-error', isError);
  };
  const close = (): void => {
    sheet.hidden = true;
  };
  const open = (target: ContactStation): void => {
    station = target;
    form.reset();
    stationLine.textContent = target.name;
    fieldsBox.hidden = false;
    hint.hidden = false;
    status.hidden = true;
    send.hidden = false;
    sync();
    sheet.hidden = false;
    message.focus();
  };

  form.addEventListener('input', sync);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    refreshName();
    const target = station;
    const values = fields();
    if (!target || !canSendContact(values)) return;
    send.disabled = true;
    sendStationContact(target.id, target.name, values).then(
      () => {
        fieldsBox.hidden = true;
        hint.hidden = true;
        send.hidden = true;
        showStatus('Thank you. We read every message.', false);
        closeButton?.focus();
      },
      (err: unknown) => {
        reportWorkerError(err, '/api/public/station-contact');
        showStatus('Could not send. Please try again later.', true);
        sync();
      },
    );
  });
  closeButton?.addEventListener('click', close);
  $('contact-sheet-scrim')?.addEventListener('click', close);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !sheet.hidden) close();
  });

  const button = $<HTMLButtonElement>('station-landing-contact');
  const fromButton = (): ContactStation | null => {
    const id = button?.dataset.stationId;
    return id ? { id, name: button.dataset.stationName || id } : null;
  };
  button?.addEventListener('click', () => {
    const target = fromButton();
    if (target) open(target);
  });

  if (wantsContactSheet(window.location.hash)) {
    const target = fromButton() ?? stationFromUrl();
    if (target) open(target);
  }
}
