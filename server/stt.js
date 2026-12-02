import speechSdk from 'microsoft-cognitiveservices-speech-sdk';
import { config } from './config.js';

// Server-side streaming speech recognition with Azure AI Speech.
// The browser streams 16 kHz mono 16-bit PCM; Azure returns live partial text
// and final phrases. Works in every browser (iPhone included) and recognises
// Uzbek better than browser speech recognition. Needs AZURE_SPEECH_KEY.
// Free tier (F0): 5 audio hours per month.

const sdk = speechSdk.default || speechSdk;
const LOCALES = { uz: 'uz-UZ', ru: 'ru-RU', en: 'en-US', tr: 'tr-TR' };

export function serverSttAvailable() {
  return Boolean(config.tts.azureKey);
}

export function createRecognizer(lang, { onInterim, onPhrase, onError }) {
  const speechConfig = sdk.SpeechConfig.fromSubscription(config.tts.azureKey, config.tts.azureRegion);
  speechConfig.speechRecognitionLanguage = LOCALES[lang] || 'en-US';
  // End a phrase after a short pause so the listener hears it sooner (default is ~1 s+).
  speechConfig.setProperty(sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, '600');
  speechConfig.setProfanity(sdk.ProfanityOption.Raw);

  const format = sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
  const push = sdk.AudioInputStream.createPushStream(format);
  const recognizer = new sdk.SpeechRecognizer(speechConfig, sdk.AudioConfig.fromStreamInput(push));

  recognizer.recognizing = (_s, e) => onInterim?.(e.result.text || '');
  recognizer.recognized = (_s, e) => {
    if (e.result.reason === sdk.ResultReason.RecognizedSpeech && e.result.text) onPhrase?.(e.result.text);
  };
  recognizer.canceled = (_s, e) => {
    if (e.reason === sdk.CancellationReason.Error) onError?.(e.errorDetails || 'recognition error');
  };
  let closed = false;
  // If Azure cannot be reached (bad key, network), fall back instead of hanging silently.
  let started = false;
  recognizer.sessionStarted = () => { started = true; };
  const watchdog = setTimeout(() => { if (!started && !closed) onError?.('Azure Speech did not respond'); }, 7000);
  recognizer.startContinuousRecognitionAsync(() => {}, (err) => onError?.(String(err)));

  return {
    lang,
    write(chunk) {
      if (closed) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      push.write(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(watchdog);
      try { push.close(); } catch { /* ignore */ }
      recognizer.stopContinuousRecognitionAsync(
        () => recognizer.close(),
        () => recognizer.close(),
      );
    },
  };
}
