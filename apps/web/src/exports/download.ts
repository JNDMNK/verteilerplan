/** Datei im Browser speichern (auch iOS Safari ab 13) */
export function saveBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function saveText(name: string, text: string, mime: string) {
  saveBlob(name, new Blob([text], { type: `${mime};charset=utf-8` }));
}

/** PDF-Modul erst bei Bedarf laden */
export const loadPdf = () => import('./pdf');
