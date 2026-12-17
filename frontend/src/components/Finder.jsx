import { useEffect, useMemo, useState } from 'react';

import api from '../api.js';
import { copyText, downloadCsv, toPlainText } from '../lib/exportList.js';
import EnquiryModal from './EnquiryModal.jsx';
import MultiSelect from './MultiSelect.jsx';
import SailingRow from './SailingRow.jsx';

/**
 * Find sailings — the #v-finder view of reference/Index.html.
 *
 * Laid out as a compact table: one slim filter strip, a toolbar (count, the
 * toggles and sort on the left; the share actions on the right), then one
 * sailing per table row (SailingRow.jsx). Filtering and sorting are done by the server, not here:
 * the share-by-email and WhatsApp endpoints rebuild the same list to attach it
 * to a PDF, so the rules live in one place, app/routers/schedule.py. This
 * component owns the filter *state* and nothing else.
 *
 * Copy list and Download act on exactly what is on screen.
 */

// Country and port are multi-select: an empty array means "all". Ports are
// sent by name — the server matches them by name, the same rule it builds the
// dropdown with (app/services/ports.py).
const EMPTY_FILTERS = {
  country: [],
  port: [],
  carrier: '',
  etd_from: '',
  etd_to: '',
  eta_from: '',
  eta_to: '',
};

const ROUTING = [
  { value: 'all', label: 'All' },
  { value: 'direct', label: 'Direct' },
  { value: 'indirect', label: 'Indirect' },
];

const MODE = [
  { value: 'all', label: 'All sailings' },
  { value: 'next_per_port', label: 'Next per port' },
];

const SORTS = [
  { value: 'etd', label: 'Soonest departure' },
  { value: 'transit', label: 'Fastest transit' },
  { value: 'eta', label: 'Soonest arrival' },
];

/**
 * The phone's contact picker (Contact Picker API) — Android Chrome over HTTPS
 * only. Everywhere else the button is not shown at all.
 */
const CAN_PICK_CONTACTS =
  typeof navigator !== 'undefined' &&
  Boolean(navigator.contacts) &&
  typeof navigator.contacts.select === 'function';

/** A picked phone number without spaces, brackets, dashes or dots. A leading + stays. */
function tidyPickedNumber(tel) {
  return String(tel || '').replace(/[\s()\-.]/g, '');
}

