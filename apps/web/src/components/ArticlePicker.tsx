/** Auswahl eines Artikels aus dem Stamm (Suche, optional nach Typ gefiltert). */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ARTICLE_KIND_LABELS, type Article, type ArticleKind } from '@vp/shared';
import { get } from '../api';
import { useAuth } from '../auth';
import { ErrorBox, Modal } from './ui';
import { fmtEur } from '../format';
import { attributeSummary } from '../pages/ArticlesPage';

export function ArticlePicker({ open, kind, title = 'Artikel wählen', onPick, onAuto, onClose, currentId }: {
  open: boolean;
  kind?: ArticleKind;
  title?: string;
  currentId?: string;
  onPick: (a: Article) => void;
  /** „automatisch zuordnen" anbieten */
  onAuto?: () => void;
  onClose: () => void;
}) {
  const { me } = useAuth();
  const ek = !!me?.permissions.pricesPurchase;
  const [q, setQ] = useState('');
  const [allKinds, setAllKinds] = useState(!kind);
  const list = useQuery({
    queryKey: ['articles', q, allKinds ? '' : kind ?? '', false],
    queryFn: () => get<Article[]>(`/api/articles?q=${encodeURIComponent(q)}&kind=${allKinds ? '' : kind ?? ''}&limit=200`),
    enabled: open,
    placeholderData: (prev) => prev,
  });
  return (
    <Modal title={title} open={open} onClose={onClose} footer={
      <>
        {onAuto && <button className="btn" style={{ marginRight: 'auto' }} onClick={onAuto}>Automatisch zuordnen</button>}
        <button className="btn" onClick={onClose}>Abbrechen</button>
      </>
    }>
      <div className="form-grid">
        <input type="search" placeholder="Suchen …" value={q} onChange={(e) => setQ(e.target.value)} autoFocus aria-label="Artikel suchen" />
        {kind && (
          <label className="check small">
            <input type="checkbox" checked={allKinds} onChange={(e) => setAllKinds(e.target.checked)} /> auch andere Typen als „{ARTICLE_KIND_LABELS[kind]}" zeigen
          </label>
        )}
        <ErrorBox error={list.error} />
        <ul className="pick-list">
          {list.data?.map((a) => (
            <li key={a.id}>
              <button type="button" className={a.id === currentId ? 'on' : ''} onClick={() => onPick(a)}>
                <span>
                  <strong>{a.name}</strong>
                  <span className="muted small">{[a.number, a.manufacturer, attributeSummary(a)].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="right small">
                  {ek && a.purchasePrice != null && <span className="muted">EK {fmtEur(a.purchasePrice / (a.priceUnit || 1))}<br /></span>}
                  {a.salesPrice != null ? fmtEur(a.salesPrice) : '–'}
                </span>
              </button>
            </li>
          ))}
          {list.data?.length === 0 && <li className="muted">Keine passenden Artikel. Im Artikelstamm anlegen oder importieren.</li>}
        </ul>
      </div>
    </Modal>
  );
}
