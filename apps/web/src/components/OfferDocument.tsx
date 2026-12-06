/**
 * Angebot als Dokument (Briefkopf, Positionen, Summen, Aufbauplan).
 * Wird intern, über den Freigabelink und beim Drucken („Als PDF speichern") genutzt.
 */
import type { OfferSnapshot } from '@vp/shared';
import { enclosureLabel } from '@vp/shared';
import { DistributionDrawing } from './DistributionDrawing';
import { MeterCabinetDrawing } from './MeterCabinetDrawing';
import { fmtEur, fmtHours, fmtIsoDate, fmtMoney, fmtNum } from '../format';

export function OfferDocument({ s }: { s: OfferSnapshot }) {
  const c = s.company;
  const r = s.calculation;
  const addr = (x: { name: string; street: string; zip: string; city: string }) =>
    [x.name, x.street, [x.zip, x.city].filter(Boolean).join(' ')].filter(Boolean);
  return (
    <article className="offer-doc">
      <header className="offer-head">
        <div className="offer-sender">
          {c.logo ? <img src={c.logo} alt={c.name} className="offer-logo" /> : <div className="offer-company">{c.name}</div>}
          <div className="small muted">{[c.name, c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="offer-meta small">
          <div><span>Angebot</span><b>{s.number}</b></div>
          <div><span>Datum</span>{fmtIsoDate(s.date)}</div>
          <div><span>gültig bis</span>{fmtIsoDate(s.validUntil)}</div>
          <div><span>Projekt</span>{s.project.number}</div>
        </div>
      </header>

      <div className="offer-address">
        {addr(s.customer).map((l) => <div key={l}>{l}</div>)}
      </div>

      <h2 className="offer-title">{s.title}</h2>
      {s.project.objectName && <p className="muted">Objekt: {s.project.objectName}</p>}
      <p className="pre">{s.intro}</p>

      <table className="offer-table">
        <thead>
          <tr><th>Pos.</th><th className="right">Menge</th><th>Bezeichnung</th><th className="right">EP €</th><th className="right">GP €</th></tr>
        </thead>
        <tbody>
          {r.positions.map((p, i) => (
            <tr key={p.key}>
              <td>{i + 1}</td>
              <td className="right nowrap">{fmtNum(p.qty)} {p.unit}</td>
              <td>
                {p.name}
                {(p.manufacturer || p.articleNumber) && <div className="small muted">{[p.manufacturer, p.manufacturerNumber].filter(Boolean).join(' ')}</div>}
                {p.kind === 'labor' && p.detail && <div className="small muted">{p.detail}</div>}
              </td>
              <td className="right">{p.salesPrice != null ? fmtMoney(p.salesPrice) : '–'}</td>
              <td className="right">{p.salesPrice != null ? fmtMoney(p.total) : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <table className="offer-sums">
        <tbody>
          {r.discount > 0 && <tr><td>Zwischensumme</td><td className="right">{fmtEur(r.subtotal)}</td></tr>}
          {r.discount > 0 && <tr><td>abzüglich {fmtNum(r.discountPercent)} % Rabatt</td><td className="right">−{fmtEur(r.discount)}</td></tr>}
          <tr><td>Summe netto</td><td className="right">{fmtEur(r.net)}</td></tr>
          <tr><td>zzgl. {fmtNum(r.vatPercent)} % MwSt.</td><td className="right">{fmtEur(r.vat)}</td></tr>
          <tr className="grand"><td>Gesamtbetrag</td><td className="right">{fmtEur(r.gross)}</td></tr>
        </tbody>
      </table>
      {r.labor.mode === 'included'
        ? <p className="small muted">Die Einheitspreise enthalten Montage und Verdrahtung.</p>
        : <p className="small muted">Enthaltene Arbeitszeit: {fmtHours(r.labor.hours)}.</p>}

      <p className="pre">{s.closing}</p>
      <p>Mit freundlichen Grüßen<br />{c.name}</p>

      {s.plan.enclosure && s.plan.devices.length > 0 && (
        <section className="offer-plan">
          <h3>Aufbauplan</h3>
          <p className="small muted">{enclosureLabel(s.plan.enclosure)} · {s.plan.devices.length} Geräte</p>
          {s.plan.distributionType === 'zs' && s.plan.meterCabinet && <MeterCabinetDrawing plan={s.plan} mc={s.plan.meterCabinet} />}
              <DistributionDrawing plan={s.plan} readOnly />
        </section>
      )}

      <footer className="offer-foot small muted">
        {c.offerFooter && <p className="pre">{c.offerFooter}</p>}
        <div>{[c.phone && `Tel. ${c.phone}`, c.email, c.web].filter(Boolean).join(' · ')}</div>
        <div>{[c.taxId && `USt-IdNr./St.-Nr. ${c.taxId}`, c.bank].filter(Boolean).join(' · ')}</div>
      </footer>
    </article>
  );
}
