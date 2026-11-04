# Monarch — Brand-locked business document engine (SaaS)

**Date:** 2026-11-04
**Status:** Draft for approval
**Repo:** `/workspace/project/qoutes` (existing React/Vite quotation app, Arabic RTL)

---

## 0. Branding

| العنصر | القيمة |
|---|---|
| **المنتج** | **Monarch** |
| **الوكيل** | **Monarch Agent** |
| **المعنى** | الملك/الختم الملكي = السلطة والاعتماد — يليق بمستندات "معتمدة ومضمونة" |
| **التاجلاين (EN)** | Your brand. Your numbers. Verified before you send. |
| **التاجلاين (AR)** | هويتك… أرقامك… مضمونة قبل الإرسال |
| **الأساسي (Ink)** | `#0B1B3A` كحلي غامق |
| **الإبراز (Amber)** | `#F59E0B` ذهبي/عنبر (الختم والاعتماد) |
| **دلالات الـ Audit** | ok `#10B981` · review `#F59E0B` · blocked `#EF4444` |
| **خط العناوين** | Reem Kufi |
| **خط الواجهة** | IBM Plex Sans Arabic + Inter |
| **الشعار** | تاج/ختم ملكي يتحوّل لحرف "M" فوق ورقة مستند |
| **النبرة** | واثقة، مختصرة، عربي أولاً، مش بيعية |
| **الدومين** | `monarch.io` (بدائل: `monarchdoc.ai` / `monarchdocs.ai` / `getmonarch.io`) |

> **ملاحظة قانونية:** "Monarch" مستخدم في برمجيات أخرى (Monarch Money؛ ونظام Monarch Print MIS وفيه quoting). لازم فحص علامة تجارية قبل الإطلاق، والكلمة المميزة تكون "Monarch Docs" أو "Monarch AI".

**البنية تحت المظلة:** `Monarch Agent` هو الواجهة الذكية (extract/ask/audit narrative)، وجواه `Monarch Engine` (JSON → calc → audit → render) — الوكيل يتكلم، والمحرك يضمن.

---

## 1. Intent & why

الشركات الصغيرة والوكالات والفريلانسرز والمقاولين والموردين بيبعتوا عروض أسعار وفواتير ومستندات شغل كل أسبوع. الألم المتكرر:

- المستند بيطلع بهوية غير ثابتة أو مش احترافية.
- أخطاء في الحسابات أو الضريبة أو اسم العميل.
- سعر بيختلف عن قائمة الأسعار أو عن عرض سابق لنفس العميل من غير ما حد ياخد باله.
- بند مطلوب في ملف المتطلبات اتنسى.
- أدوات الـ AI العامة بتكتب نص، بس مش بتضمن الهوية ولا الأرقام ولا المراجعة.

**الفراغ اللي بنستهدفه:** محرك مستندات **مقفول على هوية الشركة وذاكرتها**، والـ **Audit قبل الإرسال** هو المنتج (بيع "أمان"، مش "توليد").

**الفكرة في جملة:** الـ AI يستخرج **الهيكل بس (JSON)**. الكود يحسب الأرقام، ويراجع، ويطلّع الملف بقالب الشركة.

---

## 2. Goals / Non-goals / Anti-goals

### Goals
1. **الهوية ثابتة 100%** — لوجو/ألوان/خطوط/قوالب الشركة من غير إعادة شرح كل مرة.
2. **ذاكرة بيانات الشركة** — قائمة الأسعار، العملاء، العروض القديمة، شروط الدفع، أسماء الخدمات. المستند الجديد يتبنى من الموجود، مش من خيال الـ AI.
3. **Audit/Recheck** — قبل الإرسال: الحسابات والضريبة، تغطية متطلبات الملف، التناقض مع عروض سابقة، اسم العميل/السعر.
4. **متعدد المستأجرين (multi-tenant)** مع auth وباقات وتسعير.
5. **قنوات استقبال**: نص، صوت، ملف متطلبات، Webhook، WhatsApp/wa.me.
6. **MCP server** يعرّض المحرك للوكلاء والأدوات.
7. توسّع لاحق لأنواع مستندات: عرض سعر → سلايدات (PPTX) → شيتات (XLSX) → فواتير.

### Non-goals (MVP)
- توقيع إلكتروني (Documenso لاحقاً).
- محاسبة كاملة / ربط ERP.
- تفريغ صوت محلي (Whisper) — نستخدم Gemini audio في الـ MVP.
- تصميم سلايدات بصري متقدم — 3 تصميمات بس لما نيجي للسلايدات.

