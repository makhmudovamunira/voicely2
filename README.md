# Voicely

**O'z tilingizda gapiring. Suhbatdoshingiz o'z tilida eshitadi.**

Voicely: jonli tarjima qiluvchi qo'ng'iroqlar platformasi. Masalan, o'zbek va ingliz suhbatlashmoqda: o'zbek o'zbekcha gapiradi, ingliz uni inglizcha ovozda eshitadi. Ingliz inglizcha javob beradi, o'zbek uni o'zbekcha ovozda eshitadi.

![Voicely](docs/auth.png)

## Qanday ishlaydi

```
Gapiruvchi (o'zbekcha)  →  brauzer nutqni matnga aylantiradi
                        →  server tarjima qiladi (har bir tinglovchi tiliga)
                        →  tinglovchi o'z tilida ovozni eshitadi (neyron ovoz)
```

Har bir jumla gapirib bo'lingach (qisqa pauzadan keyin) taxminan 1–2 soniyada yetib boradi. Ekranda ham matn ko'rinadi.

**Ikki rejim:**
- **Azure kaliti bilan (eng yaxshi):** mikrofon ovozi jonli oqim bo'lib serverga boradi, Azure AI Speech uni matnga aylantiradi (o'zbekcha aniqroq, iPhone va barcha brauzerlarda ishlaydi), tarjima qilinadi, server tayyor ovozni tinglovchiga matn bilan birga yuboradi.
- **Kalitsiz:** nutqni brauzer taniydi (faqat Chrome/Edge), qolgani xuddi shunday.

Shovqindan chiqqan begona sonlar va belgilar ("1", "2 3") suhbatga yozilmaydi va o'qilmaydi.

## Imkoniyatlar

- 📞 **Ikki kishilik qo'ng'iroq:** chaqirish, qabul qilish, rad etish, tugatish
- 👥 **Guruh qo'ng'irog'i:** taklif havolasi orqali guruhga qo'shilish; har kim hammani o'z tilida eshitadi
- 🌐 **4 til:** o'zbek, rus, ingliz, turk (interfeys ham)
- 🗣️ **Neyron ovozlar**, o'zbekcha bilan birga (Madina / Sardor), ayol yoki erkak ovozini tanlash mumkin
- 🎧 **Quloqchin rejimi:** quloqchinsiz tarjima eshitilayotganda mikrofon to'xtab turadi (aks-sado bo'lmasligi uchun)
- 📝 Suhbat matni qo'ng'iroq paytida ham, keyin ham saqlanadi
- ✉️ Email orqali ro'yxatdan o'tish va tasdiqlash kodi
- 🟢 Kim onlayn ekanini ko'rsatish

## Muhim: brauzer talablari

