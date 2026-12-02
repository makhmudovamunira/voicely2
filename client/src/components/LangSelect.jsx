import { LANGS } from '../i18n.js';

export default function LangSelect({ value, onChange, className = '' }) {
  return (
    <div className={`lang-select ${className}`} role="radiogroup">
      {LANGS.map((l) => (
        <button
          type="button"
          key={l.code}
          role="radio"
          aria-checked={value === l.code}
          className={value === l.code ? 'active' : ''}
          onClick={() => onChange(l.code)}
        >
          <span className="flag">{l.flag}</span> {l.name}
        </button>
      ))}
    </div>
  );
}