### Anti-goals (لو حصل يبقى المشروع فشل حتى لو "شغال")
- AI يطلّع أرقام أو مجاميع (هلوسة حسابية) — **ممنوع**.
- AI يطلّع ملف مباشرة (DOCX/PDF) — **ممنوع**؛ الكود بس.
- الهوية تتكسر أو تتغير بين مستند ومستند لنفس الشركة.
- مستند يتقفل "ok" وفيه خطأ حسابي أو بند ناقص.
- تسريب بيانات شركة لمستأجر تاني.

---

## 3. Constraints

- **Stack:** كل حاجة TypeScript على **Cloudflare** (Workers + Pages) كما طُلب.
- **DB:** **Neon** (Postgres serverless) — مشروعان اتعملوا:
  - prod: `sanad` = `gentle-dust-57697240` (aws-us-east-1, PG17)
  - staging: `sanad-staging` = `royal-lab-64421605`
- **Files:** **R2** للوجو والمستندات المولّدة والأصوات.
- **Secrets:** `.dev.vars` (gitignored) للتطوير، و `wrangler secret put` للإنتاج. **ممنوع** أي مفتاح في الكود أو الـ git.
- **LLM:** مزوّد مستقل خلف interface واحد. **Claude مش شرط.** الافتراضي **Gemini** (يدعم audio)، وGroq كـ fallback، وقواعد كود كـ fallback أخير.
- **RTL/Arabic** أول-درجة، مش إضافة لاحقة.
- **LibreOffice مش متاح** في Workers — الـ PDF في السحابة يتم بـ **Browser Rendering** (HTML→PDF).

---

## 4. Approaches (considered)

| # | Approach | Trade-offs | Verdict |
|---|---|---|---|
| **A** | **All-TypeScript on Cloudflare** — Workers (Hono) API + Pages للواجهة، Neon serverless، R2، Queues، Cron Triggers، Browser Rendering للـ PDF. مولدات `docx` / `PptxGenJS` / `ExcelJS` + `decimal.js`. | استضافة واحدة، serverless، webhooks/wa.me طبيعية على Workers، تكلفة منخفضة. **عيب:** جودة DOCX/PDF أقل من Python، و Browser Rendering بيتكلّف. | ✅ **مختار** |
| B | نواة Python (FastAPI) في container + Cloudflare CDN/واجهة + `python-docx`/`python-pptx`/`openpyxl` + LibreOffice للـ PDF. | أعلى جودة مستندات وDecimal أصلي، بس استضافة تانية و cold starts، ومخالف لطلب "استخدم Cloudflare". | ❌ مؤجل |
| C | هجين — API/auth/webhooks على Workers، ومحرك الرندر Python كخدمة على Queue. | أحسن حاجة من الاتنين، بس تعقيد تشغيلي أعلى من اللازم للـ MVP. | ❌ خطة هروب لاحقة |

**القرار:** (A) للـ MVP. حدود المحرك (JSON → calc → audit → render) تفضل نضيفة عشان لو جودة DOCX طلعت مش كفاية ننقل **الرندر بس** لـ Python (خطة C) من غير ما نلمس باقي النظام.

---

## 5. Architecture

```
        ┌──────────── Channels ────────────┐
   Web UI (Pages)   API/Webhook   WhatsApp/wa.me   MCP client
        │                │             │              │
        └────────────────┴──────┬──────┴──────────────┘
                                ▼
                    Cloudflare Worker (Hono)
        ┌───────────────────────┼───────────────────────┐
        ▼                       ▼                       ▼
   Auth/Tenancy            Engine (pure TS)          Storage
   (sessions, orgs,   extract → calc → audit → render  Neon (SQL)
    plans, quotas)    (LLM ‖ rules) (Decimal) (rules)   R2 (files)
                                │
                    ┌───────────┴───────────┐
                    ▼                       ▼
              DOCX/PPTX/XLSX          HTML → PDF
              (docx/pptxgenjs/       (Browser Rendering)
               exceljs)
```

**قاعدة ذهبية:** الـ Worker بيستدعي `extract()` اللي يرجّع **JSON بس**. مفيش أي مسار يسمح للـ AI يرجّع رقم نهائي أو ملف.

### 5.1 Engine contracts