/** The reference's `.seg` group: two or three mutually exclusive choices. */
function Seg({ label, options, value, onChange }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export default function Finder({ flash }) {
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [routing, setRouting] = useState('all');
  const [mode, setMode] = useState('all');
  const [sort, setSort] = useState('etd');

  const [options, setOptions] = useState({ countries: [], ports: [], carriers: [] });
  const [sailings, setSailings] = useState([]);
  const [count, setCount] = useState(null);
  const [truncated, setTruncated] = useState(false);

  // Kept apart from "no sailings matched" on purpose: a failed fetch and an
  // empty result must never look the same.
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);

  // Which share box is open under the action bar: '', 'email' or 'wa'.
  const [box, setBox] = useState('');
  // The share boxes start empty, every time; saved recipients come from the
  // user's own list on the server, most recently used first.
  const [mailTo, setMailTo] = useState('');
  const [mailToast, setMailToast] = useState('');
  const [mailContacts, setMailContacts] = useState([]);
  const [mailSelect, setMailSelect] = useState('');
  const [mailName, setMailName] = useState('');
  const [waContacts, setWaContacts] = useState([]);
  const [waSelect, setWaSelect] = useState('');
  const [waManual, setWaManual] = useState('');
  const [waName, setWaName] = useState('');

  const [enquiring, setEnquiring] = useState(null);

  const query = useMemo(
    () => ({ ...filters, routing, mode, sort }),
    [filters, routing, mode, sort],
  );

  // --- dropdown options, built by the server from the synced data ----------
  useEffect(() => {
    const controller = new AbortController();
    api
      .scheduleFilters(controller.signal)
      .then(setOptions)
      .catch((err) => {
        if (err.name !== 'AbortError') setLoadError(err.message);
      });
    return () => controller.abort();
  }, [retry]);

  // Ports cascade from the chosen countries. A port with no known country is
  // only hidden while a country is chosen — its sailings could not match then.
  const portNames = useMemo(() => {
    const ports = options.ports || [];
    if (!filters.country.length) return ports.map((p) => p.name);
    const wanted = new Set(filters.country.map((c) => c.toLowerCase()));
    return ports
      .filter((p) => (p.countries || []).some((c) => wanted.has(c.toLowerCase())))
      .map((p) => p.name);
  }, [options.ports, filters.country]);

  // Drop chosen ports that are no longer offered (a country was un-ticked).
  useEffect(() => {
    if (!options.ports.length) return;
    const offered = new Set(portNames);
    if (filters.port.some((p) => !offered.has(p))) {
      setFilters((current) => ({ ...current, port: current.port.filter((p) => offered.has(p)) }));
    }
  }, [portNames, filters.port, options.ports.length]);

  // --- the list --------------------------------------------------------------
  useEffect(() => {
    const controller = new AbortController();

    api
      .schedule(query, controller.signal)
      .then((data) => {
        setSailings(data.rows);
        setCount(data.count);
        setTruncated(data.truncated);
        setLoadError('');
      })
      .catch((err) => {
        if (err.name === 'AbortError') return;
        setSailings([]);
        setCount(null);
        setLoadError(err.message);
      });

    return () => controller.abort();
  }, [query, retry]);

  function setFilter(key, value) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  // Same scope as the reference's Reset: filters and Direct/Indirect. The
  // view and sort choices stay as they are.
  function reset() {
    setFilters(EMPTY_FILTERS);
    setRouting('all');
  }

  async function onCopy() {
    setBox('');
    try {
      await copyText(toPlainText(sailings));
      flash('Sailing list copied.');
    } catch {
      flash("Couldn't copy automatically.");
    }
  }

  function onDownload() {
    downloadCsv(sailings);
    flash('Downloaded — opens in Excel.');
  }

  function loadWaContacts() {
    api
      .waContacts()
      .then((list) => setWaContacts(Array.isArray(list) ? list : []))
      .catch(() => setWaContacts([]));
  }

  function loadMailContacts() {
    api
      .emailContacts()
      .then((list) => setMailContacts(Array.isArray(list) ? list : []))
      .catch(() => setMailContacts([]));
  }

  function openWhatsApp() {
    setBox('wa');
    loadWaContacts();
  }

  function openEmail() {
    setBox('email');
    loadMailContacts();
  }

  /** Fill the number (and its name) from the phone's contacts. Cancelled or
   *  failed: nothing changes and the operator types it instead. */
  async function pickContact() {
    try {
      const [contact] = (await navigator.contacts.select(['name', 'tel'], { multiple: false })) || [];
      const tel = contact && (contact.tel || []).find(Boolean);
      if (!tel) return;
      setWaManual(tidyPickedNumber(tel));
      setWaSelect('');
      setWaName(((contact.name || []).find(Boolean) || '').trim());
    } catch {
      // Picker unavailable, denied or dismissed.
    }
  }

  async function sendMail() {
    const to = mailTo.trim() || mailSelect.trim();
    if (!to) {
      setMailToast('Enter an email address first.');
      return;
    }
    setMailToast('Sending…');
    try {
      await api.shareEmail({
        to: [to],
        subject: '',
        note: '',
        name: mailTo.trim() ? mailName.trim() : '',
        filters: query,
      });
      setMailToast(`Email sent to ${to}`);
      // The server saved it to this user's list; show it at the top.
      loadMailContacts();
    } catch (err) {
      setMailToast(`Could not send: ${err.message}`);
    }
  }

  async function sendWhatsApp() {
    const number = waManual.trim() || waSelect.trim();
    if (!number) {
      flash('Choose a saved number or type one.');
      return;
    }
    if (!sailings.length) {
      flash('No sailings to send — adjust the filters.');
      return;
    }
    flash('Sending PDF on WhatsApp…');
    try {
      await api.shareWhatsApp({
        number,
        name: waManual.trim() ? waName.trim() : '',
        filters: query,
      });
      flash(`Sent to ${number}`);
      setBox('');
    } catch (err) {
      flash(`Could not send: ${err.message}`);
    }
  }

  const portLabel =
    filters.country.length === 1
      ? `All ports in ${filters.country[0]}`
      : filters.country.length
        ? 'All ports in selected countries'
        : 'All ports';

  return (
    <div className="view active" id="v-finder">
      <div className="wrap">
        {/* One slim strip: every filter on a line, Reset at the end. Wraps
            only when the screen is too narrow to hold it. */}
        <div className="panel fstrip">
          <div className="fctl">
            <label className="lbl" htmlFor="country">Country</label>
            <MultiSelect
              id="country"
              label="Country"
              allLabel="All countries"
              noun="countries"
              options={options.countries}
              value={filters.country}
              onChange={(v) => setFilter('country', v)}
            />
          </div>
          <div className="fctl">
            <label className="lbl" htmlFor="dest">Port</label>
            <MultiSelect
              id="dest"
              label="Port"
              allLabel={portLabel}
              noun="ports"
              options={portNames}
              value={filters.port}
              onChange={(v) => setFilter('port', v)}
            />
          </div>
          <div className="fctl">
            <label className="lbl" htmlFor="car">Carrier</label>
            <select id="car" value={filters.carrier} onChange={(e) => setFilter('carrier', e.target.value)}>
              <option value="">All carriers</option>
              {options.carriers.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="fctl dates">
            <label className="lbl">Departs between</label>
            <div className="pair">
              <input type="date" aria-label="Departs from" value={filters.etd_from} onChange={(e) => setFilter('etd_from', e.target.value)} />
              <span>to</span>
              <input type="date" aria-label="Departs to" value={filters.etd_to} onChange={(e) => setFilter('etd_to', e.target.value)} />
            </div>
          </div>
          <div className="fctl dates">
            <label className="lbl">Arrives between</label>
            <div className="pair">
              <input type="date" aria-label="Arrives from" value={filters.eta_from} onChange={(e) => setFilter('eta_from', e.target.value)} />
              <span>to</span>
              <input type="date" aria-label="Arrives to" value={filters.eta_to} onChange={(e) => setFilter('eta_to', e.target.value)} />
            </div>
          </div>
          {/* .internal as before: Reset was in the internal action row. */}
          <button type="button" className="resetlink internal" onClick={reset}>
            Reset
          </button>
        </div>

        <div className="toolbar">
          <div className="tgroup">
            <div className="count" aria-live="polite">
              {count === null ? (
                '—'
              ) : (
                <>
                  <b>{count}</b> sailing{count === 1 ? '' : 's'}
                  {mode === 'next_per_port' ? ' (next per port)' : ''}
                  {truncated ? ' (first 2000 — narrow the filters)' : ''}
                </>
              )}
            </div>
            <Seg label="Shipment type" options={ROUTING} value={routing} onChange={setRouting} />
            <Seg label="View" options={MODE} value={mode} onChange={setMode} />
            <select className="minisort" aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value)}>
              {SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          <div className="tgroup tactions internal">
            <button type="button" className="btn" onClick={onCopy}>
              Copy list
            </button>
            <a className="btn" href={api.sharePdfUrl(query)} download="sailings.pdf">
              Download
            </a>
            <button type="button" className="btn wa" onClick={openWhatsApp}>
              WhatsApp
            </button>
            <button type="button" className="btn primary" onClick={openEmail}>
              Email these
            </button>
          </div>
        </div>

        {box === 'email' ? (
          <div className="mailbox internal">
            <h4>Email these sailings</h4>
            <div className="mailrow">
              <div className="control">
                <label className="lbl" htmlFor="mailSelect">Saved emails</label>
                <select
                  id="mailSelect"
                  value={mailSelect}
                  onChange={(e) => {
                    setMailSelect(e.target.value);
                    if (e.target.value) setMailTo('');
                  }}
                >
                  <option value="">{mailContacts.length ? '— choose a saved email —' : 'No saved emails yet'}</option>
                  {mailContacts.map((c) => (
                    <option key={c.email} value={c.email}>
                      {c.name ? `${c.name} — ` : ''}
                      {c.email}
                    </option>
                  ))}
                </select>
              </div>
              <div className="control">
                <label className="lbl" htmlFor="to">Or type a new email</label>
                <input
                  type="email"
                  id="to"
                  placeholder="Enter email address"
                  autoComplete="off"
                  autoFocus
                  value={mailTo}
                  onChange={(e) => {
                    setMailTo(e.target.value);
                    if (e.target.value) setMailSelect('');
                  }}
                />
              </div>
            </div>
            {mailTo.trim() ? (
              <div className="mailrow">
                <div className="control">
                  <label className="lbl" htmlFor="mailName">Contact name (optional)</label>
                  <input type="text" id="mailName" placeholder="Saved with the address" autoComplete="off" value={mailName} onChange={(e) => setMailName(e.target.value)} />
                </div>
              </div>
            ) : null}
            <div className="mailrow">
              <button type="button" className="btn primary" onClick={sendMail}>
                Send email
              </button>
              <a className="btn" href={api.sharePdfUrl(query)} target="_blank" rel="noopener noreferrer">
                Preview PDF
              </a>
              <button type="button" className="btn ghost" onClick={() => setBox('')}>
                Close
              </button>
            </div>
            <div className="toast" role="status">{mailToast}</div>
            <div className="hint">Send emails the sailing list directly from our account — one click, no email app. New addresses are saved to your list.</div>
          </div>
        ) : null}

        {box === 'wa' ? (
          <div className="mailbox internal">
            <h4>Send these sailings on WhatsApp (PDF)</h4>
            <div className="mailrow">
              <div className="control">
                <label className="lbl" htmlFor="waSelect">Saved numbers</label>
                <select
                  id="waSelect"
                  value={waSelect}
                  onChange={(e) => {
                    setWaSelect(e.target.value);
                    if (e.target.value) setWaManual('');
                  }}
                >
                  <option value="">{waContacts.length ? '— choose a saved number —' : 'No saved numbers yet'}</option>
                  {waContacts.map((c) => (
                    <option key={c.number} value={c.number}>
                      {c.name ? `${c.name} — ` : ''}
                      {c.number}
                    </option>
                  ))}
                </select>
              </div>
              <div className="control">
                <label className="lbl" htmlFor="waManual">Or type a new number</label>
                <div className="pickrow">
                  <input
                    type="tel"
                    id="waManual"
                    placeholder="Enter WhatsApp number"
                    autoComplete="off"
                    autoFocus
                    value={waManual}
                    onChange={(e) => {
                      setWaManual(e.target.value);
                      if (e.target.value) setWaSelect('');
                    }}
                  />
                  {CAN_PICK_CONTACTS ? (
                    <button type="button" className="btn" onClick={pickContact}>
                      Pick from contacts
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
            {waManual.trim() ? (
              <div className="mailrow">
                <div className="control">
                  <label className="lbl" htmlFor="waName">Contact name (optional)</label>
                  <input type="text" id="waName" placeholder="Saved with the number" autoComplete="off" value={waName} onChange={(e) => setWaName(e.target.value)} />
                </div>
              </div>
            ) : null}
            <div className="mailrow">
              <button type="button" className="btn primary" onClick={sendWhatsApp}>
                Send PDF on WhatsApp
              </button>
              <a className="btn" href={api.sharePdfUrl(query)} target="_blank" rel="noopener noreferrer">
                Preview PDF
              </a>
              <button type="button" className="btn ghost" onClick={() => setBox('')}>
                Close
              </button>
            </div>
            <div className="hint">Applies the filters above, makes a PDF of those sailings, and sends it to the WhatsApp number with a short note. New numbers are saved to your list.</div>
          </div>
        ) : null}

        <div className="list sailtable">
          {loadError ? (
            <div className="empty failed" role="alert">
              <h3>Couldn&apos;t load sailings</h3>
              <div>{loadError}</div>
              <button type="button" className="btn" onClick={() => setRetry((n) => n + 1)}>
                Try again
              </button>
            </div>
          ) : count !== null && sailings.length === 0 ? (
            <div className="empty">
              <h3>No sailings match</h3>
              <div>Try a different country, port, carrier or date range.</div>
            </div>
          ) : sailings.length ? (
            // Scrolls sideways inside its own box on a narrow screen, so the
            // page itself never does.
            <div className="tablebox">
              <table className="sails">
                <thead>
                  <tr>
                    <th scope="col">Vessel</th>
                    <th scope="col">Destination</th>
                    <th scope="col">Type</th>
                    <th scope="col">Departs</th>
                    <th scope="col">Arrives</th>
                    <th scope="col" className="act internal">
                      <span className="sr-only">Enquire</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sailings.map((sailing) => (
                    <SailingRow key={sailing.row_key} sailing={sailing} onEnquire={setEnquiring} />
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
        <div className="foot">Carrier estimates — confirm cut-offs before booking.</div>
      </div>

      {enquiring ? <EnquiryModal sailing={enquiring} onClose={() => setEnquiring(null)} flash={flash} /> : null}
    </div>
  );
}
