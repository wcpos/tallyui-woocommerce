import { useEffect, useRef, useState } from 'react';
import type { TextInputProps } from 'react-native';
import { readScanSettings } from './scan-settings';
import { createWedgeDetector } from './wedge';

/** Tells a scanner's burst in a text box from typing. It only listens: the keys fill the box as usual. */
export function useBoxScan() {
  /** The keys of the last burst, when it was a scan. */
  const last = useRef('');
  const [detector] = useState(() => createWedgeDetector(() => {}, { getSettings: readScanSettings, onAttempt: ({ raw, result }) => { last.current = result === 'scan' ? raw : ''; } }));
  useEffect(() => () => detector.reset(), [detector]);
  const onKeyPress: TextInputProps['onKeyPress'] = ({ nativeEvent }) => {
    const { key, ctrlKey, metaKey, altKey } = nativeEvent as typeof nativeEvent & Partial<KeyboardEvent>;
    // A browser's autofill can fire a keydown with no key.
    if (typeof key === 'string' && !ctrlKey && !metaKey && !altKey) detector.key(key);
  };
  /** Whether the box's text still ends with the scan. Asking forgets it: a scan counts for one Enter. */
  const scanned = (text: string) => { const scan = last.current; last.current = ''; return scan !== '' && text.endsWith(scan); };
  return { onKeyPress, scanned };
}
