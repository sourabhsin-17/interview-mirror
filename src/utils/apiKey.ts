const API_KEY_STORAGE_KEY = 'interviewmirror:gemini-api-key:v1';

export function getStoredGeminiKey(): string {
  try {
    return (window.localStorage.getItem(API_KEY_STORAGE_KEY) ?? '').trim();
  } catch {
    return '';
  }
}

export function setStoredGeminiKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) {
      window.localStorage.setItem(API_KEY_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(API_KEY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getApiHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const key = getStoredGeminiKey();
  if (key) {
    headers['x-gemini-api-key'] = key;
  }
  return headers;
}

export function isApiKeyConfigError(message: string | null): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes('gemini_api_key') ||
    lower.includes('api key is not configured') ||
    lower.includes('api access was denied') ||
    lower.includes('verify your gemini_api_key')
  );
}
