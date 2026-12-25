import type { Lang } from '../types';

interface LanguageToggleProps {
  lang: Lang;
  onChange: (lang: Lang) => void;
}

export function LanguageToggle({ lang, onChange }: LanguageToggleProps) {
  return (
    <div class="lang-toggle" role="group" aria-label="Language toggle">
      <button
        id="lang-btn-en"
        class={`lang-btn ${lang === 'en' ? 'active' : ''}`}
        onClick={() => onChange('en')}
      >
        EN
      </button>
      <button
        id="lang-btn-ko"
        class={`lang-btn ${lang === 'ko' ? 'active' : ''}`}
        onClick={() => onChange('ko')}
      >
        한국어
      </button>
    </div>
  );
}
