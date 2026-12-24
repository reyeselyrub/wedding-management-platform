import { useToast } from '@/context/ToastContext';

/** Copy text with a toast confirmation and a graceful fallback. */
export function useCopy() {
  const toast = useToast();
  return async (text: string, successMessage = 'Copied to clipboard') => {
    try {
      await navigator.clipboard.writeText(text);
      toast(successMessage);
    } catch {
      toast('Couldn’t access the clipboard — please select and copy the text manually.', 'error');
    }
  };
}
