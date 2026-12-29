import { FormEvent, useEffect, useRef, useState } from 'react';
import { ExternalLink, KeyRound, Trash2, X } from 'lucide-react';
import { getStoredGeminiKey, setStoredGeminiKey } from '../utils/apiKey';

interface ApiKeyModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
}

export function ApiKeyModal({ isOpen, onClose, onSaved }: ApiKeyModalProps) {
  const [value, setValue] = useState('');
  const [hasExisting, setHasExisting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const existing = getStoredGeminiKey();
    setValue(existing);
    setHasExisting(Boolean(existing));
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setStoredGeminiKey(value);
    onSaved();
    onClose();
  }

  function handleClear() {
    setStoredGeminiKey('');
    setValue('');
    setHasExisting(false);
    onSaved();
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-key-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-white/15 bg-[#121126] p-6 text-[#E6EDF7] shadow-[0_24px_60px_rgba(0,0,0,0.75)]">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#67E8F9]/40 bg-[#67E8F9]/10 text-[#67E8F9]">
              <KeyRound className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 id="api-key-modal-title" className="font-display text-base font-extrabold text-white">
                Gemini API Key
              </h2>
              <p className="text-xs text-slate-400">
                Stored only in your browser&apos;s localStorage
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close API key settings"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-slate-300">
          If the hosted server does not have <code className="text-[#67E8F9]">GEMINI_API_KEY</code>{' '}
          configured in Vercel Environment Variables, you can paste your own Gemini API key below to
          run evaluations and custom role generation immediately.
        </p>

        <a
          href="https://aistudio.google.com/apikey"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-[#3DDBA6] hover:underline"
        >
          <span>Get a free Gemini API key in Google AI Studio</span>
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label htmlFor="gemini-api-key-input" className="sr-only">
              Gemini API Key
            </label>
            <input
              ref={inputRef}
              id="gemini-api-key-input"
              type="password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="AIzaSy..."
              autoComplete="off"
              className="w-full rounded-xl border border-white/20 bg-[#0B0A16] px-3.5 py-2.5 font-mono-tabular text-sm text-white placeholder:text-slate-500 focus:border-[#67E8F9] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            {hasExisting ? (
              <button
                type="button"
                onClick={handleClear}
                className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/20"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Remove Key</span>
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-full border border-white/20 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-full bg-[#DDEB6B] px-5 py-2 text-xs font-extrabold text-[#14163F] hover:bg-[#67E8F9] transition-colors"
              >
                Save Key
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