**`extract(input) → DocumentSpec`** — المخرج JSON صارم (zod schema):
```
DocumentSpec {
  kind: "quote" | "slides" | "sheet"
  title, currency, language ("ar"|"en")
  client: { name, address?, email?, phone?, taxId? }
  items: [{ description, qty, uom, unitPrice, itemNote?, sourceRef? }]
  taxRate?, discount?, paymentTerms?, validityDays?, notes?
  requirements: [{ text, sourceRef? }]   // بنود مستخرجة من ملف المتطلبات للمراجعة
  assumptions: string[]                  // اللي الـ AI افترضه، بيظهر للمراجعة
}
```
- `unitPrice` مش بيُختَرع: لو البند في قائمة الأسعار نستخدم سعرها؛ غير كده `unitPrice = null` + `NOT_IN_PRICELIST` info + `ZERO_PRICE` warn.
- الاستخراج يشتغل على: نص، تفريغ صوت (Gemini audio)، أو ملف متطلبات (txt/md/pdf→text).

**`calc(spec, priceList) → ComputedDoc`** — **Decimal بس** (microsoft/decimal.js أو big.js). بنود → مجاميع → خصم → ضريبة → إجمالي. مفيش float.

**`audit(spec, computed, history, priceList, brand) → AuditReport`** — قواعد بالكود:

| Code | Level | المعنى |
|---|---|---|
| `CLIENT_MISSING` / `NO_ITEMS` / `BAD_DATE` / `BAD_QTY` / `NEG_PRICE` / `TOTAL_MISMATCH` | **error** | يمنع الإرسال |
| `PRICE_MISMATCH` / `DIFF_FROM_HISTORY` / `HIGH_DISCOUNT` / `DUPLICATE` / `ZERO_PRICE` | **warn** | يحتاج نظرة بشرية |
| `REQ_NOT_COVERED` | **warn** | متطلب في ملف المتطلبات مش ظاهر في أي بند |
| `TAX_DIFFERS` / `NO_PAYMENT_TERMS` / `NO_VALIDITY` | **warn** | إعدادات ناقصة أو مختلفة عن الافتراضي |
| `NOT_IN_PRICELIST` | **info** | بند خارج قائمة الأسعار |

**النتيجة النهائية:** `blocked` (فيه error) / `review` (فيه warn) / `ok`.
الـ AI **مش** بيصدر حكم الـ audit؛ قواعد الكود هي المصدر. (مراجعة AI اختيارية كطبقة إضافية لاحقاً، مش بديل.)

**`render(spec, computed, brand) → { docx, pdf }`** — قوالب الهوية (`brand.json`) + RTL. DOCX عبر `docx`، PDF عبر HTML→Browser Rendering.

### 5.2 Data model (Neon / Postgres)

```
orgs(id, name, plan, created_at)
users(id, org_id, email, password_hash, role, created_at)
sessions(id, user_id, expires_at)
brands(id, org_id, name, logo_key, colors jsonb, font, template_id, is_default)
price_lists(id, org_id, name, currency, is_active)
price_items(id, price_list_id, description, uom, unit_price numeric(14,2), sku?)
clients(id, org_id, name, address, email, phone, tax_id)
documents(id, org_id, kind, serial, client_id, status(blocked|review|ok|sent),
          spec jsonb, computed jsonb, audit jsonb, created_by, created_at)
document_files(id, document_id, r2_key, format, bytes)
quotes_history(...)  -- view/rollup للمقارنة بالسعر السابق لكل عميل/بند
channels(id, org_id, type(webhook|whatsapp), config jsonb, secret_hash, enabled)
usage_counters(org_id, period, documents_created, llm_tokens)
```

كل الجداول فيها `org_id` + **Row-level tenant isolation** (كل query مقيّدة بـ org_id؛ RLS اختياري لو استخدمنا Supabase-style، بس هنا في الـ Worker).

### 5.3 API surface (Hono on Workers)

```
POST /auth/register · /auth/login · /auth/logout
GET  /me
GET/PUT  /brands · /brands/:id
GET/POST /price-lists · /price-lists/:id/items
GET/POST /clients
POST /documents/extract        { text | audio | file } → DocumentSpec + AuditReport (draft)
POST /documents                { spec }                → create + render
GET  /documents · /documents/:id
POST /documents/:id/render     { formats:[docx,pdf] }  → files (R2 signed URLs)
POST /documents/:id/send       { channel, to }         → blocked if audit != ok
POST /webhooks/:source         (signed)                → intake → document draft
GET  /pricing
GET  /billing/info             → IPA + support email + plans (public)
POST /billing/requests         { planId }              → InstaPay claim + reference
POST /billing/requests/:id/proof                        → attach transfer proof
POST /billing/redeem           { code }                → activate plan now
GET/POST /notifications · /notifications/read
POST/DELETE /devices           { token, platform }     → push registration
--- platform owner (is_platform_admin) ---
POST /platform/claim                                   → first owner only
GET  /admin/stats · /admin/orgs · /admin/users
POST /admin/orgs/:id/plan      { planId, durationDays } → override
POST /admin/payments/:id/approve · /reject
GET/POST /admin/codes · /admin/codes/:id/disable
GET/PUT /admin/settings · POST /admin/notify
```

