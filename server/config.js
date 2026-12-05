import 'dotenv/config';

const isProd = process.env.NODE_ENV === 'production';

if (isProd && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET muhit o\'zgaruvchisi production rejimida majburiy');
}

export const config = {
  isProd,
  port: Number(process.env.PORT) || 3000,
  databaseUrl: process.env.DATABASE_URL || 'postgres://voicely:voicely@localhost:5432/voicely',
  jwtSecret: process.env.JWT_SECRET || 'dev-secret-change-me',
  appUrl: (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${Number(process.env.PORT) || 3000}`).replace(/\/$/, ''),
  smtp: {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
  },
  tts: {
    provider: process.env.TTS_PROVIDER || 'auto',
    azureKey: process.env.AZURE_SPEECH_KEY,
    azureRegion: process.env.AZURE_SPEECH_REGION || 'westeurope',
  },
  // WebRTC servers for the live voice. STUN finds a direct path; on strict networks
  // (some mobile operators, offices) a TURN relay is needed: set TURN_URL,
  // TURN_USERNAME and TURN_CREDENTIAL (e.g. a free Metered or Twilio account).
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    ...(process.env.TURN_URL ? [{
      urls: process.env.TURN_URL.split(',').map((u) => u.trim()).filter(Boolean),
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL,
    }] : []),
  ],
  translate: {
    provider: process.env.TRANSLATE_PROVIDER || 'auto',
    googleApiKey: process.env.GOOGLE_TRANSLATE_API_KEY,
    azureKey: process.env.AZURE_TRANSLATOR_KEY,
    azureRegion: process.env.AZURE_TRANSLATOR_REGION || process.env.AZURE_SPEECH_REGION || 'westeurope',
    myMemoryEmail: process.env.MYMEMORY_EMAIL,
  },
};

// The four supported languages. Uzbek is first and is the default.
export const LANGUAGES = ['uz', 'ru', 'en', 'tr'];
export const DEFAULT_LANGUAGE = 'uz';

export function isLanguage(value) {
  return LANGUAGES.includes(value);
}
