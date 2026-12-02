# Voicely

**O'z tilingizda yozing. Do'stingiz o'z tilida o'qiydi.**

Voicely: avtomatik tarjima qiluvchi messenjer platformasi. Har bir foydalanuvchi o'z tilini tanlaydi va barcha xabarlarni shu tilda ko'radi.

![Voicely](docs/auth.png)

## Imkoniyatlar (MVP)

- 🌐 **4 til:** o'zbek, rus, ingliz, turk. Interfeys ham, tarjima ham shu tillarda.
- ✉️ **Email orqali ro'yxatdan o'tish** va 6 xonali tasdiqlash kodi
- 👤 **Ikki kishilik suhbat:** email orqali topish yoki shaxsiy taklif havolasi
- 👥 **Guruh suhbati:** taklif havolasi orqali qo'shilish (7 kun amal qiladi)
- ⚡ **Real vaqt:** xabarlar darhol yetib boradi, "yozmoqda…" ko'rsatkichi
- 🔁 Har bir xabarda **asl matnni ko'rish** tugmasi
- 🎤 **Ovoz bilan yozish** va 🔊 **xabarni o'qib berish** (brauzer imkoniyatlari orqali, bepul)
- 📱 Telefonda ham, kompyuterda ham qulay; qorong'i rejim

## Texnologiyalar

| Qism | Texnologiya |
|---|---|
| Frontend | React + Vite |
| Backend | Node.js, Express, Socket.IO |
| Ma'lumotlar bazasi | PostgreSQL |
| Tarjima | Google Translate (API kaliti bilan yoki bepul endpoint), zaxira sifatida MyMemory |
| Email | SMTP (Gmail yoki Brevo) |

## Kompyuterda ishga tushirish

Kerak: Node.js 20+ va PostgreSQL.

```bash
git clone https://github.com/makhmudovamunira/voicely2.git
cd voicely2
cp .env.example .env        # DATABASE_URL ni o'zingizniki bilan almashtiring
npm install
npm run build               # frontendni yig'adi
npm start                   # http://localhost:3000
```

Frontend ustida ishlayotganda ikkita terminal oching: `npm run dev` (server) va `npm run dev:client` (http://localhost:5173).

Testlar: `npm test` (PostgreSQL kerak, tarjima "mock" rejimda ishlaydi).

## Bepul deploy: Render + Neon

**Nega aynan shu juftlik:** Render WebSocket (real vaqt chat) ni bepul qo'llab-quvvatlaydi va GitHub'dan avtomatik deploy qiladi. Neon esa muddatsiz bepul PostgreSQL beradi (Render'ning o'z bepul bazasi 30 kundan keyin o'chadi).

### 1. Ma'lumotlar bazasi (Neon)
1. https://neon.tech da GitHub orqali ro'yxatdan o'ting.
2. **Create project** → nomi `voicely`, region: **Frankfurt (eu-central-1)**.
3. **Connection string** ni nusxalang (`postgresql://...neon.tech/neondb?sslmode=require`).

### 2. Sayt (Render)
1. https://render.com da GitHub orqali ro'yxatdan o'ting.
2. **New → Blueprint** → `voicely2` reposini tanlang. Render `render.yaml` faylini o'zi o'qiydi.
3. `DATABASE_URL` maydoniga Neon'dan olgan manzilni qo'ying. Qolgan maydonlarni hozircha bo'sh qoldirsa bo'ladi.
4. **Apply** ni bosing. 3–5 daqiqada sayt `https://voicely-xxxx.onrender.com` manzilida ochiladi.

Har safar GitHub'ga yangi kod yuklanganda Render avtomatik qayta deploy qiladi.

### 3. Email tasdiqlashni yoqish (ixtiyoriy, lekin tavsiya etiladi)
SMTP sozlanmaguncha foydalanuvchilar email tasdiqlashsiz ro'yxatdan o'tadi. Yoqish uchun Render → **Environment** bo'limiga qo'shing:

**Gmail orqali** (eng oson): Google hisobida 2 bosqichli himoyani yoqing, so'ng https://myaccount.google.com/apppasswords da "App password" yarating.
```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=sizning@gmail.com
SMTP_PASS=16 xonali app password
```
**Brevo orqali** (kuniga 300 ta email bepul): https://brevo.com → SMTP & API bo'limidan login va kalitni oling, `SMTP_HOST=smtp-relay.brevo.com`, `SMTP_PORT=587`.

### Bepul tarifning cheklovlari
- Render bepul serveri 15 daqiqa ishlatilmasa "uxlab qoladi" va birinchi ochilishda ~1 daqiqa kutiladi. Buni oldini olish uchun https://cron-job.org da har 10 daqiqada `https://SIZNING-SAYT.onrender.com/api/health` manzilini ochadigan vazifa yarating.
- Bepul Google tarjima endpointi ko'p so'rovda cheklanishi mumkin. Foydalanuvchilar ko'paygach, Google Cloud'da **Translation API** kalitini oling (oyiga 500 000 belgi bepul) va `GOOGLE_TRANSLATE_API_KEY` ga qo'ying.

### Muqobil: Koyeb
Repoda `Dockerfile` bor, shuning uchun Koyeb'da ham ishlaydi: **Create Web Service → GitHub → voicely2 → Builder: Dockerfile**, port `3000`, va yuqoridagi muhit o'zgaruvchilarini qo'shing (`JWT_SECRET` ni o'zingiz yozing, `APP_URL` ga Koyeb bergan manzilni qo'ying).

## Loyiha tuzilmasi

```
server/
  index.js       API yo'llari va Socket.IO
  auth.js        ro'yxatdan o'tish, kirish, email kodi
  chat.js        suhbatlar, xabarlar, taklif havolalari
  translate.js   tarjima provayderlari va zaxira
  mail.js        email yuborish
  db.js          PostgreSQL va jadval sxemasi
  test/          avtomatik testlar
client/src/
  components/    ekranlar (kirish, chat, taklif, sozlamalar)
  i18n.js        interfeys matnlari 4 tilda
  voice.js       ovoz bilan yozish va o'qib berish
```

## Keyingi bosqichlar

1. Ovozli xabarlar (yozib yuborish → matnga aylantirish → tarjima → o'qib berish), fayllar Cloudflare R2'da
2. Rasm va fayl yuborish
3. 1-ga-1 ovozli qo'ng'iroq jonli tarjima subtitrlari bilan (LiveKit)
4. Mobil ilova (React Native / Expo)
5. Obuna va to'lovlar (Click, Payme)