- **Gapirish uchun Google Chrome yoki Microsoft Edge kerak** (kompyuter yoki Android). Nutqni tanish brauzerning o'zida bepul ishlaydi.
- iPhone'da (Safari) va Firefox'da hozircha faqat eshitish mumkin. Kelajakda serverda nutqni tanish (Azure) qo'shilsa, hamma joyda ishlaydi.
- Qo'ng'iroq qabul qilish uchun suhbatdosh saytni ochib turgan bo'lishi kerak.
- Sayt **https** orqali ochilishi kerak (Render buni o'zi beradi), aks holda mikrofon ishlamaydi.

## Tarjima sozlamalari

Server quyidagi xizmatlarni navbat bilan sinaydi; birinchi ishlagani ishlatiladi:

| Xizmat | Narxi | Izoh |
|---|---|---|
| **Azure AI Translator** (tavsiya) | Oyiga 2 000 000 belgigacha bepul | `AZURE_TRANSLATOR_KEY` va `AZURE_TRANSLATOR_REGION` |
| Google Cloud Translation | Oyiga 500 000 belgigacha bepul (karta kerak) | `GOOGLE_TRANSLATE_API_KEY` |
| Microsoft Edge tarjimoni | Bepul, kalitsiz | Norasmiy |
| Google bepul endpoint, MyMemory | Bepul, kalitsiz | Server IP manzillaridan ko'pincha bloklanadi |

Agar server tarjima qila olmasa, tinglovchining brauzeri o'zi tarjima qiladi. Bu ham bo'lmasa, jumla noto'g'ri tilda o'qilmaydi, ekranda ogohlantirish chiqadi.

**Tekshirish:** `https://SIZNING-SAYT/api/diag` sahifasi qaysi tarjima va ovoz xizmati ishlayotganini ko'rsatadi.

**Azure kalitlarini olish (bitta hisob ikkalasi uchun):** https://portal.azure.com → "Create a resource" →
1. **Translator** (Pricing tier: **F0 Free**, region: West Europe) → Keys and Endpoint → `AZURE_TRANSLATOR_KEY`, `AZURE_TRANSLATOR_REGION=westeurope`
2. **Speech service** (Pricing tier: **F0 Free**, region: West Europe) → Keys and Endpoint → `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION=westeurope`

So'ng Render → xizmatingiz → **Environment** → shu kalitlarni qo'shing → **Save**. Render o'zi qayta ishga tushadi.

## Ovoz (TTS) sozlamalari

| Variant | Narxi | Izoh |
|---|---|---|
| Microsoft Edge ovozlari (standart) | Bepul, kalitsiz | Avtomatik ishlaydi. Norasmiy xizmat, Microsoft istalgan payt cheklashi mumkin |
| **Azure AI Speech** (tavsiya) | Oyiga 500 000 belgigacha bepul | Ishonchli. `AZURE_SPEECH_KEY` va `AZURE_SPEECH_REGION` ni kiriting |
| Brauzer ovozi (zaxira) | Bepul | Yuqoridagilar ishlamasa. Ko'p qurilmalarda o'zbek ovozi yo'q, shuning uchun turkcha ovoz o'qiydi |

Azure kalitini olish: https://portal.azure.com → "Speech service" yarating (Free F0 tarifi) → **Keys and Endpoint** bo'limidan kalit va regionni Render → Environment ga qo'shing.

## Jonli ovoz (telefondagidek)

Qo'ng'iroq ulangan zahoti suhbatdoshning **o'z ovozi** jonli eshitiladi (WebRTC, to'g'ridan-to'g'ri qurilmadan qurilmaga). Tarjima ovozi bir lahzadan keyin uning ustidan, balandroq eshitiladi. Tarjima o'qilayotganda asl ovoz pasayadi. 🗣️ tugmasi asl ovozni o'chiradi yoki yoqadi.

- Ko'p tarmoqlarda qo'shimcha sozlash kerak emas (Google STUN serveri ishlatiladi).
- Ba'zi mobil operatorlar va ofis tarmoqlarida to'g'ridan-to'g'ri ulanish bo'lmaydi ("jonli ovoz ulanmadi" chiqadi, tarjima esa ishlayveradi). Bunday holda TURN server kerak: `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` (masalan, Metered.ca bepul tarifi).
- Quloqchinsiz gaplashganda tarjima yoki suhbatdosh ovozi karnaydan chiqayotgan paytda eshitilgan "gaplar" yuborilmaydi, shunda begona so'zlar suhbatga qo'shilmaydi. Eng toza natija uchun quloqchin taqing.

**Brauzerda sinash:** `npm run build`, keyin `npm run test:e2e` (PostgreSQL kerak): ikki va uch Chromium oynasi orasida haqiqiy qo'ng'iroq qilib, jonli ovoz va tarjimani tekshiradi.

## Texnologiyalar

| Qism | Texnologiya |
|---|---|
| Frontend | React + Vite |
| Backend | Node.js, Express, Socket.IO |
| Ma'lumotlar bazasi | PostgreSQL |
| Nutqni tanish | Brauzerning Web Speech API (Chrome, Edge) |
| Tarjima | Google Translate (API kaliti bilan yoki bepul endpoint), zaxira sifatida MyMemory |
| Ovoz | Azure AI Speech yoki Microsoft Edge neyron ovozlari, zaxira sifatida brauzer ovozi |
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
  calls.js       jonli qo'ng'iroqlar: chaqirish, qabul, tarjima va yetkazish
  tts.js         matnni ovozga aylantirish (Azure, Edge)
  chat.js        kontaktlar, guruhlar, suhbat matni, taklif havolalari
  translate.js   tarjima provayderlari va zaxira
  mail.js        email yuborish
  db.js          PostgreSQL va jadval sxemasi
  test/          avtomatik testlar
client/src/
  components/    ekranlar (kirish, kontaktlar, qo'ng'iroq, taklif, sozlamalar)
  i18n.js        interfeys matnlari 4 tilda
  voice.js       nutqni tanish, tarjimani ovozda o'qish, qo'ng'iroq ohangi
```

## Keyingi bosqichlar

1. Serverda nutqni tanish (Azure Speech) — iPhone va Firefox'da ham gapirish uchun
2. Suhbatdoshning asl ovozini ham past ovozda eshittirish (WebRTC)
3. Saytni yopib qo'ysa ham qo'ng'iroq kelishi uchun push-bildirishnomalar
4. Mobil ilova (React Native / Expo)
5. Obuna va to'lovlar (Click, Payme)
