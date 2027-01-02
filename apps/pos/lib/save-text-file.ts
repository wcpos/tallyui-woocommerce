// Chrome and Edge only, and not in TypeScript's DOM types.
type SaveFilePicker = (options: { suggestedName: string }) =>
  Promise<{ createWritable(): Promise<{ write(text: string): Promise<void>; close(): Promise<void> }> }>;

/**
 * Saves a text as a file. `saved` only when the browser says the file is written; after `downloaded` nobody knows whether
 * it was kept. Call it from the press itself: the picker is refused once anything was awaited.
 */
export async function saveTextFile(name: string, text: string): Promise<'saved' | 'cancelled' | 'downloaded' | 'unavailable'> {
  if (typeof document === 'undefined') return 'unavailable';
  const { showSaveFilePicker } = window as { showSaveFilePicker?: SaveFilePicker };
  if (showSaveFilePicker) {
    let picked = false;
    try {
      const handle = await showSaveFilePicker.call(window, { suggestedName: name });
      picked = true;
      const file = await handle.createWritable();
      await file.write(text);
      await file.close();
      return 'saved';
    } catch (error) {
      if (!picked && (error as Error | undefined)?.name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return 'downloaded';
}
