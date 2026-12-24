/** Trigger a client-side file download for generated content (ICS, CSV, XLSX). */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give Safari a moment before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const downloadText = (text: string, filename: string, mime: string) =>
  downloadBlob(new Blob([text], { type: `${mime};charset=utf-8` }), filename);

/**
 * Open a generated calendar (.ics) file so mobile OSes hand it off directly to
 * the native Calendar app (Apple Calendar Quick Look sheet on iOS/iPadOS, or
 * the system .ics handler / download fallback on Android and other browsers).
 */
export function openCalendarFile(text: string, filename: string, preferInlinePreview: boolean) {
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  if (!preferInlinePreview) {
    a.download = filename;
  }
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Allow mobile browsers extra time to hand off the blob to the OS calendar sheet.
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