### 5.4 Channels
- **Webhook**: مصدر مخصّص، HMAC signature verification، `source` → org mapping، يطلّع مستند draft + audit.
- **WhatsApp/wa.me**: رابط `wa.me` للبداية (يفتح محادثة ببيانات مبدئية)، و WhatsApp Cloud API webhook للاستقبال (توكن Meta مطلوب لاحقاً).
- كل قناة ليها `channels` row + secret، وتحديد معدّل (rate limit) لكل org.

### 5.6 Notifications & push
- **Feed داخلي** (`notifications` table) هو المصدر — أي حدث مهم بيتكتب صف ويظهر في جرس الإشعارات فوراً.
- **Push (FCM)** طبقة best-effort فوقه: لو `FCM_SERVER_KEY` موجود، الإشعار يتبعت لكل الأجهزة المسجّلة (`device_tokens`)؛ ولو مش موجود، الجرس بيشتغل عادي.
- الأحداث الحالية: تأكيد/رفض دفع، تفعيل باقة، وإشعارات جماعية من المالك.

### 5.7 Super admin (لوحة المالك)
- صلاحية `is_platform_admin` على المستخدم (مش على الباقة)، والـ middleware بيتحقق قبل أي handler.
- **أول مالك** يتعمل عبر `POST /platform/claim` وده شغّال بس طول ما مفيش مالك — يعني مفيش باسورد ثابت في الكود.
- بيشوف: إحصائيات المنصة، كل الشركات والمستخدمين، المدفوعات (موافقة/رفض)، أكواد التفعيل (إنشاء/تعطيل)، إعدادات المنصة (IPA/الدعم)، وإشعار جماعي.
- حماية: مينفعش تشيل صلاحية آخر مالك (`last_owner`).

### 5.5 MCP server
MCP server (Worker أو Worker + Durable Object) يعرّض أدوات:
`brand.get`, `pricelist.search`, `doc.extract`, `doc.audit`, `doc.render`, `doc.list`.
auth بمفتاح org. أي عميل MCP يقدر يستخدم المحرك. **مش محتاج Anthropic.**

---

## 6. Auth, tenancy, pricing

- **Auth:** email+password (argon2/bcrypt via WebCrypto-friendly lib) + sessions في Neon، cookies HttpOnly/Secure. (OAuth لاحقاً.)
- **Tenancy:** كل صف مربوط بـ `org_id`؛ middleware بيتأكد إن الـ session org == المطلوب.
- **Pricing (مقترح):**
  | الباقة | السعر (مصر) | السعر (دولي) | الحدود |
  |---|---|---|---|
  | Free | 0 | 0 | 10 مستندات/شهر، براند واحد |
  | Pro | 1500 ج.م/شهر | $29/شهر | 300 مستند/شهر، Audit كامل، PDF بلا علامة |
  | Agency | 5000 ج.م/شهر | $99/شهر | بلا حدود، متعدد المستخدمين، Webhooks + WhatsApp، API + MCP |
  - **الدفع المحلي: InstaPay.** مفيش Stripe ومفيش بوابة كروت. InstaPay تحويل فوري (push) لعنوان IPA، فالمسار: النظام يعرض الـ IPA + مرجع فريد → العميل يحوّل من تطبيق بنكه → يرفع إثبات → المالك/الفريق يوافق → الموافقة هي اللي بتفعّل الباقة.
  - **الدفع الدولي:** مفيش self-serve. الصفحة بتقول "تواصل مع الفريق لتفعيل خطة Plus"، والفريق يفعّل بكود أو override مباشر.
  - **أكواد التفعيل (Redeem codes):** الفريق يصدر كود بعد استلام الدفع، والعميل يفعّله داخل التطبيق فوراً. بيتخزن hash بس (زي كلمات السر) — النص الأصلي يظهر مرة واحدة.
  - كل عملية إنشاء مستند بتزوّد `usage_counters` وتتحقق من الباقة قبل التنفيذ.
  - **الانتهاء:** مفيش scheduler في الـ Worker، فتنقية الاشتراكات المنتهية بتشتغل عند `/me` وعند طلب من لوحة المالك.

---

## 7. Repo layout

