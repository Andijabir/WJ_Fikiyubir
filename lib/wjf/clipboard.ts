export function copyTextSafely(value: string): void {
  let copied = false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    copied = document.execCommand('copy');
    textarea.remove();
  } catch {
    copied = false;
  }

  try {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value).catch(() => {
        if (!copied) {
          // Best effort in sandboxed environments
        }
      });
    }
  } catch {
    // Ignore clipboard API unavailability
  }
}
