# حضور — التطبيق (Node + Express + SQLite/Postgres)

دي الحزمة اللي بتشتغل على السيرفر: `npm install` ثم `npm start`، وبتفتح على <http://localhost:3000>.

**الدليل الكامل في ملف [`../README.md`](../README.md)** — الأدوار والصلاحيات، البوابات التلاتة، حسابات الموظفين،
استيراد كشف الطلاب، الخصوصية والرقم القومي، الكود المتجدد، قفل الأجهزة، النشر على Render، ومتغيّرات البيئة.

## باختصار

```bash
npm install
npm start
```

| البوابة | المستخدم | كلمة المرور |
| --- | --- | --- |
| شئون الطلاب | `123456789` | `123456789` |
| عضو هيئة التدريس | `123456789` | `123456789` |
| طالب | الرقم الجامعي `123456789` | الرقم القومي `123456789` |
| مدير النظام | `admin` | من `ADMIN_PASSWORD` |

الحسابات التجريبية معلّمة «تجريبي» في لوحة المدير وبتتحذف بضغطة واحدة (ومش بترجع بعد إعادة التشغيل).
قبل الاستخدام ببيانات حقيقية احذفها أو شغّل بـ `SEED_DEMO_ACCOUNTS=0`.

## قاعدة البيانات

- بدون `DATABASE_URL` → SQLite محلي (`data/hudoor.db`).
- مع `DATABASE_URL=postgres://…` → Postgres (Neon/Supabase). نفس الكود، نفس الاستعلامات.
- المخطط: `src/db-sqlite.js` (مع الترقية) و`src/schema-pg.js`. `npm run test:parity` بيتأكد إنهم متطابقين.

## النسخ الاحتياطي والإشعارات (v6)

- **نسخة يومية** في `BACKUP_DIR` (آخر `BACKUP_KEEP` = ١٤)، بتنزل وتترجع من **لوحة المدير ← النظام** (`/admin/system`).
  على Postgres: تفريغ منطقي JSON. على SQLite: نسخة من ملف القاعدة. خطوات الاسترجاع في الدليل الكامل (القسم ١٩).
- **إشعارات الإيميل** مقفولة افتراضيًا: `NOTIFY_EMAIL=1` + `MAIL_MODE=smtp` + بيانات SMTP
  (أمثلة Gmail App Password و Brevo في `.env.example` والقسم ٢٣ من الدليل).

## الاختبارات

```bash
npm test              # كشف الكلية (٢٠) + الشامل (١٣٤) + شئون الطلاب (٩١) + v5 (٨٠) + v6 (١٤٣)
npm run test:v5       # التقارير + الجدول + PDF + الإشعارات
npm run test:v6       # النسخ والاسترجاع + الإحصائيات + استيراد الجدول + الجلسة الطويلة + الإيميل + إدارة المواد
npm run test:roster   # قراءة كشوف بوابة الجامعة (من غير قاعدة بيانات)
npm run test:upgrade  # ترقية قاعدة نسخة v2 القديمة (١٥ فحصًا)
npm run test:all      # الكل (٤٨٣ فحصًا)
npm run test:parity   # تطابق مخطط SQLite وPostgres (محتاج DATABASE_URL)
DATABASE_URL=postgres://… npm test        # نفس الاختبارات على Postgres
npm run shots:v4      # لقطات شئون الطلاب في /downloads/shots-v4
npm run shots:v5      # لقطات التقارير والجدول والإشعارات في /downloads/shots-v5
npm run shots:v6      # لقطات الإحصائيات والنظام واستيراد الجدول في /downloads/shots-v6
```

## الخطوط

`assets/fonts/Amiri-*.ttf` — خط Amiri (SIL OFL 1.1، الرخصة في `assets/fonts/OFL.txt`) بيستخدم في تصدير PDF.