```
apps/
  api/        Worker (Hono): routes, auth, engine calls, channels, billing
  web/        React app (الشكل الحالي يتنقل هنا أو يفضل root ويتحول ليتكلم الـ API)
packages/
  engine/     extract · calc · audit · render (pure TS, no CF APIs → قابل للنقل لـ Python لاحقاً)
  schema/     zod schemas + types + audit codes
  brand/      brand.json types + RTL templates + DOCX/PPTX/XLSX builders
migrations/   Neon SQL migrations
mcp/          MCP server
docs/
```

**قرار:** `packages/engine` نضيف (pure functions, مفيش Cloudflare APIs) — دي نقطة الفصل اللي تخلّي خطة الهروب (C) ممكنة.

---

## 8. Milestones

**M1 — أساس SaaS (الـ MVP القابل للبيع):**
Neon schema + migrations · auth + orgs · Brand Kit (رفع لوجو، ألوان، خط، قالب) · `extract` (نص) · `calc` (Decimal) · `audit` (القواعد الأساسية) · render عرض سعر DOCX + PDF · واجهة web responsive (RTL) · باقات + حدود.

**M2 — القنوات والذاكرة:**
صوت → Gemini audio · ملف متطلبات + `REQ_NOT_COVERED` · قائمة الأسعار + `PRICE_MISMATCH`/`NOT_IN_PRICELIST` · سجل العروض + `DIFF_FROM_HISTORY` · Webhooks · wa.me/WhatsApp · R2 storage · إشعارات.

**M3 — التوسّع:**
MCP server · سلايدات (PPTX, 3 تصميمات) · شيتات (XLSX) · فواتير · Stripe فعلي · Documenso للتوقيع.

---

## 9. Security

- مفيش أسرار في الكود/الـ git. `.dev.vars` للتطوير، `wrangler secret put` للإنتاج.
- **توكن Cloudflare الحالي + مفاتيح R2 ظهرت في المحادثة → لازم rotate قبل الإنتاج.**
- تشفير بيانات الشركات، وسياسة خصوصية واضحة من أول يوم.
- Webhook signature verification + rate limiting + least-privilege secrets لكل قناة.
- تحقق من صحة كل input بـ zod، ومنع تسريب بيانات بين المستأجرين.
- حدود استخدام الـ LLM في الباقة المجانية (الـ AI هو اللي بيكلّف فعلاً).

---

## 10. Verification

- `packages/engine`: unit tests للـ calc (Decimal edge cases) وقواعد الـ audit (كل كود ليه حالة اختبار) — **مفيش mocks؛ دوال نقية**.
- Golden-file tests للـ DOCX/PDF (rendered output يتحط في fixtures).
- API: integration tests على Neon staging.
- E2E: نص → JSON → audit → DOCX/PDF لسيناريو كامل.
- **بوابة:** أي مسار بيرجّع `ok` لازم يعدّي اختبارات الـ calc والـ audit.

---

## 11. Open questions / builder's latitude

1. الواجهة الحالية: تتحوّل لـ `apps/web` أم تفضل في الـ root وتتكيّف لتكلّم الـ API؟ (أميل `apps/web` مع الحفاظ على القوالب.)
2. مكتبة الـ DOCX: `docx` (npm) — البديل `html-to-docx` بجودة أقل.
3. Decimal: `decimal.js` vs `big.js` (أميل `decimal.js`).
4. Auth library: `lucia`-style يدوي أم `better-auth`. (أميل يدوي بسيط + argon2.)
5. WhatsApp: نبدأ بـ `wa.me` link بس في M2 ونأجّل Cloud API لحد ما توكن Meta يتوفر.

---

## 12. Secrets required (للتشغيل الكامل)

| Secret | الحالة |
|---|---|
| `CLOUDFLARE_API_TOKEN` / `ACCOUNT_ID` | ✅ متوفر (يحتاج rotate) |
| R2 keys | ✅ متوفر (يحتاج rotate) |
| `NEON_DATABASE_URL` (prod) / `NEON_STAGING_URL` | ✅ متوفر |
| `GEMINI_API_KEY` | ⚠️ اتذكر في الشات — يتحط كـ secret |
| `GROQ_API_KEY` | ⚠️ اتذكر في الشات — يتحط كـ secret |
| `STRIPE_SECRET_KEY` | ❌ مطلوب (M3) |
| `META_WHATSAPP_TOKEN` | ❌ مطلوب (M2) |
| **R2:** لازم تُفعّل من الداشبورد الأول | ⚠️ `Please enable R2 through the Cloudflare Dashboard` |
