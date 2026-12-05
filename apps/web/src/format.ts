export const fmtDate = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–';

export const fmtDateTime = (s: string | number | null | undefined) =>
  s ? new Date(s).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–';

export const fmtEur = (n: number) => n.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

export const fmtNum = (n: number, digits = 2) => n.toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: digits });
export const fmtHours = (h: number) => `${h.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Std`;
/** ISO-Datum (JJJJ-MM-TT) ohne Zeitzonen-Verschiebung */
export const fmtIsoDate = (s: string | null | undefined) => {
  if (!s) return '–';
  const [y, m, d] = s.slice(0, 10).split('-');
  return `${d}.${m}.${y}`;
};
/** Betrag mit genau zwei Nachkommastellen, ohne €-Zeichen (Angebotsspalten) */
export const fmtMoney = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
