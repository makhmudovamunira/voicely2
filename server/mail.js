import nodemailer from 'nodemailer';
import { config } from './config.js';

export const mailEnabled = Boolean(config.smtp.host && config.smtp.user && config.smtp.pass);

const transporter = mailEnabled
  ? nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.port === 465,
      auth: { user: config.smtp.user, pass: config.smtp.pass },
    })
  : null;

const SUBJECTS = {
  uz: 'Voicely: tasdiqlash kodi',
  ru: 'Voicely: код подтверждения',
  en: 'Voicely: your verification code',
  tr: 'Voicely: doğrulama kodu',
};

const BODIES = {
  uz: (code) => `Voicely'ga xush kelibsiz! Tasdiqlash kodingiz: ${code}\nKod 15 daqiqa amal qiladi.`,
  ru: (code) => `Добро пожаловать в Voicely! Ваш код подтверждения: ${code}\nКод действует 15 минут.`,
  en: (code) => `Welcome to Voicely! Your verification code is: ${code}\nThe code is valid for 15 minutes.`,
  tr: (code) => `Voicely'ye hoş geldiniz! Doğrulama kodunuz: ${code}\nKod 15 dakika geçerlidir.`,
};

export async function sendVerificationCode(email, code, lang = 'uz') {
  const subject = SUBJECTS[lang] || SUBJECTS.uz;
  const text = (BODIES[lang] || BODIES.uz)(code);
  if (!transporter) {
    console.log(`[mail] SMTP sozlanmagan. ${email} uchun kod: ${code}`);
    return;
  }
  await transporter.sendMail({
    from: `Voicely <${config.smtp.from}>`,
    to: email,
    subject,
    text,
    html: `<div style="font-family:sans-serif;font-size:16px">${text.replace(/\n/g, '<br>').replace(code, `<b style="font-size:28px;letter-spacing:4px">${code}</b>`)}</div>`,
  });
}
