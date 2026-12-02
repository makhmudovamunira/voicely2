import { langInfo } from './i18n.js';

const Recognition = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);

export const canRecognize = Boolean(Recognition);
export const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;

/** Start speech-to-text in the given language. Returns a stop() function. */
export function startRecognition(lang, { onText, onEnd, onError }) {
  const rec = new Recognition();
  rec.lang = langInfo(lang).speech;
  rec.interimResults = true;
  rec.continuous = true;
  let finalText = '';
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    onText((finalText + interim).trim());
  };
  rec.onerror = (e) => onError?.(e.error);
  rec.onend = () => onEnd?.();
  rec.start();
  return () => rec.stop();
}

/** Read text aloud in the given language using the browser's voices. */
export function speak(text, lang) {
  if (!canSpeak) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const code = langInfo(lang).speech;
  u.lang = code;
  const voice = window.speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith(code.slice(0, 2)));
  if (voice) u.voice = voice;
  window.speechSynthesis.speak(u);
}
